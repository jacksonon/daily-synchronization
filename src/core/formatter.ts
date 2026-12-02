import type { DateRange, SessionRecord } from '../types.js';
import { formatLocalTime } from '../utils/date.js';

export function formatSessionHeader(session: SessionRecord): string {
  const projectPart = session.project ?? session.cwd ?? '(unknown project)';
  const titlePart = session.title?.trim() || session.id;
  const startStr = session.startedAt ? formatLocalTime(session.startedAt) : undefined;
  const endStr = formatLocalTime(session.updatedAt);
  const timeSpan =
    startStr && startStr !== endStr ? `${startStr} ~ ${endStr}` : endStr;

  const lines = [
    `## [${session.sourceDisplayName}] ${projectPart} — ${titlePart} (${timeSpan})`,
    `- Session ID: \`${session.id}\``,
  ];
  if (session.cwd) {
    lines.push(`- Working Dir: \`${session.cwd}\``);
  }
  if (session.isSubagent) {
    lines.push(`- Subagent: true`);
  }
  return lines.join('\n');
}

export function formatMessageLine(role: 'user' | 'assistant', text: string): string {
  const label = role === 'user' ? '**我**' : '**AI**';
  return `${label}: ${text}`;
}

export function formatSessionMarkdown(session: SessionRecord): string {
  const header = formatSessionHeader(session);
  const body = session.messages
    .map((m) => formatMessageLine(m.role, m.text))
    .join('\n\n');
  return `${header}\n\n${body}`;
}

export function formatAllSessionsMarkdown(
  range: DateRange,
  sessions: SessionRecord[],
): string {
  const title = `# AI Agent 对话记录 (${range.label})`;
  const body = sessions.map((s) => formatSessionMarkdown(s)).join('\n\n---\n\n');
  return `${title}\n\n${body}\n`;
}

function sanitizeFileSegment(raw: string, maxLen = 32): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'session';
  return cleaned.slice(0, maxLen).replace(/-+$/g, '') || 'session';
}

export function buildSessionFileName(
  index: number,
  total: number,
  session: SessionRecord,
): string {
  const padWidth = Math.max(2, String(total).length);
  const seq = String(index + 1).padStart(padWidth, '0');
  const source = sanitizeFileSegment(session.source, 16);
  const project = sanitizeFileSegment(session.project ?? 'general', 28);
  const shortId = sanitizeFileSegment(session.id, 16);
  return `${seq}-${source}-${project}-${shortId}.md`;
}

function splitOversizedSession(
  session: SessionRecord,
  maxChunkChars: number,
): string[] {
  const header = formatSessionHeader(session);
  const chunks: string[] = [];
  let current = `${header}\n`;

  for (const msg of session.messages) {
    const line = `\n${formatMessageLine(msg.role, msg.text)}\n`;
    if (current.length + line.length > maxChunkChars && current.length > header.length + 2) {
      chunks.push(current.trim());
      current = `${header} (续)\n${line}`;
    } else {
      current += line;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }
  return chunks;
}

export function buildTranscriptChunks(
  sessions: SessionRecord[],
  maxContextChars: number,
): string[] {
  if (sessions.length === 0) return [];
  const limit = Math.max(4000, maxContextChars);

  const chunks: string[] = [];
  let current = '';

  for (const session of sessions) {
    const formatted = formatSessionMarkdown(session);
    if (formatted.length > limit) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
      }
      const splitParts = splitOversizedSession(session, limit);
      chunks.push(...splitParts);
      continue;
    }

    const separator = current ? '\n\n---\n\n' : '';
    if (current.length + separator.length + formatted.length > limit) {
      chunks.push(current.trim());
      current = formatted;
    } else {
      current += `${separator}${formatted}`;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }
  return chunks;
}

export function parseChunkIndex(spec: string): number {
  const trimmed = spec.trim();
  const [indexPart, totalPart, ...extra] = trimmed.split('/');
  if (!indexPart || extra.length > 0) {
    throw new Error(`Invalid chunk spec "${spec}". Expected a 1-based index like "1" or "1/4".`);
  }
  if (!/^\d+$/.test(indexPart.trim())) {
    throw new Error(`Invalid chunk index "${spec}". Expected a positive integer (e.g. "1" or "1/4").`);
  }
  if (totalPart !== undefined && !/^\d+$/.test(totalPart.trim())) {
    throw new Error(`Invalid chunk spec "${spec}". Expected "index" or "index/total".`);
  }
  const index = Number(indexPart.trim());
  if (!Number.isSafeInteger(index) || index < 1) {
    throw new Error(`Chunk index must be >= 1 (received "${spec}").`);
  }
  return index;
}
