import type {
  AppConfig,
  CollectionStats,
  CollectQuery,
  CollectResult,
  DateRange,
  ProgressCallback,
  ProviderStatus,
  ProviderWarning,
  SessionRecord,
  SourceStats,
} from '../types.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { expandHome } from '../utils/fs.js';

export function computeCollectionStats(sessions: SessionRecord[]): CollectionStats {
  const bySourceMap = new Map<string, SourceStats>();
  const projectSet = new Set<string>();
  let totalUserMessages = 0;
  let totalAssistantMessages = 0;
  let totalChars = 0;

  for (const s of sessions) {
    if (s.project) {
      projectSet.add(s.project);
    }

    let entry = bySourceMap.get(s.source);
    if (!entry) {
      entry = {
        source: s.source,
        displayName: s.sourceDisplayName,
        sessions: 0,
        userMessages: 0,
        assistantMessages: 0,
        chars: 0,
      };
      bySourceMap.set(s.source, entry);
    }

    entry.sessions += 1;
    for (const msg of s.messages) {
      const len = msg.text.length;
      entry.chars += len;
      totalChars += len;
      if (msg.role === 'user') {
        entry.userMessages += 1;
        totalUserMessages += 1;
      } else {
        entry.assistantMessages += 1;
        totalAssistantMessages += 1;
      }
    }
  }

  return {
    totalSessions: sessions.length,
    totalUserMessages,
    totalAssistantMessages,
    totalChars,
    projects: [...projectSet].sort(),
    bySource: [...bySourceMap.values()],
  };
}

export async function getProviderStatuses(
  registry: ProviderRegistry,
  config: AppConfig,
): Promise<ProviderStatus[]> {
  const statuses: ProviderStatus[] = [];

  for (const { provider, isCustom } of registry.list()) {
    const entryConfig = config.providers[provider.id] ?? {
      enabled: true,
      paths: provider.getDefaultPaths(),
    };
    const paths = (
      entryConfig.paths?.length ? entryConfig.paths : provider.getDefaultPaths()
    ).map((p) => expandHome(p));

    let available = false;
    try {
      available = await provider.isAvailable(entryConfig);
    } catch {
      available = false;
    }

    statuses.push({
      id: provider.id,
      displayName: provider.displayName,
      description: provider.description,
      enabled: entryConfig.enabled,
      available,
      paths,
      isCustom,
    });
  }

  return statuses;
}

export async function collectSessions(
  registry: ProviderRegistry,
  config: AppConfig,
  range: DateRange,
  options: {
    sources?: string[];
    projects?: string[];
    includeSubagents?: boolean;
    onProgress?: ProgressCallback;
  } = {},
): Promise<CollectResult> {
  const warnings: ProviderWarning[] = [];
  const requestedSources = options.sources?.length
    ? new Set(options.sources.map((s) => s.trim().toLowerCase()).filter(Boolean))
    : undefined;

  if (requestedSources) {
    for (const req of requestedSources) {
      if (!registry.get(req)) {
        warnings.push({
          source: req,
          message: `Unknown provider "${req}".`,
        });
      }
    }
  }

  const query: CollectQuery = {
    range,
    includeSubagents: options.includeSubagents ?? config.extract.includeSubagents,
    sources: options.sources,
    maxMessageChars: config.extract.maxMessageChars,
    minUserMessages: config.extract.minUserMessages,
  };

  const sessions: SessionRecord[] = [];

  for (const { provider } of registry.list()) {
    if (requestedSources && !requestedSources.has(provider.id.toLowerCase())) {
      continue;
    }
    const entryConfig = config.providers[provider.id] ?? {
      enabled: true,
      paths: provider.getDefaultPaths(),
    };
    if (!entryConfig.enabled && !requestedSources?.has(provider.id.toLowerCase())) {
      continue;
    }

    options.onProgress?.({
      stage: 'collect',
      message: `Scanning ${provider.displayName} (${provider.id})...`,
      detail: { source: provider.id },
    });

    try {
      const collected = await provider.collect(query, entryConfig);
      sessions.push(...collected);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      warnings.push({
        source: provider.id,
        message: `Provider "${provider.id}" failed: ${message}`,
      });
    }
  }

  const projectFilters = options.projects
    ?.map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const filteredSessions = projectFilters?.length
    ? sessions.filter((s) => {
        const proj = s.project?.toLowerCase() ?? '';
        const cwd = s.cwd?.toLowerCase() ?? '';
        return projectFilters.some(
          (needle) => proj.includes(needle) || cwd.includes(needle),
        );
      })
    : sessions;

  filteredSessions.sort((a, b) => a.updatedAt - b.updatedAt);

  const stats = computeCollectionStats(filteredSessions);
  options.onProgress?.({
    stage: 'collect',
    message: `Collected ${stats.totalSessions} session(s), ${stats.totalUserMessages} user turn(s), ${stats.totalChars} chars.`,
    detail: {
      totalSessions: stats.totalSessions,
      totalChars: stats.totalChars,
    },
  });

  return { range, sessions: filteredSessions, stats, warnings };
}
