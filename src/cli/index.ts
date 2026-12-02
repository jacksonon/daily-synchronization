#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { Command } from 'commander';
import { GLOBAL_CONFIG_PATH } from '../config/defaults.js';
import {
  type ConfigOverrides,
  loadConfig,
  maskConfigSecrets,
  writeInitialConfig,
} from '../config/loader.js';
import { collectSessions, getProviderStatuses } from '../core/collector.js';
import {
  buildSessionFileName,
  buildTranscriptChunks,
  formatAllSessionsMarkdown,
  formatSessionMarkdown,
  parseChunkIndex,
} from '../core/formatter.js';
import { resolveOutputFilePath, runDailySync } from '../core/pipeline.js';
import { createDefaultRegistry, type ProviderRegistry } from '../providers/registry.js';
import type { ApiMode, AppConfig, ProgressEvent, ReasoningEffort } from '../types.js';
import { buildDateRange, formatLocalTime } from '../utils/date.js';
import { ensureDirForFile, expandHome } from '../utils/fs.js';

interface CommonOptions {
  config?: string;
  includeSubagents?: boolean;
  maxMessageChars?: string;
  sources?: string;
  project?: string;
  date?: string;
  from?: string;
  to?: string;
}

interface RunOptions extends CommonOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  reasoning?: ReasoningEffort;
  apiMode?: ApiMode;
  output?: string;
  saveRaw?: boolean;
  stdout?: boolean;
  dryRun?: boolean;
}

interface ExtractOptions extends CommonOptions {
  stdout?: boolean;
  output?: string;
  json?: boolean;
  maxChunkChars?: string;
  chunk?: string;
  chunksDir?: string;
  sessionsDir?: string;
}

function parseOptionalNonNegativeInt(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected an integer >= 0 (0 = unlimited).`);
  }
  return n;
}

function parseCsvOption(raw?: string): string[] | undefined {
  if (!raw?.trim()) return undefined;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveRunOutputOption(
  outputOpt: string | undefined,
  config: AppConfig,
): { outputDir?: string; outputFilePath?: string } {
  if (!outputOpt?.trim()) return {};
  const expanded = expandHome(outputOpt.trim());
  if (expanded.endsWith('.md') || expanded.endsWith('.markdown')) {
    return { outputFilePath: expanded };
  }
  return { outputDir: outputOpt.trim() ?? config.output.dir };
}

async function initRuntime(overrides: ConfigOverrides): Promise<{
  config: AppConfig;
  registry: ProviderRegistry;
  pluginWarnings: string[];
}> {
  const config = loadConfig(overrides);
  const registry = createDefaultRegistry();
  const pluginWarnings = await registry.loadCustomProviders(config.customProviders);
  return { config, registry, pluginWarnings };
}

function printWarnings(warnings: Array<{ source?: string; message: string }>): void {
  for (const w of warnings) {
    const prefix = w.source ? `[${w.source}] ` : '';
    console.error(`Warning: ${prefix}${w.message}`);
  }
}

function logProgress(event: ProgressEvent): void {
  console.error(`[${event.stage}] ${event.message}`);
}

const program = new Command();

program
  .name('daily-sync')
  .description(
    'Cross-CLI daily cognitive extraction & implementation alignment tool (OpenCode, Claude Code, Codex CLI)',
  )
  .version('0.1.0');

program
  .command('run', { isDefault: true })
  .description('Collect sessions, extract knowledge & alignment via OpenAI-compatible LLM, and save digest')
  .option('-d, --date <date>', 'Target date (today | yesterday | YYYY-MM-DD)', 'today')
  .option('--from <YYYY-MM-DD>', 'Start date (inclusive)')
  .option('--to <YYYY-MM-DD>', 'End date (inclusive)')
  .option('-s, --sources <list>', 'Comma-separated provider IDs (e.g. opencode,claude,codex)')
  .option('-p, --project <list>', 'Comma-separated project names or path fragments')
  .option('-c, --config <path>', 'Path to config JSON file')
  .option('--base-url <url>', 'OpenAI-compatible API base URL')
  .option('--api-key <key>', 'OpenAI-compatible API key')
  .option('-m, --model <model>', 'Model name')
  .option(
    '-r, --reasoning <effort>',
    'Reasoning effort (none | minimal | low | medium | high | xhigh)',
  )
  .option('--api-mode <mode>', 'OpenAI API mode (chat | responses)')
  .option('-o, --output <path>', 'Output markdown file path or directory')
  .option('--save-raw', 'Also save the cleaned raw transcript markdown')
  .option('--include-subagents', 'Include subagent/sidechain sessions')
  .option('--max-message-chars <n>', 'Max chars per single message (0 = lossless unlimited)')
  .option('--stdout', 'Print generated digest to stdout')
  .option('--dry-run', 'Collect & format without calling LLM or writing files')
  .action(async (opts: RunOptions) => {
    const range = buildDateRange({ date: opts.date, from: opts.from, to: opts.to });
    const prelimConfig = loadConfig({ configPath: opts.config });
    const { outputDir, outputFilePath } = resolveRunOutputOption(
      opts.output,
      prelimConfig,
    );

    const { config, registry, pluginWarnings } = await initRuntime({
      configPath: opts.config,
      baseURL: opts.baseUrl,
      apiKey: opts.apiKey,
      model: opts.model,
      apiMode: opts.apiMode,
      reasoningEffort: opts.reasoning,
      outputDir,
      saveRaw: opts.saveRaw,
      includeSubagents: opts.includeSubagents,
      maxMessageChars: parseOptionalNonNegativeInt(
        opts.maxMessageChars,
        '--max-message-chars',
      ),
    });

    if (pluginWarnings.length > 0) {
      printWarnings(pluginWarnings.map((message) => ({ message })));
    }

    const result = await runDailySync({
      config,
      registry,
      range,
      sources: parseCsvOption(opts.sources),
      projects: parseCsvOption(opts.project),
      includeSubagents: opts.includeSubagents,
      outputFilePath,
      dryRun: opts.dryRun,
      writeOutputFile: !opts.stdout,
      onProgress: logProgress,
    });

    printWarnings(result.warnings);

    if (result.collected.sessions.length === 0) {
      console.error(`No qualifying sessions found for ${range.label}.`);
      return;
    }

    if (opts.dryRun) {
      console.log(
        `Dry-run summary for ${range.label}: ${result.collected.stats.totalSessions} session(s), ${result.collected.stats.totalUserMessages} user turn(s), ${result.collected.stats.totalChars} chars, ${result.chunksCount} LLM chunk(s).`,
      );
      if (opts.stdout) {
        console.log('\n' + result.rawMarkdown);
      }
      return;
    }

    if (opts.stdout && result.digestMarkdown) {
      process.stdout.write(result.digestMarkdown);
    } else if (result.outputPath) {
      console.log(`Digest written to: ${result.outputPath}`);
      if (result.rawOutputPath) {
        console.log(`Raw transcript written to: ${result.rawOutputPath}`);
      }
    }

    if (result.usage) {
      console.error(
        `Token usage: input=${result.usage.inputTokens}, output=${result.usage.outputTokens}, total=${result.usage.totalTokens}`,
      );
    }
  });

program
  .command('extract')
  .description('Collect and denoise sessions into transcript without calling an LLM')
  .option('-d, --date <date>', 'Target date (today | yesterday | YYYY-MM-DD)', 'today')
  .option('--from <YYYY-MM-DD>', 'Start date (inclusive)')
  .option('--to <YYYY-MM-DD>', 'End date (inclusive)')
  .option('-s, --sources <list>', 'Comma-separated provider IDs')
  .option('-p, --project <list>', 'Comma-separated project names or path fragments')
  .option('-c, --config <path>', 'Path to config JSON file')
  .option('--include-subagents', 'Include subagent/sidechain sessions')
  .option('--max-message-chars <n>', 'Max chars per single message (0 = lossless unlimited)')
  .option('--max-chunk-chars <n>', 'Target max chars per chunk when splitting', '35000')
  .option('--chunk <spec>', 'Extract a single 1-based chunk (e.g. "1" or "1/4")')
  .option('--chunks-dir <dir>', 'Write all chunks + manifest.json into a directory')
  .option('--sessions-dir <dir>', 'Write one lossless markdown file per session + manifest.json into a directory')
  .option('--stdout', 'Write transcript to stdout')
  .option('-o, --output <path>', 'Write transcript to specific file')
  .option('--json', 'Output structured JSON instead of Markdown')
  .action(async (opts: ExtractOptions) => {
    const range = buildDateRange({ date: opts.date, from: opts.from, to: opts.to });
    const { config, registry, pluginWarnings } = await initRuntime({
      configPath: opts.config,
      includeSubagents: opts.includeSubagents,
      maxMessageChars: parseOptionalNonNegativeInt(
        opts.maxMessageChars,
        '--max-message-chars',
      ),
    });
    printWarnings(pluginWarnings.map((message) => ({ message })));

    const maxChunkChars = Number(opts.maxChunkChars ?? '35000');
    if (!Number.isFinite(maxChunkChars) || maxChunkChars <= 0) {
      throw new Error(`Invalid --max-chunk-chars value "${opts.maxChunkChars}".`);
    }

    const result = await collectSessions(registry, config, range, {
      sources: parseCsvOption(opts.sources),
      projects: parseCsvOption(opts.project),
      includeSubagents: opts.includeSubagents,
    });
    printWarnings(result.warnings);

    if (opts.sessionsDir?.trim()) {
      const targetDir = path.resolve(expandHome(opts.sessionsDir.trim()));
      const manifestPath = path.join(targetDir, 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        for (const entry of fs.readdirSync(targetDir)) {
          if (entry.endsWith('.md') || entry === 'manifest.json') {
            fs.rmSync(path.join(targetDir, entry), { force: true });
          }
        }
      }
      fs.mkdirSync(targetDir, { recursive: true });

      const sessionEntries: Array<{
        index: number;
        id: string;
        source: string;
        sourceDisplayName: string;
        project?: string;
        cwd?: string;
        title?: string;
        startedAt?: number;
        updatedAt: number;
        userMessages: number;
        assistantMessages: number;
        chars: number;
        file: string;
        filePath: string;
      }> = [];

      for (let i = 0; i < result.sessions.length; i++) {
        const s = result.sessions[i];
        const fileName = buildSessionFileName(i, result.sessions.length, s);
        const filePath = path.join(targetDir, fileName);
        const content = `${formatSessionMarkdown(s)}\n`;
        fs.writeFileSync(filePath, content, 'utf8');
        const chars = s.messages.reduce((sum, m) => sum + m.text.length, 0);
        sessionEntries.push({
          index: i + 1,
          id: s.id,
          source: s.source,
          sourceDisplayName: s.sourceDisplayName,
          project: s.project,
          cwd: s.cwd,
          title: s.title,
          startedAt: s.startedAt,
          updatedAt: s.updatedAt,
          userMessages: s.messages.filter((m) => m.role === 'user').length,
          assistantMessages: s.messages.filter((m) => m.role === 'assistant').length,
          chars,
          file: fileName,
          filePath,
        });
      }

      const manifest = {
        range: result.range,
        totalSessions: result.sessions.length,
        totalChars: result.stats.totalChars,
        maxMessageChars: config.extract.maxMessageChars,
        stats: result.stats,
        sessions: sessionEntries,
      };
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
        return;
      }

      console.log(
        `Extracted ${result.sessions.length} session(s) (${result.stats.totalChars} chars, maxMessageChars=${config.extract.maxMessageChars})`,
      );
      console.log(`Manifest: ${manifestPath}`);
      if (sessionEntries.length > 0) {
        console.log('\nSession files:');
        for (const entry of sessionEntries) {
          const proj = entry.project ?? '(no project)';
          const title = (entry.title ?? entry.id).replace(/\s+/g, ' ').slice(0, 60);
          console.log(
            `  ${String(entry.index).padStart(2, '0')}. ${entry.filePath} (${entry.chars} chars | ${entry.source} | ${proj} | ${title})`,
          );
        }
      }
      return;
    }

    if (opts.chunksDir?.trim()) {
      const targetDir = path.resolve(expandHome(opts.chunksDir.trim()));
      fs.mkdirSync(targetDir, { recursive: true });
      const chunks = buildTranscriptChunks(result.sessions, maxChunkChars);
      const padWidth = Math.max(2, String(chunks.length).length);
      const chunkEntries: Array<{ index: number; file: string; chars: number }> = [];

      for (let i = 0; i < chunks.length; i++) {
        const index = i + 1;
        const fileName = `chunk-${String(index).padStart(padWidth, '0')}.md`;
        const filePath = path.join(targetDir, fileName);
        const content = `# AI Agent 对话记录 (${range.label}) — Chunk ${index}/${chunks.length}\n\n${chunks[i]}\n`;
        fs.writeFileSync(filePath, content, 'utf8');
        chunkEntries.push({ index, file: fileName, chars: content.length });
      }

      const manifest = {
        range: result.range,
        totalChunks: chunks.length,
        maxChunkChars,
        stats: result.stats,
        chunks: chunkEntries,
      };
      fs.writeFileSync(
        path.join(targetDir, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
      } else {
        console.log(
          `Extracted ${result.sessions.length} session(s) into ${chunks.length} chunk(s) at ${targetDir}`,
        );
      }
      return;
    }

    let payload: string;
    if (opts.chunk?.trim()) {
      const idx = parseChunkIndex(opts.chunk);
      const chunks = buildTranscriptChunks(result.sessions, maxChunkChars);
      if (chunks.length === 0) {
        console.error(`No qualifying sessions found for ${range.label}.`);
        return;
      }
      if (idx > chunks.length) {
        throw new Error(
          `Chunk ${idx} out of range (available: 1..${chunks.length} for maxChunkChars=${maxChunkChars}).`,
        );
      }
      const chunkText = chunks[idx - 1];
      payload = opts.json
        ? `${JSON.stringify(
            {
              range: result.range,
              chunkIndex: idx,
              totalChunks: chunks.length,
              chars: chunkText.length,
              content: chunkText,
            },
            null,
            2,
          )}\n`
        : `# AI Agent 对话记录 (${range.label}) — Chunk ${idx}/${chunks.length} (${chunkText.length} chars)\n\n${chunkText}\n`;
    } else {
      payload = opts.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : formatAllSessionsMarkdown(range, result.sessions);
    }

    if (opts.output?.trim()) {
      const target = path.resolve(expandHome(opts.output.trim()));
      ensureDirForFile(target);
      fs.writeFileSync(target, payload, 'utf8');
      console.error(`Extracted ${result.sessions.length} session(s) to ${target}`);
      return;
    }

    if (opts.stdout || !opts.output) {
      process.stdout.write(payload);
    }
  });

program
  .command('scan')
  .description('Scan and summarize available sessions across sources and projects')
  .option('-d, --date <date>', 'Target date (today | yesterday | YYYY-MM-DD)', 'today')
  .option('--from <YYYY-MM-DD>', 'Start date (inclusive)')
  .option('--to <YYYY-MM-DD>', 'End date (inclusive)')
  .option('-s, --sources <list>', 'Comma-separated provider IDs')
  .option('-p, --project <list>', 'Comma-separated project names or path fragments')
  .option('-c, --config <path>', 'Path to config JSON file')
  .option('--include-subagents', 'Include subagent/sidechain sessions')
  .option('--max-message-chars <n>', 'Max chars per single message (0 = lossless unlimited)')
  .option('--json', 'Output scan summary as JSON')
  .action(async (opts: CommonOptions & { json?: boolean }) => {
    const range = buildDateRange({ date: opts.date, from: opts.from, to: opts.to });
    const { config, registry, pluginWarnings } = await initRuntime({
      configPath: opts.config,
      includeSubagents: opts.includeSubagents,
      maxMessageChars: parseOptionalNonNegativeInt(
        opts.maxMessageChars,
        '--max-message-chars',
      ),
    });
    printWarnings(pluginWarnings.map((message) => ({ message })));

    const result = await collectSessions(registry, config, range, {
      sources: parseCsvOption(opts.sources),
      projects: parseCsvOption(opts.project),
      includeSubagents: opts.includeSubagents,
    });
    printWarnings(result.warnings);

    const suggestedChunks = buildTranscriptChunks(result.sessions, 35_000).length;

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            range: result.range,
            suggestedChunks,
            stats: result.stats,
            sessions: result.sessions.map((s) => ({
              id: s.id,
              source: s.source,
              project: s.project,
              title: s.title,
              startedAt: s.startedAt,
              updatedAt: s.updatedAt,
              userMessages: s.messages.filter((m) => m.role === 'user').length,
              assistantMessages: s.messages.filter((m) => m.role === 'assistant').length,
              chars: s.messages.reduce((sum, m) => sum + m.text.length, 0),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    console.log(`Date range: ${range.label}`);
    console.log(
      `Totals: ${result.stats.totalSessions} session(s), ${result.stats.totalUserMessages} user turn(s), ${result.stats.totalAssistantMessages} assistant turn(s), ${result.stats.totalChars} chars`,
    );
    if (result.sessions.length > 0) {
      console.log(`Suggested extract chunks (~35k chars/chunk): ${suggestedChunks}`);
    }

    if (result.stats.bySource.length > 0) {
      console.log('\nBy source:');
      for (const s of result.stats.bySource) {
        console.log(
          `  - ${s.displayName} (${s.source}): ${s.sessions} session(s), ${s.userMessages} user / ${s.assistantMessages} assistant, ${s.chars} chars`,
        );
      }
    }

    if (result.stats.projects.length > 0) {
      console.log(`\nProjects: ${result.stats.projects.join(', ')}`);
    }

    if (result.sessions.length > 0) {
      console.log('\nSessions:');
      for (const s of result.sessions) {
        const u = s.messages.filter((m) => m.role === 'user').length;
        const a = s.messages.filter((m) => m.role === 'assistant').length;
        const proj = s.project ?? '(no project)';
        const title = (s.title ?? s.id).replace(/\s+/g, ' ').slice(0, 56);
        console.log(
          `  [${formatLocalTime(s.updatedAt)}] ${s.source.padEnd(8)} | ${proj} | ${title} (${u}u/${a}a)`,
        );
      }
    }
  });

program
  .command('providers')
  .description('List registered session providers and check local availability')
  .option('-c, --config <path>', 'Path to config JSON file')
  .option('--json', 'Output JSON')
  .action(async (opts: { config?: string; json?: boolean }) => {
    const { config, registry, pluginWarnings } = await initRuntime({
      configPath: opts.config,
    });
    printWarnings(pluginWarnings.map((message) => ({ message })));

    const statuses = await getProviderStatuses(registry, config);
    if (opts.json) {
      console.log(JSON.stringify(statuses, null, 2));
      return;
    }

    for (const p of statuses) {
      const avail = p.available ? '✓ available' : '✗ not found';
      const enabled = p.enabled ? 'enabled' : 'disabled';
      const tag = p.isCustom ? ' [custom]' : '';
      console.log(`${p.id}${tag} (${p.displayName}) — ${avail}, ${enabled}`);
      console.log(`  paths: ${p.paths.join(', ')}`);
    }
  });

program
  .command('init')
  .description('Generate initial config file after detecting local agent CLI logs')
  .option('--local', 'Write ./daily-sync.config.json in current directory instead of global config')
  .option('--force', 'Overwrite existing config file')
  .action(async (opts: { local?: boolean; force?: boolean }) => {
    const targetPath = opts.local
      ? path.join(process.cwd(), 'daily-sync.config.json')
      : GLOBAL_CONFIG_PATH;

    if (fs.existsSync(targetPath) && !opts.force) {
      console.error(`Config already exists at ${targetPath}. Pass --force to overwrite.`);
      process.exitCode = 1;
      return;
    }

    const { config, registry } = await initRuntime({});
    const statuses = await getProviderStatuses(registry, config);
    writeInitialConfig(targetPath, statuses);
    console.log(`Created config at: ${targetPath}`);
    for (const s of statuses) {
      console.log(`  - ${s.id}: ${s.available ? 'detected' : 'not found'} (${s.paths.join(', ')})`);
    }
  });

program
  .command('config')
  .description('Print effective merged configuration (with API key masked)')
  .option('-c, --config <path>', 'Path to config JSON file')
  .action((opts: { config?: string }) => {
    const config = loadConfig({ configPath: opts.config });
    const masked = maskConfigSecrets(config);
    const previewOutput = resolveOutputFilePath(config, buildDateRange({ date: 'today' }));
    console.log(
      JSON.stringify(
        {
          ...masked,
          resolvedTodayOutputPath: previewOutput,
        },
        null,
        2,
      ),
    );
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exit(1);
});
