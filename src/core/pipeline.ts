import fs from 'node:fs';
import path from 'node:path';
import type {
  AppConfig,
  CollectResult,
  DateRange,
  ProgressCallback,
  ProviderWarning,
} from '../types.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { ensureDirForFile, expandHome } from '../utils/fs.js';
import { collectSessions } from './collector.js';
import {
  buildTranscriptChunks,
  formatAllSessionsMarkdown,
} from './formatter.js';
import { OpenAILlmClient, type LlmClient } from './llm.js';
import {
  buildMapPrompt,
  buildReducePrompt,
  buildSinglePassUserPrompt,
  resolveSystemPrompt,
} from './prompts.js';

export interface RunDailySyncOptions {
  config: AppConfig;
  registry: ProviderRegistry;
  range: DateRange;
  sources?: string[];
  projects?: string[];
  includeSubagents?: boolean;
  outputFilePath?: string;
  dryRun?: boolean;
  writeOutputFile?: boolean;
  llmClient?: LlmClient;
  onProgress?: ProgressCallback;
}

export interface RunDailySyncResult {
  range: DateRange;
  collected: CollectResult;
  rawMarkdown: string;
  chunksCount: number;
  digestMarkdown?: string;
  outputPath?: string;
  rawOutputPath?: string;
  warnings: ProviderWarning[];
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
}

export function resolveOutputFilePath(
  config: AppConfig,
  range: DateRange,
  overridePath?: string,
): string {
  if (overridePath?.trim()) {
    return path.resolve(expandHome(overridePath));
  }
  const dir = expandHome(config.output.dir);
  const fileName = config.output.fileNamePattern.replace('{date}', range.label);
  return path.join(dir, fileName);
}

export async function runDailySync(
  options: RunDailySyncOptions,
): Promise<RunDailySyncResult> {
  const { config, registry, range, onProgress } = options;

  const collected = await collectSessions(registry, config, range, {
    sources: options.sources,
    projects: options.projects,
    includeSubagents: options.includeSubagents,
    onProgress,
  });

  if (collected.sessions.length === 0) {
    return {
      range,
      collected,
      rawMarkdown: '',
      chunksCount: 0,
      warnings: collected.warnings,
    };
  }

  onProgress?.({
    stage: 'format',
    message: 'Formatting cleaned sessions and building prompt chunks...',
  });

  const rawMarkdown = formatAllSessionsMarkdown(range, collected.sessions);
  const chunks = buildTranscriptChunks(
    collected.sessions,
    config.extract.maxContextChars,
  );

  if (options.dryRun) {
    return {
      range,
      collected,
      rawMarkdown,
      chunksCount: chunks.length,
      warnings: collected.warnings,
    };
  }

  const client = options.llmClient ?? new OpenAILlmClient(config.llm);
  const systemPrompt = resolveSystemPrompt(config.prompt);

  let totalInput = 0;
  let totalOutput = 0;
  let totalTokens = 0;
  let hasUsage = false;

  const accumulateUsage = (usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  }) => {
    if (!usage) return;
    hasUsage = true;
    totalInput += usage.inputTokens ?? 0;
    totalOutput += usage.outputTokens ?? 0;
    totalTokens += usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  };

  let digestBody: string;
  if (chunks.length === 1) {
    onProgress?.({
      stage: 'llm',
      message: `Generating digest via ${config.llm.model} (${config.llm.apiMode}, reasoning=${config.llm.reasoningEffort ?? 'none'})...`,
      detail: { chunks: 1, model: config.llm.model },
    });
    const userPrompt = buildSinglePassUserPrompt(
      range,
      chunks[0],
      config.prompt.language,
    );
    const res = await client.complete(systemPrompt, userPrompt);
    accumulateUsage(res.usage);
    digestBody = res.text;
  } else {
    const partials: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      onProgress?.({
        stage: 'llm',
        message: `Map phase ${i + 1}/${chunks.length} via ${config.llm.model}...`,
        detail: { chunkIndex: i, totalChunks: chunks.length },
      });
      const mapPrompt = buildMapPrompt(range, chunks[i], i, chunks.length);
      const res = await client.complete(systemPrompt, mapPrompt);
      accumulateUsage(res.usage);
      partials.push(res.text);
    }

    onProgress?.({
      stage: 'llm',
      message: `Reduce phase merging ${chunks.length} chunks via ${config.llm.model}...`,
      detail: { totalChunks: chunks.length },
    });
    const reducePrompt = buildReducePrompt(
      range,
      partials,
      config.prompt.language,
    );
    const reduced = await client.complete(systemPrompt, reducePrompt);
    accumulateUsage(reduced.usage);
    digestBody = reduced.text;
  }

  const headerMeta = [
    `# 每日认知同步与实现对齐（${range.label}）`,
    '',
    `> 生成时间: ${new Date().toLocaleString()} | 模型: \`${config.llm.model}\` (${config.llm.apiMode}, reasoning=${config.llm.reasoningEffort ?? 'none'}) | 会话数: ${collected.stats.totalSessions} | 用户轮次: ${collected.stats.totalUserMessages}`,
    '',
  ].join('\n');

  const digestMarkdown = `${headerMeta}${digestBody.trim()}\n`;

  let outputPath: string | undefined;
  let rawOutputPath: string | undefined;

  if (options.writeOutputFile !== false) {
    outputPath = resolveOutputFilePath(config, range, options.outputFilePath);
    ensureDirForFile(outputPath);
    fs.writeFileSync(outputPath, digestMarkdown, 'utf8');

    if (config.output.saveRaw) {
      rawOutputPath = path.join(
        path.dirname(outputPath),
        `${range.label}-raw.md`,
      );
      ensureDirForFile(rawOutputPath);
      fs.writeFileSync(rawOutputPath, rawMarkdown, 'utf8');
    }

    onProgress?.({
      stage: 'write',
      message: `Saved digest to ${outputPath}`,
      detail: { outputPath, rawOutputPath },
    });
  }

  return {
    range,
    collected,
    rawMarkdown,
    chunksCount: chunks.length,
    digestMarkdown,
    outputPath,
    rawOutputPath,
    warnings: collected.warnings,
    usage: hasUsage
      ? {
          inputTokens: totalInput,
          outputTokens: totalOutput,
          totalTokens,
        }
      : undefined,
  };
}
