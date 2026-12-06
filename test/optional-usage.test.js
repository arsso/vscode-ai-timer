const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { parseCopilotLimits, readCopilot } = require('../src/copilot');
const { parseGeminiLimits, readGemini } = require('../src/gemini');
const { kiloTokenKey, fetchKiloBalance, readKilo } = require('../src/kilo');

test('Gemini reads only percentage-based, enabled Gemini buckets', () => {
  const captured = Date.UTC(2026, 11, 6);
  const reset = Date.UTC(2026, 11, 10);
  const payload = { quota: {
    'gemini-weekly': { remaining_fraction: 0.75, reset_time: new Date(reset).toISOString() },
    'gemini-5h': { remaining_fraction: 0.5, reset_in_seconds: 60 },
    'gemini-credits': { remaining_amount: 40 },
    'gemini-disabled': { remaining_fraction: 0.5, disabled: true },
    'claude-weekly': { remaining_fraction: 0.5 }
  } };
  assert.deepEqual(parseGeminiLimits(payload, captured), [
    { label: '5h', used: 50, resetsAt: captured + 60_000 },
    { label: 'Weekly', used: 25, resetsAt: reset }
  ]);
});

test('Antigravity status-line bridge stores quota without session metadata', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-usage-gemini-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const bridge = path.join(directory, 'gemini-statusline.cjs');
  await fs.copyFile(require.resolve('../src/gemini'), bridge);
  const child = execFile(process.execPath, [bridge]);
  child.stdin.end(JSON.stringify({
    email: 'private@example.test',
    transcript_path: '/private/transcript.jsonl',
    quota: { 'gemini-weekly': { remaining_fraction: 0.25 } }
  }));
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  const snapshot = JSON.parse(await fs.readFile(path.join(directory, 'gemini-quota.json'), 'utf8'));
  assert.deepEqual(Object.keys(snapshot).sort(), ['observedAt', 'windows']);
  assert.deepEqual(await readGemini(directory), {
    observedAt: snapshot.observedAt,
    windows: [{ label: 'Weekly', used: 75, resetsAt: null }]
  });
});

test('Copilot prioritizes AI credits and ignores unlimited or unallocated quota', () => {
  const reset = '2026-12-31T23:59:00Z';
  const windows = parseCopilotLimits({
    token_based_billing: true,
    quota_reset_date_utc: '2027-01-01T00:00:00Z',
    quota_snapshots: {
      premium_interactions: { entitlement: 100, percent_remaining: 25, quota_reset_at: reset },
      chat: { unlimited: true, percent_remaining: 100 },
      completions: { entitlement: 0, percent_remaining: 0 }
    }
  });
  assert.deepEqual(windows, [{ label: 'AI Credits', used: 75, resetsAt: Date.parse(reset) }]);
  assert.deepEqual(parseCopilotLimits({
    quota_reset_date: '2027-01-01',
    monthly_quotas: { chat: 50 },
    limited_user_quotas: { chat: 25 }
  }), [{ label: 'Chat', used: 50, resetsAt: Date.UTC(2027, 0, 1) }]);
});

test('Copilot uses an approved VS Code session without requesting a login during refresh', async t => {
  let session;
  const vscode = { authentication: { async getSession(provider, scopes, options) {
    assert.equal(provider, 'github');
    assert.deepEqual(scopes, ['read:user']);
    assert.deepEqual(options, { silent: true });
    return session;
  } } };
  const fetch = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.github.com/copilot_internal/user');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer test-session');
    return { ok: true, json: async () => ({ quota_snapshots: { chat: { percent_remaining: 75 } } }) };
  });
  const signal = new AbortController().signal;
  await assert.rejects(readCopilot(vscode, signal), /Connect Copilot/);
  assert.equal(fetch.mock.callCount(), 0);
  session = { accessToken: 'test-session' };
  assert.deepEqual(await readCopilot(vscode, signal), { windows: [{ label: 'Chat', used: 25, resetsAt: null }] });
});

test('Kilo reads the personal USD balance and preserves zero', async t => {
  let token;
  const secrets = { async get(key) { assert.equal(key, kiloTokenKey); return token; } };
  const fetch = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.kilo.ai/api/profile/balance');
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => ({ balance: 0 }) };
  });
  await assert.rejects(readKilo(secrets), /Connect Kilo Code/);
  assert.equal(fetch.mock.callCount(), 0);
  token = 'fixture';
  assert.deepEqual(await readKilo(secrets), { windows: [{ label: 'Credit balance', balance: 0, resetsAt: null }] });
});

test('Kilo reports an invalid token or missing balance without displaying zero', async t => {
  const fetch = t.mock.method(global, 'fetch', async () => ({ status: 401 }));
  await assert.rejects(fetchKiloBalance('fixture'), /rejected the API token/);
  fetch.mock.mockImplementation(async () => ({ ok: true, json: async () => ({}) }));
  await assert.rejects(fetchKiloBalance('fixture'), /did not report a credit balance/);
});
