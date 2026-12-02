import path from 'node:path';

export type NoiseSource = 'codex' | 'claude' | 'opencode' | 'generic';

const CODEX_WHOLE_BLOCK_PREFIXES = [
  '# AGENTS.md instructions for ',
  '<INSTRUCTIONS>',
  '<permissions instructions>',
  '<collaboration_mode>',
];

const CODEX_STRIP_PATTERNS = [
  /<environment_context>[\s\S]*?<\/environment_context>/g,
  /<permissions instructions>[\s\S]*?<\/permissions instructions>/g,
  /<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g,
  /<turn_aborted>[\s\S]*?<\/turn_aborted>/g,
  /<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/g,
  /<oai-mem-citation>[\s\S]*?<\/oai-mem-citation>/g,
];

const CLAUDE_STRIP_PATTERNS = [
  /<system-reminder>[\s\S]*?<\/system-reminder>/g,
  /<local-command-caveat>[\s\S]*?<\/local-command-caveat>/g,
  /<command-message>[\s\S]*?<\/command-message>/g,
  /<command-name>[\s\S]*?<\/command-name>/g,
  /<command-args>[\s\S]*?<\/command-args>/g,
  /<local-command-stdout>[\s\S]*?<\/local-command-stdout>/g,
];

export function stripInjectedNoise(text: string, source: NoiseSource): string {
  if (!text) return '';
  let cleaned = text.trim();
  if (!cleaned) return '';

  if (source === 'codex') {
    for (const prefix of CODEX_WHOLE_BLOCK_PREFIXES) {
      if (cleaned.startsWith(prefix)) {
        return '';
      }
    }
    for (const pattern of CODEX_STRIP_PATTERNS) {
      cleaned = cleaned.replace(pattern, '');
    }
  } else if (source === 'claude') {
    for (const pattern of CLAUDE_STRIP_PATTERNS) {
      cleaned = cleaned.replace(pattern, '');
    }
  }

  cleaned = cleaned.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return cleaned;
}

export function truncateSmart(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) {
    return text;
  }

  const headLen = Math.max(1, Math.floor(maxChars * 0.7));
  const tailLen = Math.max(0, maxChars - headLen);
  const omitted = text.length - headLen - tailLen;

  if (omitted <= 0) {
    return text;
  }

  const head = text.slice(0, headLen).trimEnd();
  const tail = tailLen > 0 ? text.slice(text.length - tailLen).trimStart() : '';
  const marker = `\n...[已截断 ${omitted} 字符]...\n`;
  return tail ? `${head}${marker}${tail}` : `${head}${marker}`.trimEnd();
}

export function deriveProjectName(cwd?: string): string | undefined {
  if (!cwd) return undefined;
  const normalized = cwd.replace(/[\\/]+$/, '');
  if (!normalized) return undefined;
  const base = path.basename(normalized);
  return base || undefined;
}
