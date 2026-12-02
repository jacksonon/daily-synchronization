import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatMessage,
  CollectQuery,
  ProviderEntryConfig,
  SessionRecord,
} from '../types.js';
import { parseTimestampMs } from '../utils/date.js';
import {
  expandHome,
  readJsonlLines,
  safeStatMtimeMs,
  walkFiles,
} from '../utils/fs.js';
import {
  deriveProjectName,
  stripInjectedNoise,
  truncateSmart,
} from '../utils/text.js';
import type { SessionProvider } from './types.js';

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function isSubagentFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.includes('/subagents/');
}

function extractClaudeText(content: unknown): string {
  if (typeof content === 'string') {
    return stripInjectedNoise(content, 'claude');
  }
  if (!Array.isArray(content)) return '';

  const parts: string[] = [];
  for (const item of content) {
    if (!isPlainRecord(item)) continue;
    if (item.type !== 'text' || typeof item.text !== 'string') continue;
    const cleaned = stripInjectedNoise(item.text, 'claude');
    if (cleaned) parts.push(cleaned);
  }
  return parts.join('\n').trim();
}

export class ClaudeProvider implements SessionProvider {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  readonly description = 'Reads Claude Code project JSONL conversation logs';

  getDefaultPaths(): string[] {
    return ['~/.claude/projects'];
  }

  private resolveDirs(config: ProviderEntryConfig): string[] {
    const raw = config.paths?.length ? config.paths : this.getDefaultPaths();
    return raw.map((p) => expandHome(p));
  }

  async isAvailable(config: ProviderEntryConfig): Promise<boolean> {
    return this.resolveDirs(config).some((d) => fs.existsSync(d));
  }

  async collect(
    query: CollectQuery,
    config: ProviderEntryConfig,
  ): Promise<SessionRecord[]> {
    const dirs = this.resolveDirs(config);
    const { startMs, endMs } = query.range;
    const sessions: SessionRecord[] = [];

    for (const dir of dirs) {
      const files = walkFiles(dir, (p) => p.endsWith('.jsonl'));
      for (const filePath of files) {
        if (!query.includeSubagents && isSubagentFile(filePath)) {
          continue;
        }
        const mtime = safeStatMtimeMs(filePath);
        if (mtime !== undefined && mtime < startMs) {
          continue;
        }

        const session = this.parseSessionFile(filePath, query, startMs, endMs);
        if (session) {
          sessions.push(session);
        }
      }
    }

    return sessions;
  }

  private parseSessionFile(
    filePath: string,
    query: CollectQuery,
    startMs: number,
    endMs: number,
  ): SessionRecord | undefined {
    const lines = readJsonlLines(filePath);
    if (lines.length === 0) return undefined;

    let sessionId = path.basename(filePath, '.jsonl');
    let cwd: string | undefined;
    let title: string | undefined;
    const subagentPath = isSubagentFile(filePath);
    let sawSidechain = false;
    const messages: ChatMessage[] = [];

    for (const rawLine of lines) {
      if (!isPlainRecord(rawLine)) continue;

      if (typeof rawLine.sessionId === 'string' && rawLine.sessionId) {
        sessionId = rawLine.sessionId;
      }
      if (!cwd && typeof rawLine.cwd === 'string' && rawLine.cwd) {
        cwd = rawLine.cwd;
      }

      const lineType = typeof rawLine.type === 'string' ? rawLine.type : '';
      if (lineType === 'custom-title' && typeof rawLine.customTitle === 'string') {
        title = rawLine.customTitle;
        continue;
      }
      if (lineType === 'ai-title' && typeof rawLine.aiTitle === 'string' && !title) {
        title = rawLine.aiTitle;
        continue;
      }

      if (rawLine.isMeta === true) continue;
      if (rawLine.isSidechain === true) {
        sawSidechain = true;
        if (!query.includeSubagents) continue;
      }

      if (lineType !== 'user' && lineType !== 'assistant') continue;

      const ts = parseTimestampMs(rawLine.timestamp);
      if (ts === undefined || ts < startMs || ts >= endMs) {
        continue;
      }

      const msgObj = isPlainRecord(rawLine.message) ? rawLine.message : rawLine;
      const cleaned = extractClaudeText(msgObj.content);
      if (!cleaned) continue;

      messages.push({
        role: lineType,
        text: truncateSmart(cleaned, query.maxMessageChars),
        timestamp: ts,
      });
    }

    const userMessages = messages.filter((m) => m.role === 'user');
    if (userMessages.length < query.minUserMessages) {
      return undefined;
    }

    const fallbackTitle = userMessages[0]?.text.split('\n')[0]?.slice(0, 60);
    return {
      id: sessionId,
      source: this.id,
      sourceDisplayName: this.displayName,
      title: title ?? fallbackTitle,
      project: deriveProjectName(cwd),
      cwd,
      startedAt: messages[0]?.timestamp,
      updatedAt: messages[messages.length - 1]?.timestamp ?? startMs,
      isSubagent: subagentPath || sawSidechain,
      filePath,
      messages,
    };
  }
}
