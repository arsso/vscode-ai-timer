const assert = require('node:assert/strict');
const test = require('node:test');
const { countdown, parseClaudeLimits, parseCodexLimits } = require('../src/limits');

test('Claude reads the session, weekly, and model-specific windows across New Year', () => {
  const output = [
    'You are currently using your subscription to power your Claude Code usage',
    'Current session: 7% used · resets Jan 1 at 12:30am (UTC)',
    'Current week (all models): 42% used · resets Jan 3 at 12pm (UTC)',
    'Current week (Fable): 5.5% used · resets Jan 3 at 11:59am (UTC)',
    "What's contributing to your usage?",
    '  93%  Start fresh when you switch tasks'
  ].join('\n');
  assert.deepEqual(parseClaudeLimits(output, Date.UTC(2026, 11, 31, 23)), [
    { label: '5h', used: 7, resetsAt: Date.UTC(2027, 0, 1, 0, 30) },
    { label: 'Weekly', used: 42, resetsAt: Date.UTC(2027, 0, 3, 12) },
    { label: 'Weekly (Fable)', used: 5.5, resetsAt: Date.UTC(2027, 0, 3, 11, 59) }
  ]);
});

test('Claude preserves known percentages when reset times are absent', () => {
  assert.deepEqual(parseClaudeLimits('Current week: 0% used'), [
    { label: 'Weekly', used: 0, resetsAt: null }
  ]);
  assert.deepEqual(parseClaudeLimits('Model usage: 99%'), []);
});

test('Codex accepts a weekly-only account and the older rateLimits response', () => {
  const result = { rateLimits: { primary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: 1796906292 } } };
  assert.deepEqual(parseCodexLimits(result), [{ label: 'Weekly', used: 17, resetsAt: 1796906292000 }]);
  assert.deepEqual(parseCodexLimits({ rateLimits: { primary: null } }), []);
});

test('Codex orders short and weekly windows and accepts an unspecified reset', () => {
  const result = { rateLimitsByLimitId: { codex: {
    primary: { usedPercent: 14, windowDurationMins: 10080, resetsAt: 1796906292 },
    secondary: { usedPercent: 0, windowDurationMins: 300, resetsAt: null }
  } } };
  assert.deepEqual(parseCodexLimits(result), [
    { label: '5h', used: 0, resetsAt: null },
    { label: 'Weekly', used: 14, resetsAt: 1796906292000 }
  ]);
});

test('Countdown rounds up and remains readable across days', () => {
  assert.equal(countdown(31_000, 0), '1m');
  assert.equal(countdown(Date.UTC(2026, 11, 7, 1, 5), Date.UTC(2026, 11, 5)), '2d 1h 5m');
});
