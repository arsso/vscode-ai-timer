const scopes = ['read:user'];
const quotaTypes = [
  ['premium_interactions', 'Premium'],
  ['chat', 'Chat'],
  ['completions', 'Completions']
];

function resetTime(value) {
  const reset = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(reset) ? reset : null;
}

function parseCopilotLimits(data) {
  const defaultReset = resetTime(data?.quota_reset_date_utc) ?? resetTime(data?.quota_reset_date);
  const windows = [];
  for (const [key, label] of quotaTypes) {
    const quota = data?.quota_snapshots?.[key];
    if (quota?.unlimited || (quota?.entitlement != null && Number(quota.entitlement) <= 0)) continue;
    let remaining = quota?.percent_remaining;
    if (!quota) {
      const maximum = data?.monthly_quotas?.[key];
      const available = data?.limited_user_quotas?.[key];
      if (Number.isFinite(maximum) && maximum > 0 && Number.isFinite(available)) remaining = available / maximum * 100;
    }
    if (!Number.isFinite(remaining)) continue;
    windows.push({
      label: key === 'premium_interactions' && data.token_based_billing ? 'AI Credits' : label,
      used: 100 - Math.min(100, Math.max(0, remaining)),
      resetsAt: resetTime(quota?.quota_reset_at) ?? defaultReset
    });
  }
  return windows;
}

function connectCopilot(vscode) {
  return vscode.authentication.getSession('github', scopes, { createIfNone: true });
}

async function readCopilot(vscode, signal) {
  const session = await vscode.authentication.getSession('github', scopes, { silent: true });
  if (!session) throw new Error('Use AI Usage: Connect Copilot to grant access to your GitHub session.');
  signal.throwIfAborted();

  const response = await fetch('https://api.github.com/copilot_internal/user', {
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AI-Usage-Timer'
    },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  }).catch(() => { throw new Error('Could not reach GitHub to read Copilot usage.'); });
  if (response.status === 401 || response.status === 403) {
    throw new Error('GitHub denied access to Copilot usage. Check your signed-in account and Copilot plan.');
  }
  if (!response.ok) throw new Error('GitHub could not return Copilot usage.');

  const usage = await response.json().catch(() => { throw new Error('GitHub returned an unreadable Copilot usage response.'); });
  const windows = parseCopilotLimits(usage);
  if (!windows.length) throw new Error('GitHub did not report a metered Copilot allowance for this account.');
  return { windows };
}

module.exports = { connectCopilot, parseCopilotLimits, readCopilot };
