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

interface CodexLine {
  timestamp?: unknown;
  type?: unknown;
  payload?: Record<string, unknown>;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function extractCodexResponseText(
  content: unknown,
  role: 'user' | 'assistant',
): string {
  if (typeof content === 'string') {
    return stripInjectedNoise(content, 'codex');
  }
  if (!Array.isArray(content)) return '';

  const allowedTypes =
    role === 'user' ? new Set(['input_text', 'text']) : new Set(['output_text', 'text']);

  const parts: string[] = [];
  for (const item of content) {
    if (!isPlainRecord(item)) continue;
    const itemType = typeof item.type === 'string' ? item.type : '';
    if (!allowedTypes.has(itemType)) continue;
    const text = typeof item.text === 'string' ? item.text : '';
    const cleaned = stripInjectedNoise(text, 'codex');
    if (cleaned) parts.push(cleaned);
  }
  return parts.join('\n\n').trim();
}

export class CodexProvider implements SessionProvider {
  readonly id = 'codex';
  readonly displayName = 'Codex CLI';
  readonly description = 'Reads Codex CLI JSONL sessions & archived sessions';

  getDefaultPaths(): string[] {
    return ['~/.codex/sessions', '~/.codex/archived_sessions'];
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
    const sessionsById = new Map<string, SessionRecord>();

    for (const dir of dirs) {
      const files = walkFiles(dir, (p) => p.endsWith('.jsonl'));
      for (const filePath of files) {
        const mtime = safeStatMtimeMs(filePath);
        if (mtime !== undefined && mtime < startMs) {
          continue;
        }

        const session = this.parseSessionFile(filePath, query, startMs, endMs);
        if (!session) continue;

        const existing = sessionsById.get(session.id);
        if (
          !existing ||
          session.messages.length > existing.messages.length ||
          session.updatedAt > existing.updatedAt
        ) {
          sessionsById.set(session.id, session);
        }
      }
    }

    return [...sessionsById.values()];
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
    let isSubagent = false;

    const primaryMessages: ChatMessage[] = [];
    const fallbackMessages: ChatMessage[] = [];

    for (const rawLine of lines) {
      if (!isPlainRecord(rawLine)) continue;
      const line = rawLine as CodexLine;
      const lineType = typeof line.type === 'string' ? line.type : '';
      const payload = isPlainRecord(line.payload) ? line.payload : undefined;
      if (!payload) continue;

      if (lineType === 'session_meta') {
        if (typeof payload.session_id === 'string' && payload.session_id) {
          sessionId = payload.session_id;
        } else if (typeof payload.id === 'string' && payload.id) {
          sessionId = payload.id;
        }
        if (typeof payload.cwd === 'string' && payload.cwd) {
          cwd = payload.cwd;
        }
        isSubagent =
          payload.thread_source === 'subagent' ||
          (isPlainRecord(payload.source) && 'subagent' in payload.source);

        if (isSubagent && !query.includeSubagents) {
          return undefined;
        }
        continue;
      }

      if (lineType === 'turn_context' && !cwd && typeof payload.cwd === 'string') {
        cwd = payload.cwd;
        continue;
      }

      const ts = parseTimestampMs(line.timestamp);
      if (ts === undefined || ts < startMs || ts >= endMs) {
        continue;
      }

      if (lineType === 'response_item' && payload.type === 'message') {
        const role = payload.role;
        if (role !== 'user' && role !== 'assistant') continue;

        const cleaned = extractCodexResponseText(payload.content, role);
        if (!cleaned) continue;

        primaryMessages.push({
          role,
          text: truncateSmart(cleaned, query.maxMessageChars),
          timestamp: ts,
          phase: typeof payload.phase === 'string' ? payload.phase : undefined,
        });
      } else if (lineType === 'event_msg') {
        const evType = payload.type;
        if (evType === 'user_message' || evType === 'agent_message') {
          const role = evType === 'user_message' ? 'user' : 'assistant';
          const text = typeof payload.message === 'string' ? payload.message : '';
          const cleaned = stripInjectedNoise(text, 'codex');
          if (!cleaned) continue;

          fallbackMessages.push({
            role,
            text: truncateSmart(cleaned, query.maxMessageChars),
            timestamp: ts,
            phase: typeof payload.phase === 'string' ? payload.phase : undefined,
          });
        }
      }
    }

    const messages = primaryMessages.length > 0 ? primaryMessages : fallbackMessages;
    const userMessages = messages.filter((m) => m.role === 'user');
    if (userMessages.length < query.minUserMessages) {
      return undefined;
    }

    const firstUserTitle = userMessages[0]?.text.split('\n')[0]?.slice(0, 60);
    return {
      id: sessionId,
      source: this.id,
      sourceDisplayName: this.displayName,
      title: firstUserTitle,
      project: deriveProjectName(cwd),
      cwd,
      startedAt: messages[0]?.timestamp,
      updatedAt: messages[messages.length - 1]?.timestamp ?? startMs,
      isSubagent,
      filePath,
      messages,
    };
  }
}
