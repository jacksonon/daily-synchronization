import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ClaudeProvider } from '../src/providers/claude.js';
import { CodexProvider } from '../src/providers/codex.js';
import { OpenCodeProvider } from '../src/providers/opencode.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { buildDateRange } from '../src/utils/date.js';

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-sync-test-'));
  return Promise.resolve(fn(dir)).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('OpenCodeProvider supports v2 session_part, v2 inline content, legacy v1, and subagent filtering', async () => {
  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, 'opencode.db');
    const db = new DatabaseSync(dbPath);
    const range = buildDateRange({ date: '2026-12-01' });
    const t0 = range.startMs + 10_000;

    db.exec(`
      CREATE TABLE session_v2 (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE session_message (
        id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
        time_created INTEGER, time_updated INTEGER, data TEXT
      );
      CREATE TABLE session_part (
        message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT,
        time_created INTEGER, data TEXT
      );
      CREATE TABLE session (
        id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT, title TEXT,
        time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT
      );
    `);

    // 1) v2 with session_part (and synthetic part to ignore)
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_v2_parts',
      null,
      '/tmp/proj-a',
      'V2 Parts Session',
      t0,
      t0 + 2000,
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm1',
      'ses_v2_parts',
      'user',
      1,
      t0,
      t0,
      JSON.stringify({ text: 'How does Firebase swizzling work?' }),
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm2',
      'ses_v2_parts',
      'assistant',
      2,
      t0 + 1000,
      t0 + 1000,
      JSON.stringify({ content: [] }),
    );
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)').run(
      'm2',
      'ses_v2_parts',
      0,
      'text',
      t0 + 1000,
      JSON.stringify({ type: 'text', text: 'Synthetic context', synthetic: true }),
    );
    db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)').run(
      'm2',
      'ses_v2_parts',
      1,
      'text',
      t0 + 1001,
      JSON.stringify({ type: 'text', text: 'It uses KVO on UNUserNotificationCenter.delegate.' }),
    );

    // 2) v2 transitional inline content
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_v2_inline',
      null,
      '/tmp/proj-b',
      'V2 Inline Session',
      t0 + 5000,
      t0 + 7000,
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm3',
      'ses_v2_inline',
      'user',
      1,
      t0 + 5000,
      t0 + 5000,
      JSON.stringify({ text: 'Check inline storage' }),
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm4',
      'ses_v2_inline',
      'assistant',
      2,
      t0 + 6000,
      t0 + 6000,
      JSON.stringify({
        content: [
          { type: 'reasoning', text: 'internal thoughts' },
          { type: 'text', text: 'Inline text answer works.' },
        ],
      }),
    );

    // 3) v2 subagent
    db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_v2_sub',
      'ses_v2_parts',
      '/tmp/proj-a',
      'Subagent task',
      t0 + 8000,
      t0 + 9000,
    );
    db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm5',
      'ses_v2_sub',
      'user',
      1,
      t0 + 8000,
      t0 + 8000,
      JSON.stringify({ text: 'Subagent prompt' }),
    );

    // 4) legacy v1 + duplicate of ses_v2_parts
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_v2_parts',
      null,
      '/tmp/proj-a',
      'Duplicate',
      t0,
      t0 + 2000,
    );
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run(
      'ses_v1',
      null,
      '/tmp/proj-legacy',
      'Legacy Session',
      t0 + 10_000,
      t0 + 12_000,
    );
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'lm1',
      'ses_v1',
      t0 + 10_000,
      JSON.stringify({ role: 'user' }),
    );
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run(
      'lp1',
      'lm1',
      'ses_v1',
      t0 + 10_000,
      JSON.stringify({ type: 'text', text: 'Legacy question' }),
    );
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)').run(
      'lm2',
      'ses_v1',
      t0 + 11_000,
      JSON.stringify({ role: 'assistant' }),
    );
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)').run(
      'lp2',
      'lm2',
      'ses_v1',
      t0 + 11_000,
      JSON.stringify({ type: 'text', text: 'Legacy answer' }),
    );
    db.close();

    const provider = new OpenCodeProvider();
    const cfg = { enabled: true, paths: [dbPath] };

    const mainOnly = await provider.collect(
      { range, includeSubagents: false, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(mainOnly.length, 3);
    assert.equal(mainOnly[0].messages[1].text, 'It uses KVO on UNUserNotificationCenter.delegate.');
    assert.equal(mainOnly[1].messages[1].text, 'Inline text answer works.');
    assert.equal(mainOnly[2].messages[1].text, 'Legacy answer');

    const withSubs = await provider.collect(
      { range, includeSubagents: true, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(withSubs.length, 4);
  });
});

test('CodexProvider filters AGENTS.md/environment_context, handles subagents, and supports event_msg fallback', async () => {
  await withTempDir(async (dir) => {
    const range = buildDateRange({ date: '2026-12-02' });
    const tsIso = new Date(range.startMs + 60_000).toISOString();

    const mainFile = path.join(dir, 'main.jsonl');
    fs.writeFileSync(
      mainFile,
      [
        JSON.stringify({
          timestamp: tsIso,
          type: 'session_meta',
          payload: { session_id: 'codex-1', cwd: '/tmp/app-one', thread_source: 'user' },
        }),
        JSON.stringify({
          timestamp: tsIso,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: '# AGENTS.md instructions for /tmp/app-one\nrules' },
              { type: 'input_text', text: '<environment_context>\n<cwd>/tmp/app-one</cwd>\n</environment_context>' },
            ],
          },
        }),
        JSON.stringify({
          timestamp: tsIso,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Why did the lock deadlock?' }],
          },
        }),
        JSON.stringify({
          timestamp: tsIso,
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            phase: 'final',
            content: [{ type: 'output_text', text: 'Because lock order was inverted.' }],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const subFile = path.join(dir, 'sub.jsonl');
    fs.writeFileSync(
      subFile,
      [
        JSON.stringify({
          timestamp: tsIso,
          type: 'session_meta',
          payload: {
            session_id: 'codex-sub',
            cwd: '/tmp/app-one',
            source: { subagent: 'review' },
          },
        }),
        JSON.stringify({
          timestamp: tsIso,
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Review diff' },
        }),
        JSON.stringify({
          timestamp: tsIso,
          type: 'event_msg',
          payload: { type: 'agent_message', message: 'No issues found' },
        }),
      ].join('\n'),
      'utf8',
    );

    const provider = new CodexProvider();
    const cfg = { enabled: true, paths: [dir] };

    const mainOnly = await provider.collect(
      { range, includeSubagents: false, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(mainOnly.length, 1);
    assert.equal(mainOnly[0].id, 'codex-1');
    assert.equal(mainOnly[0].project, 'app-one');
    assert.deepEqual(
      mainOnly[0].messages.map((m) => [m.role, m.text]),
      [
        ['user', 'Why did the lock deadlock?'],
        ['assistant', 'Because lock order was inverted.'],
      ],
    );

    const withSubs = await provider.collect(
      { range, includeSubagents: true, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(withSubs.length, 2);
    const sub = withSubs.find((s) => s.id === 'codex-sub');
    assert.ok(sub);
    assert.equal(sub.messages[0].text, 'Review diff');
    assert.equal(sub.messages[1].text, 'No issues found');
  });
});

test('ClaudeProvider extracts clean user/assistant text and skips meta, sidechain, tool_result, and subagents', async () => {
  await withTempDir(async (dir) => {
    const range = buildDateRange({ date: '2026-11-28' });
    const tsIso = new Date(range.startMs + 60_000).toISOString();

    const mainFile = path.join(dir, 'session-a.jsonl');
    fs.writeFileSync(
      mainFile,
      [
        JSON.stringify({
          type: 'ai-title',
          aiTitle: 'Fix attribution parsing',
          sessionId: 'claude-1',
        }),
        JSON.stringify({
          type: 'user',
          isMeta: true,
          timestamp: tsIso,
          cwd: '/tmp/sdk',
          sessionId: 'claude-1',
          message: { role: 'user', content: 'Meta system prompt' },
        }),
        JSON.stringify({
          type: 'user',
          isSidechain: true,
          timestamp: tsIso,
          cwd: '/tmp/sdk',
          sessionId: 'claude-1',
          message: { role: 'user', content: 'Sidechain prompt' },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsIso,
          cwd: '/tmp/sdk',
          sessionId: 'claude-1',
          message: {
            role: 'user',
            content: '<system-reminder>noise</system-reminder>Verify field sanitization',
          },
        }),
        JSON.stringify({
          type: 'user',
          timestamp: tsIso,
          cwd: '/tmp/sdk',
          sessionId: 'claude-1',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 't1', content: 'huge output' }],
          },
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: tsIso,
          cwd: '/tmp/sdk',
          sessionId: 'claude-1',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'hmm...' },
              { type: 'tool_use', name: 'Read', input: {} },
              { type: 'text', text: 'Sanitization matches the spec.' },
            ],
          },
        }),
      ].join('\n'),
      'utf8',
    );

    const subDir = path.join(dir, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(subDir, 'sub.jsonl'),
      JSON.stringify({
        type: 'user',
        timestamp: tsIso,
        sessionId: 'claude-sub',
        message: { role: 'user', content: 'Subagent task' },
      }),
      'utf8',
    );

    const provider = new ClaudeProvider();
    const cfg = { enabled: true, paths: [dir] };

    const mainOnly = await provider.collect(
      { range, includeSubagents: false, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(mainOnly.length, 1);
    assert.equal(mainOnly[0].title, 'Fix attribution parsing');
    assert.deepEqual(
      mainOnly[0].messages.map((m) => [m.role, m.text]),
      [
        ['user', 'Verify field sanitization'],
        ['assistant', 'Sanitization matches the spec.'],
      ],
    );

    const withSubs = await provider.collect(
      { range, includeSubagents: true, maxMessageChars: 2000, minUserMessages: 1 },
      cfg,
    );
    assert.equal(withSubs.length, 2);
  });
});

test('ProviderRegistry loads custom provider plugins dynamically', async () => {
  await withTempDir(async (dir) => {
    const pluginPath = path.join(dir, 'custom-gemini.mjs');
    fs.writeFileSync(
      pluginPath,
      `export default {
        id: 'gemini',
        displayName: 'Gemini CLI',
        description: 'Custom test provider',
        getDefaultPaths() { return ['/tmp/gemini']; },
        async isAvailable() { return true; },
        async collect(query) {
          return [{
            id: 'gem-1',
            source: 'gemini',
            sourceDisplayName: 'Gemini CLI',
            project: 'demo',
            updatedAt: query.range.startMs + 1000,
            messages: [{ role: 'user', text: 'Custom plugin works' }],
          }];
        },
      };`,
      'utf8',
    );

    const registry = new ProviderRegistry();
    const warnings = await registry.loadCustomProviders([pluginPath]);
    assert.equal(warnings.length, 0);
    const gemini = registry.get('gemini');
    assert.ok(gemini);
    const sessions = await gemini.collect(
      {
        range: buildDateRange({ date: '2026-12-02' }),
        includeSubagents: false,
        maxMessageChars: 2000,
        minUserMessages: 1,
      },
      { enabled: true },
    );
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].messages[0].text, 'Custom plugin works');
  });
});
