import type {
  CollectQuery,
  ProviderEntryConfig,
  SessionRecord,
} from '../types.js';

export interface SessionProvider {
  readonly id: string;
  readonly displayName: string;
  readonly description: string;
  getDefaultPaths(): string[];
  isAvailable(config: ProviderEntryConfig): Promise<boolean>;
  collect(query: CollectQuery, config: ProviderEntryConfig): Promise<SessionRecord[]>;
}
