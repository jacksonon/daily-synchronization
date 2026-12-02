import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type {
  ChatMessage,
  CollectQuery,
  ProviderEntryConfig,
  SessionRecord,
} from '../types.js';
import { expandHome } from '../utils/fs.js';
import {
  deriveProjectName,
  stripInjectedNoise,
  truncateSmart,
} from '../utils/text.js';
import type { SessionProvider } from './types.js';

interface SessionV2Row {
  id: string;
  parent_id: string | null;
  directory: string | null;
  title: string | null;
  time_created: number;
  time_updated: number;
}

interface MessageV2Row {
  id: string;
  type: string;
  seq: number;
  time_created: number;
  data: string;
}

interface LegacySessionRow {
  id: string;
  parent_id: string | null;
  directory: string | null;
  title: string | null;
  time_created: number;
  time_updated: number;
}

interface LegacyMessageRow {
  id: string;
  time_created: number;
  data: string;
}

interface PartRow {
  data: string;
}

function safeJsonParse(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json
  }
  return undefined;
}

function extractTextFromContentArray(items: unknown[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    if (
      obj.type === 'text' &&
      obj.synthetic !== true &&
      obj.ignored !== true &&
      typeof obj.text === 'string'
    ) {
      const cleaned = stripInjectedNoise(obj.text, 'opencode');
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts.join('\n').trim();
}

export class OpenCodeProvider implements SessionProvider {
  readonly id = 'opencode';
  readonly displayName = 'OpenCode';
  readonly description = 'Reads OpenCode SQLite database (v2 & legacy v1 schemas)';

  getDefaultPaths(): string[] {
    return ['~/.local/share/opencode/opencode.db'];
  }

  private resolveDbPaths(config: ProviderEntryConfig): string[] {
    const rawPaths = config.paths?.length ? config.paths : this.getDefaultPaths();
    return rawPaths.map((p) => expandHome(p));
  }

  async isAvailable(config: ProviderEntryConfig): Promise<boolean> {
    return this.resolveDbPaths(config).some((p) => fs.existsSync(p));
  }

  async collect(
    query: CollectQuery,
    config: ProviderEntryConfig,
  ): Promise<SessionRecord[]> {
    const dbPaths = this.resolveDbPaths(config).filter((p) => fs.existsSync(p));
    if (dbPaths.length === 0) return [];

    const sessionsById = new Map<string, SessionRecord>();

    for (const dbPath of dbPaths) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const tableRows = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>;
        const tables = new Set(tableRows.map((r) => r.name));

        if (tables.has('session_v2') && tables.has('session_message')) {
          this.collectV2(db, tables.has('session_part'), query, dbPath, sessionsById);
        }

        if (tables.has('session') && tables.has('message') && tables.has('part')) {
          this.collectLegacyV1(db, query, dbPath, sessionsById);
        }
      } finally {
        db.close();
      }
    }

    return [...sessionsById.values()];
  }

  private collectV2(
    db: DatabaseSync,
    hasSessionPart: boolean,
    query: CollectQuery,
    dbPath: string,
    sessionsById: Map<string, SessionRecord>,
  ): void {
    const { startMs, endMs } = query.range;
    const sessionRows = db
      .prepare(
        `SELECT id, parent_id, directory, title, time_created, time_updated
         FROM session_v2
         WHERE time_updated >= ? AND time_created < ?
         ORDER BY time_updated ASC`,
      )
      .all(startMs, endMs) as unknown as SessionV2Row[];

    const msgStmt = db.prepare(
      `SELECT id, type, seq, time_created, data
       FROM session_message
       WHERE session_id = ?
         AND type IN ('user', 'assistant')
         AND time_created >= ?
         AND time_created < ?
       ORDER BY seq ASC, time_created ASC`,
    );

    const partStmt = hasSessionPart
      ? db.prepare(
          `SELECT data
           FROM session_part
           WHERE message_id = ? AND type = 'text'
           ORDER BY ordinal ASC, time_created ASC`,
        )
      : undefined;

    for (const s of sessionRows) {
      const isSubagent = s.parent_id !== null && s.parent_id !== '';
      if (isSubagent && !query.includeSubagents) continue;

      const msgRows = msgStmt.all(s.id, startMs, endMs) as unknown as MessageV2Row[];
      const messages: ChatMessage[] = [];

      for (const m of msgRows) {
        const parsed = safeJsonParse(m.data);
        if (!parsed) continue;

        let rawText = '';
        if (m.type === 'user') {
          if (typeof parsed.text === 'string') {
            rawText = stripInjectedNoise(parsed.text, 'opencode');
          } else if (Array.isArray(parsed.content)) {
            rawText = extractTextFromContentArray(parsed.content);
          }
        } else if (m.type === 'assistant') {
          const partTexts: string[] = [];
          if (partStmt) {
            const partRows = partStmt.all(m.id) as unknown as PartRow[];
            for (const p of partRows) {
              const pd = safeJsonParse(p.data);
              if (
                pd &&
                pd.synthetic !== true &&
                pd.ignored !== true &&
                typeof pd.text === 'string'
              ) {
                const cleaned = stripInjectedNoise(pd.text, 'opencode');
                if (cleaned) partTexts.push(cleaned);
              }
            }
          }

          if (partTexts.length > 0) {
            rawText = partTexts.join('\n').trim();
          } else if (typeof parsed.content === 'string') {
            rawText = stripInjectedNoise(parsed.content, 'opencode');
          } else if (Array.isArray(parsed.content)) {
            rawText = extractTextFromContentArray(parsed.content);
          }
        }

        if (!rawText) continue;
        messages.push({
          role: m.type === 'user' ? 'user' : 'assistant',
          text: truncateSmart(rawText, query.maxMessageChars),
          timestamp: m.time_created,
        });
      }

      const userCount = messages.filter((msg) => msg.role === 'user').length;
      if (userCount < query.minUserMessages) continue;

      const cwd = s.directory ?? undefined;
      sessionsById.set(s.id, {
        id: s.id,
        source: this.id,
        sourceDisplayName: this.displayName,
        title: s.title ?? undefined,
        project: deriveProjectName(cwd),
        cwd,
        startedAt: messages[0]?.timestamp ?? s.time_created,
        updatedAt: messages[messages.length - 1]?.timestamp ?? s.time_updated,
        isSubagent,
        filePath: dbPath,
        messages,
      });
    }
  }

  private collectLegacyV1(
    db: DatabaseSync,
    query: CollectQuery,
    dbPath: string,
    sessionsById: Map<string, SessionRecord>,
  ): void {
    const { startMs, endMs } = query.range;
    const sessionRows = db
      .prepare(
        `SELECT id, parent_id, directory, title, time_created, time_updated
         FROM session
         WHERE time_updated >= ? AND time_created < ?
         ORDER BY time_updated ASC`,
      )
      .all(startMs, endMs) as unknown as LegacySessionRow[];

    const msgStmt = db.prepare(
      `SELECT id, time_created, data
       FROM message
       WHERE session_id = ?
         AND time_created >= ?
         AND time_created < ?
       ORDER BY time_created ASC`,
    );

    const partStmt = db.prepare(
      `SELECT data
       FROM part
       WHERE message_id = ?
       ORDER BY time_created ASC`,
    );

    for (const s of sessionRows) {
      if (sessionsById.has(s.id)) continue;
      const isSubagent = s.parent_id !== null && s.parent_id !== '';
      if (isSubagent && !query.includeSubagents) continue;

      const msgRows = msgStmt.all(s.id, startMs, endMs) as unknown as LegacyMessageRow[];
      const messages: ChatMessage[] = [];

      for (const m of msgRows) {
        const md = safeJsonParse(m.data);
        const role = md?.role;
        if (role !== 'user' && role !== 'assistant') continue;

        const partRows = partStmt.all(m.id) as unknown as PartRow[];
        const textParts: string[] = [];
        for (const p of partRows) {
          const pd = safeJsonParse(p.data);
          if (
            pd &&
            pd.type === 'text' &&
            pd.synthetic !== true &&
            pd.ignored !== true &&
            typeof pd.text === 'string'
          ) {
            const cleaned = stripInjectedNoise(pd.text, 'opencode');
            if (cleaned) textParts.push(cleaned);
          }
        }

        const rawText = textParts.join('\n').trim();
        if (!rawText) continue;

        messages.push({
          role,
          text: truncateSmart(rawText, query.maxMessageChars),
          timestamp: m.time_created,
        });
      }

      const userCount = messages.filter((msg) => msg.role === 'user').length;
      if (userCount < query.minUserMessages) continue;

      const cwd = s.directory ?? undefined;
      sessionsById.set(s.id, {
        id: s.id,
        source: this.id,
        sourceDisplayName: this.displayName,
        title: s.title ?? undefined,
        project: deriveProjectName(cwd),
        cwd,
        startedAt: messages[0]?.timestamp ?? s.time_created,
        updatedAt: messages[messages.length - 1]?.timestamp ?? s.time_updated,
        isSubagent,
        filePath: dbPath,
        messages,
      });
    }
  }
}
