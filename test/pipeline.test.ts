import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getDefaultConfig } from '../src/config/defaults.js';
import { loadConfig, maskConfigSecrets } from '../src/config/loader.js';
import { collectSessions } from '../src/core/collector.js';
import { buildSessionFileName, buildTranscriptChunks, parseChunkIndex } from '../src/core/formatter.js';
import {
  buildChatCompletionParams,
  buildResponsesParams,
  type LlmClient,
} from '../src/core/llm.js';
import { runDailySync } from '../src/core/pipeline.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { SessionProvider } from '../src/providers/types.js';
import type { SessionRecord } from '../src/types.js';
import { buildDateRange } from '../src/utils/date.js';

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-sync-pipe-'));
  return Promise.resolve(fn(dir)).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('loadConfig merges defaults < global < local < env < CLI overrides and masks secrets', async () => {
  await withTempDir((dir) => {
    const globalCfg = path.join(dir, 'global.json');
    const localCfg = path.join(dir, 'daily-sync.config.json');

    fs.writeFileSync(
      globalCfg,
      JSON.stringify({
        llm: { model: 'global-model', baseURL: 'https://global.example/v1' },
      }),
    );
    fs.writeFileSync(
      localCfg,
      JSON.stringify({
        llm: { model: 'local-model', reasoningEffort: 'low' },
        output: { saveRaw: true },
      }),
    );

    const cfg = loadConfig(
      { model: 'cli-model' },
      {
        cwd: dir,
        globalConfigPath: globalCfg,
        env: {
          OPENAI_API_KEY: 'test-api-key-12345678',
          DAILY_SYNC_REASONING_EFFORT: 'high',
        },
      },
    );

    assert.equal(cfg.llm.baseURL, 'https://global.example/v1');
    assert.equal(cfg.llm.apiKey, 'test-api-key-12345678');
    assert.equal(cfg.llm.reasoningEffort, 'high');
    assert.equal(cfg.llm.model, 'cli-model');
    assert.equal(cfg.output.saveRaw, true);

    const masked = maskConfigSecrets(cfg);
    assert.equal(masked.llm.apiKey, 'test***5678');
  });
});

test('OpenAI payload builders handle chat vs responses and omit temperature when reasoning is active', () => {
  const base = getDefaultConfig().llm;
  const chatReasoning = buildChatCompletionParams(
    { ...base, model: 'gpt-5', reasoningEffort: 'high', temperature: 0.7, maxTokens: 4000 },
    'sys',
    'usr',
  );
  assert.equal(chatReasoning.reasoning_effort, 'high');
  assert.equal(chatReasoning.max_completion_tokens, 4000);
  assert.equal('temperature' in chatReasoning, false);

  const chatNoReasoning = buildChatCompletionParams(
    { ...base, model: 'gpt-4o', reasoningEffort: 'none', temperature: 0.3, maxTokens: 2000 },
    'sys',
    'usr',
  );
  assert.equal('reasoning_effort' in chatNoReasoning, false);
  assert.equal(chatNoReasoning.temperature, 0.3);
  assert.equal(chatNoReasoning.max_tokens, 2000);

  const respReasoning = buildResponsesParams(
    {
      ...base,
      apiMode: 'responses',
      model: 'o3',
      reasoningEffort: 'xhigh',
      temperature: 0.5,
      maxTokens: 5000,
    },
    'sys',
    'usr',
  );
  assert.deepEqual(respReasoning.reasoning, { effort: 'xhigh' });
  assert.equal(respReasoning.max_output_tokens, 5000);
  assert.equal('temperature' in respReasoning, false);
});

test('buildTranscriptChunks splits sessions and runDailySync supports single-pass, map-reduce, dryRun, and saveRaw', async () => {
  await withTempDir(async (dir) => {
    const range = buildDateRange({ date: '2026-12-02' });
    const sessions: SessionRecord[] = [
      {
        id: 's1',
        source: 'codex',
        sourceDisplayName: 'Codex CLI',
        project: 'alpha',
        title: 'Task 1',
        updatedAt: range.startMs + 1000,
        messages: [
          { role: 'user', text: 'A'.repeat(2500) },
          { role: 'assistant', text: 'B'.repeat(2500) },
        ],
      },
      {
        id: 's2',
        source: 'claude',
        sourceDisplayName: 'Claude Code',
        project: 'beta',
        title: 'Task 2',
        updatedAt: range.startMs + 2000,
        messages: [
          { role: 'user', text: 'C'.repeat(2500) },
          { role: 'assistant', text: 'D'.repeat(2500) },
        ],
      },
    ];

    const multiChunks = buildTranscriptChunks(sessions, 5500);
    assert.ok(multiChunks.length >= 2);

    const mockProvider: SessionProvider = {
      id: 'codex',
      displayName: 'Codex CLI',
      description: 'Mock',
      getDefaultPaths: () => [],
      isAvailable: async () => true,
      collect: async () => sessions,
    };
    const registry = new ProviderRegistry();
    registry.register(mockProvider);

    let llmCalls = 0;
    const mockClient: LlmClient = {
      async complete(_sys, user) {
        llmCalls++;
        return {
          text: user.includes('分片')
            ? `### 知识萃取候选\n- 关键知识点 ${llmCalls}`
            : '## 一、今日带走的硬核知识（Knowledge Takeaways）\n- 合并完成',
          usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
        };
      },
    };

    const config = getDefaultConfig();
    config.output.dir = dir;
    config.output.saveRaw = true;
    config.extract.maxContextChars = 5500;

    // 1) Dry run should not call LLM or write files
    const dryRes = await runDailySync({
      config,
      registry,
      range,
      dryRun: true,
      llmClient: mockClient,
    });
    assert.equal(llmCalls, 0);
    assert.equal(dryRes.outputPath, undefined);
    assert.ok(dryRes.chunksCount >= 2);

    // 2) Full map-reduce run
    const fullRes = await runDailySync({
      config,
      registry,
      range,
      llmClient: mockClient,
    });
    assert.equal(llmCalls, fullRes.chunksCount + 1);
    assert.ok(fullRes.outputPath && fs.existsSync(fullRes.outputPath));
    assert.ok(fullRes.rawOutputPath && fs.existsSync(fullRes.rawOutputPath));
    assert.equal(fullRes.usage?.totalTokens, (fullRes.chunksCount + 1) * 150);
  });
});

test('collectSessions filters by project/cwd and parseChunkIndex validates chunk specs', async () => {
  const range = buildDateRange({ date: '2026-12-02' });
  const sessions: SessionRecord[] = [
    {
      id: 'p1',
      source: 'codex',
      sourceDisplayName: 'Codex CLI',
      project: 'AlphaSDK',
      cwd: '/tmp/workspace/mobile/AlphaSDK',
      updatedAt: range.startMs + 1000,
      messages: [{ role: 'user', text: 'Question 1' }],
    },
    {
      id: 'p2',
      source: 'codex',
      sourceDisplayName: 'Codex CLI',
      project: 'BetaApp',
      cwd: '/tmp/workspace/web/BetaApp',
      updatedAt: range.startMs + 2000,
      messages: [{ role: 'user', text: 'Question 2' }],
    },
  ];

  const registry = new ProviderRegistry();
  registry.register({
    id: 'codex',
    displayName: 'Codex CLI',
    description: 'Mock',
    getDefaultPaths: () => [],
    isAvailable: async () => true,
    collect: async () => sessions,
  });

  const config = getDefaultConfig();
  const byProject = await collectSessions(registry, config, range, {
    projects: ['alphasdk'],
  });
  assert.equal(byProject.sessions.length, 1);
  assert.equal(byProject.sessions[0].id, 'p1');

  const byCwd = await collectSessions(registry, config, range, {
    projects: ['workspace/mobile'],
  });
  assert.equal(byCwd.sessions.length, 1);
  assert.equal(byCwd.sessions[0].id, 'p1');

  assert.equal(parseChunkIndex('1'), 1);
  assert.equal(parseChunkIndex('2/5'), 2);
  assert.throws(() => parseChunkIndex('0'), />= 1/);
  assert.throws(() => parseChunkIndex('abc'), /Invalid chunk index/);

  assert.equal(getDefaultConfig().extract.maxMessageChars, 0);
  const overridden = loadConfig({ maxMessageChars: 4000 }, { env: {} });
  assert.equal(overridden.extract.maxMessageChars, 4000);

  const fileName = buildSessionFileName(0, 12, sessions[0]);
  assert.equal(fileName, '01-codex-alphasdk-p1.md');
});
