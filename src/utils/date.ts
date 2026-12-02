import type { DateRange } from '../types.js';

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseYmdParts(ymd: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) {
    throw new Error(`Invalid date "${ymd}". Expected YYYY-MM-DD, "today", or "yesterday".`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${ymd}".`);
  }
  return { year, month, day };
}

export function parseDateInput(input?: string): string {
  const normalized = (input ?? 'today').trim().toLowerCase();
  const now = new Date();
  if (!normalized || normalized === 'today') {
    return formatYmd(now);
  }
  if (normalized === 'yesterday') {
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return formatYmd(y);
  }
  parseYmdParts(normalized);
  return normalized;
}

export function buildDateRange(opts: {
  date?: string;
  from?: string;
  to?: string;
}): DateRange {
  const hasFrom = Boolean(opts.from?.trim());
  const hasTo = Boolean(opts.to?.trim());

  let from: string;
  let to: string;

  if (hasFrom || hasTo) {
    from = parseDateInput(opts.from ?? opts.to);
    to = parseDateInput(opts.to ?? opts.from);
  } else {
    from = parseDateInput(opts.date);
    to = from;
  }

  const fromParts = parseYmdParts(from);
  const toParts = parseYmdParts(to);

  const startMs = new Date(fromParts.year, fromParts.month - 1, fromParts.day, 0, 0, 0, 0).getTime();
  const endMs = new Date(toParts.year, toParts.month - 1, toParts.day + 1, 0, 0, 0, 0).getTime();

  if (startMs >= endMs) {
    throw new Error(`Invalid date range: "from" (${from}) must not be after "to" (${to}).`);
  }

  const label = from === to ? from : `${from}_to_${to}`;
  return { label, from, to, startMs, endMs };
}

export function formatLocalTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) {
      return ms;
    }
  }
  return undefined;
}
