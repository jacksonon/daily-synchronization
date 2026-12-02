export type MessageRole = 'user' | 'assistant';

export interface ChatMessage {
  role: MessageRole;
  text: string;
  timestamp?: number;
  phase?: string;
}

export interface SessionRecord {
  id: string;
  source: string;
  sourceDisplayName: string;
  title?: string;
  project?: string;
  cwd?: string;
  startedAt?: number;
  updatedAt: number;
  isSubagent?: boolean;
  filePath?: string;
  messages: ChatMessage[];
}

export interface DateRange {
  label: string;
  from: string;
  to: string;
  startMs: number;
  endMs: number;
}

export interface CollectQuery {
  range: DateRange;
  includeSubagents: boolean;
  sources?: string[];
  maxMessageChars: number;
  minUserMessages: number;
}

export type ApiMode = 'chat' | 'responses';

export type ReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh';

export interface LlmConfig {
  baseURL: string;
  apiKey: string;
  model: string;
  apiMode: ApiMode;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  maxTokens?: number;
  timeoutMs: number;
  maxRetries: number;
  extraBody?: Record<string, unknown>;
}

export interface ProviderEntryConfig {
  enabled: boolean;
  paths?: string[];
  options?: Record<string, unknown>;
}

export interface OutputConfig {
  dir: string;
  fileNamePattern: string;
  saveRaw: boolean;
}

export interface ExtractConfig {
  maxMessageChars: number;
  maxContextChars: number;
  minUserMessages: number;
  includeSubagents: boolean;
}

export interface PromptConfig {
  systemPrompt?: string;
  templateFile?: string;
  language: string;
}

export interface AppConfig {
  llm: LlmConfig;
  output: OutputConfig;
  extract: ExtractConfig;
  prompt: PromptConfig;
  providers: Record<string, ProviderEntryConfig>;
  customProviders: string[];
}

export interface ProgressEvent {
  stage: 'collect' | 'format' | 'llm' | 'write';
  message: string;
  detail?: Record<string, unknown>;
}

export type ProgressCallback = (event: ProgressEvent) => void;

export interface SourceStats {
  source: string;
  displayName: string;
  sessions: number;
  userMessages: number;
  assistantMessages: number;
  chars: number;
}

export interface CollectionStats {
  totalSessions: number;
  totalUserMessages: number;
  totalAssistantMessages: number;
  totalChars: number;
  projects: string[];
  bySource: SourceStats[];
}

export interface ProviderWarning {
  source: string;
  message: string;
}

export interface CollectResult {
  range: DateRange;
  sessions: SessionRecord[];
  stats: CollectionStats;
  warnings: ProviderWarning[];
}

export interface ProviderStatus {
  id: string;
  displayName: string;
  description: string;
  enabled: boolean;
  available: boolean;
  paths: string[];
  isCustom: boolean;
}
