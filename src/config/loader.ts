import fs from 'node:fs';
import path from 'node:path';
import type {
  ApiMode,
  AppConfig,
  ProviderEntryConfig,
  ProviderStatus,
  ReasoningEffort,
} from '../types.js';
import { ensureDirForFile, expandHome } from '../utils/fs.js';
import {
  getDefaultConfig,
  GLOBAL_CONFIG_PATH,
  LOCAL_CONFIG_NAMES,
} from './defaults.js';

export interface ConfigOverrides {
  configPath?: string;
  baseURL?: string;
  apiKey?: string;
  model?: string;
  apiMode?: ApiMode;
  reasoningEffort?: ReasoningEffort;
  outputDir?: string;
  saveRaw?: boolean;
  includeSubagents?: boolean;
  maxMessageChars?: number;
}

const VALID_API_MODES = new Set<ApiMode>(['chat', 'responses']);
const VALID_REASONING_EFFORTS = new Set<ReasoningEffort>([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
]);

export function loadDotEnv(cwd: string = process.cwd()): void {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return;

  let content: string;
  try {
    content = fs.readFileSync(envPath, 'utf8');
  } catch {
    return;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function readJsonFile(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Config file "${filePath}" must contain a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeProviders(
  base: Record<string, ProviderEntryConfig>,
  patch: unknown,
): Record<string, ProviderEntryConfig> {
  if (!isPlainObject(patch)) return base;
  const out: Record<string, ProviderEntryConfig> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (!isPlainObject(val)) continue;
    const prev = out[key] ?? { enabled: true };
    out[key] = {
      enabled: typeof val.enabled === 'boolean' ? val.enabled : prev.enabled,
      paths: Array.isArray(val.paths)
        ? val.paths.filter((p): p is string => typeof p === 'string')
        : prev.paths,
      options: isPlainObject(val.options)
        ? { ...(prev.options ?? {}), ...val.options }
        : prev.options,
    };
  }
  return out;
}

function mergeConfigPatch(base: AppConfig, patch?: Record<string, unknown>): AppConfig {
  if (!patch) return base;

  const llmPatch = isPlainObject(patch.llm) ? patch.llm : {};
  const outputPatch = isPlainObject(patch.output) ? patch.output : {};
  const extractPatch = isPlainObject(patch.extract) ? patch.extract : {};
  const promptPatch = isPlainObject(patch.prompt) ? patch.prompt : {};

  return {
    llm: {
      baseURL:
        typeof llmPatch.baseURL === 'string' && llmPatch.baseURL.trim()
          ? llmPatch.baseURL.trim()
          : base.llm.baseURL,
      apiKey:
        typeof llmPatch.apiKey === 'string' ? llmPatch.apiKey : base.llm.apiKey,
      model:
        typeof llmPatch.model === 'string' && llmPatch.model.trim()
          ? llmPatch.model.trim()
          : base.llm.model,
      apiMode:
        typeof llmPatch.apiMode === 'string' &&
        VALID_API_MODES.has(llmPatch.apiMode as ApiMode)
          ? (llmPatch.apiMode as ApiMode)
          : base.llm.apiMode,
      reasoningEffort:
        typeof llmPatch.reasoningEffort === 'string' &&
        VALID_REASONING_EFFORTS.has(llmPatch.reasoningEffort as ReasoningEffort)
          ? (llmPatch.reasoningEffort as ReasoningEffort)
          : base.llm.reasoningEffort,
      temperature:
        typeof llmPatch.temperature === 'number'
          ? llmPatch.temperature
          : base.llm.temperature,
      maxTokens:
        typeof llmPatch.maxTokens === 'number'
          ? llmPatch.maxTokens
          : base.llm.maxTokens,
      timeoutMs:
        typeof llmPatch.timeoutMs === 'number'
          ? llmPatch.timeoutMs
          : base.llm.timeoutMs,
      maxRetries:
        typeof llmPatch.maxRetries === 'number'
          ? llmPatch.maxRetries
          : base.llm.maxRetries,
      extraBody: isPlainObject(llmPatch.extraBody)
        ? { ...(base.llm.extraBody ?? {}), ...llmPatch.extraBody }
        : base.llm.extraBody,
    },
    output: {
      dir:
        typeof outputPatch.dir === 'string' && outputPatch.dir.trim()
          ? outputPatch.dir.trim()
          : base.output.dir,
      fileNamePattern:
        typeof outputPatch.fileNamePattern === 'string' &&
        outputPatch.fileNamePattern.trim()
          ? outputPatch.fileNamePattern.trim()
          : base.output.fileNamePattern,
      saveRaw:
        typeof outputPatch.saveRaw === 'boolean'
          ? outputPatch.saveRaw
          : base.output.saveRaw,
    },
    extract: {
      maxMessageChars:
        typeof extractPatch.maxMessageChars === 'number'
          ? extractPatch.maxMessageChars
          : base.extract.maxMessageChars,
      maxContextChars:
        typeof extractPatch.maxContextChars === 'number'
          ? extractPatch.maxContextChars
          : base.extract.maxContextChars,
      minUserMessages:
        typeof extractPatch.minUserMessages === 'number'
          ? extractPatch.minUserMessages
          : base.extract.minUserMessages,
      includeSubagents:
        typeof extractPatch.includeSubagents === 'boolean'
          ? extractPatch.includeSubagents
          : base.extract.includeSubagents,
    },
    prompt: {
      systemPrompt:
        typeof promptPatch.systemPrompt === 'string'
          ? promptPatch.systemPrompt
          : base.prompt.systemPrompt,
      templateFile:
        typeof promptPatch.templateFile === 'string'
          ? promptPatch.templateFile
          : base.prompt.templateFile,
      language:
        typeof promptPatch.language === 'string' && promptPatch.language.trim()
          ? promptPatch.language.trim()
          : base.prompt.language,
    },
    providers: mergeProviders(base.providers, patch.providers),
    customProviders: Array.isArray(patch.customProviders)
      ? patch.customProviders.filter((p): p is string => typeof p === 'string')
      : base.customProviders,
  };
}

function resolveLocalConfigPath(cwd: string, explicitPath?: string): string | undefined {
  if (explicitPath) {
    const resolved = path.resolve(cwd, expandHome(explicitPath));
    if (!fs.existsSync(resolved)) {
      throw new Error(`Config file not found: ${resolved}`);
    }
    return resolved;
  }
  for (const name of LOCAL_CONFIG_NAMES) {
    const candidate = path.join(cwd, name);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function loadConfig(
  overrides: ConfigOverrides = {},
  options: { cwd?: string; env?: NodeJS.ProcessEnv; globalConfigPath?: string } = {},
): AppConfig {
  const cwd = options.cwd ?? process.cwd();
  if (!options.env) {
    loadDotEnv(cwd);
  }
  const env = options.env ?? process.env;
  const globalPath = options.globalConfigPath ?? GLOBAL_CONFIG_PATH;

  let config = getDefaultConfig();

  // 1. Global config
  const globalPatch = readJsonFile(globalPath);
  config = mergeConfigPatch(config, globalPatch);

  // 2. Local or explicit config
  const localPath = resolveLocalConfigPath(cwd, overrides.configPath);
  if (localPath) {
    const localPatch = readJsonFile(localPath);
    config = mergeConfigPatch(config, localPatch);
  }

  // 3. Environment variables
  const envApiKey = env.DAILY_SYNC_API_KEY ?? env.OPENAI_API_KEY;
  if (envApiKey !== undefined && envApiKey !== '') {
    config.llm.apiKey = envApiKey;
  }
  const envBaseUrl = env.DAILY_SYNC_BASE_URL ?? env.OPENAI_BASE_URL;
  if (envBaseUrl?.trim()) {
    config.llm.baseURL = envBaseUrl.trim();
  }
  if (env.DAILY_SYNC_MODEL?.trim()) {
    config.llm.model = env.DAILY_SYNC_MODEL.trim();
  }
  if (env.DAILY_SYNC_API_MODE && VALID_API_MODES.has(env.DAILY_SYNC_API_MODE as ApiMode)) {
    config.llm.apiMode = env.DAILY_SYNC_API_MODE as ApiMode;
  }
  if (
    env.DAILY_SYNC_REASONING_EFFORT &&
    VALID_REASONING_EFFORTS.has(env.DAILY_SYNC_REASONING_EFFORT as ReasoningEffort)
  ) {
    config.llm.reasoningEffort = env.DAILY_SYNC_REASONING_EFFORT as ReasoningEffort;
  }
  if (env.DAILY_SYNC_OUTPUT_DIR?.trim()) {
    config.output.dir = env.DAILY_SYNC_OUTPUT_DIR.trim();
  }

  // 4. CLI overrides
  if (overrides.baseURL?.trim()) config.llm.baseURL = overrides.baseURL.trim();
  if (overrides.apiKey !== undefined) config.llm.apiKey = overrides.apiKey;
  if (overrides.model?.trim()) config.llm.model = overrides.model.trim();
  if (overrides.apiMode) config.llm.apiMode = overrides.apiMode;
  if (overrides.reasoningEffort) config.llm.reasoningEffort = overrides.reasoningEffort;
  if (overrides.outputDir?.trim()) config.output.dir = overrides.outputDir.trim();
  if (overrides.saveRaw !== undefined) config.output.saveRaw = overrides.saveRaw;
  if (overrides.includeSubagents !== undefined) {
    config.extract.includeSubagents = overrides.includeSubagents;
  }
  if (overrides.maxMessageChars !== undefined) {
    config.extract.maxMessageChars = overrides.maxMessageChars;
  }

  return config;
}

export function maskSecret(secret: string): string {
  if (!secret) return '(not set)';
  if (secret.length <= 8) return '***';
  return `${secret.slice(0, 4)}***${secret.slice(-4)}`;
}

export function maskConfigSecrets(config: AppConfig): AppConfig {
  return {
    ...config,
    llm: {
      ...config.llm,
      apiKey: maskSecret(config.llm.apiKey),
    },
  };
}

export function writeInitialConfig(
  targetPath: string,
  detectedProviders: ProviderStatus[],
): void {
  const defaults = getDefaultConfig();
  const providers: Record<string, ProviderEntryConfig> = { ...defaults.providers };
  for (const status of detectedProviders) {
    providers[status.id] = {
      enabled: status.available || status.enabled,
      paths: status.paths,
    };
  }

  const initial: AppConfig = {
    ...defaults,
    providers,
  };

  ensureDirForFile(targetPath);
  fs.writeFileSync(targetPath, `${JSON.stringify(initial, null, 2)}\n`, 'utf8');
}
