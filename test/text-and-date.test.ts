import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDateRange, parseDateInput } from '../src/utils/date.js';
import {
  deriveProjectName,
  stripInjectedNoise,
  truncateSmart,
} from '../src/utils/text.js';

test('parseDateInput handles today, yesterday, YYYY-MM-DD and rejects invalid dates', () => {
  const today = parseDateInput('today');
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(parseDateInput(undefined), today);

  const yesterday = parseDateInput('yesterday');
  assert.match(yesterday, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(yesterday, today);

  assert.equal(parseDateInput('2026-12-01'), '2026-12-01');
  assert.throws(() => parseDateInput('2026-02-30'), /Invalid calendar date/);
  assert.throws(() => parseDateInput('not-a-date'), /Invalid date/);
});

test('buildDateRange builds half-open local day windows and validates ordering', () => {
  const single = buildDateRange({ date: '2026-12-01' });
  assert.equal(single.label, '2026-12-01');
  assert.equal(single.endMs - single.startMs, 24 * 60 * 60 * 1000);

  const span = buildDateRange({ from: '2026-12-01', to: '2026-12-02' });
  assert.equal(span.label, '2026-12-01_to_2026-12-02');
  assert.equal(span.endMs - span.startMs, 2 * 24 * 60 * 60 * 1000);

  assert.throws(
    () => buildDateRange({ from: '2026-12-05', to: '2026-12-01' }),
    /must not be after/,
  );
});

test('stripInjectedNoise removes Codex scaffolding and Claude XML tags', () => {
  assert.equal(
    stripInjectedNoise('# AGENTS.md instructions for /tmp/repo\n\n<INSTRUCTIONS>...', 'codex'),
    '',
  );
  assert.equal(
    stripInjectedNoise(
      '<environment_context>\n<cwd>/tmp/repo</cwd>\n</environment_context>\n\nReal question\n<oai-mem-citation><rollout_ids>abc</rollout_ids></oai-mem-citation>',
      'codex',
    ),
    'Real question',
  );
  assert.equal(
    stripInjectedNoise(
      '<system-reminder>secret prompt</system-reminder>\nHello\n<local-command-caveat>x</local-command-caveat>',
      'claude',
    ),
    'Hello',
  );
});

test('truncateSmart preserves head and tail with omitted count', () => {
  const longText = `${'A'.repeat(100)}${'B'.repeat(100)}`;
  const truncated = truncateSmart(longText, 100);
  assert.ok(truncated.startsWith('A'.repeat(70)));
  assert.ok(truncated.endsWith('B'.repeat(30)));
  assert.match(truncated, /已截断 100 字符/);
  assert.equal(truncateSmart('short', 100), 'short');
});

test('deriveProjectName extracts basename cleanly', () => {
  assert.equal(deriveProjectName('/workspace/projects/daily-synchronization/'), 'daily-synchronization');
  assert.equal(deriveProjectName(undefined), undefined);
});
