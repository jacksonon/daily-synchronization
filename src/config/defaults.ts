import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../types.js';

export const GLOBAL_CONFIG_PATH = path.join(
  os.homedir(),
  '.config',
  'daily-sync',
  'config.json',
);

export const LOCAL_CONFIG_NAMES = ['daily-sync.config.json', '.daily-sync.json'];

export function getDefaultConfig(): AppConfig {
  return {
    llm: {
      baseURL: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-5-mini',
      apiMode: 'chat',
      reasoningEffort: 'medium',
      timeoutMs: 180_000,
      maxRetries: 2,
    },
    output: {
      dir: '~/Documents/AI-Daily-Sync',
      fileNamePattern: '{date}-cognitive-sync.md',
      saveRaw: false,
    },
    extract: {
      maxMessageChars: 3000,
      maxContextChars: 120_000,
      minUserMessages: 1,
      includeSubagents: false,
    },
    prompt: {
      language: 'zh-CN',
    },
    providers: {
      opencode: {
        enabled: true,
        paths: ['~/.local/share/opencode/opencode.db'],
      },
      claude: {
        enabled: true,
        paths: ['~/.claude/projects'],
      },
      codex: {
        enabled: true,
        paths: ['~/.codex/sessions', '~/.codex/archived_sessions'],
      },
    },
    customProviders: [],
  };
}
