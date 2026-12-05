const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseClaudeReset(text, now) {
  if (!text) return null;
  // The CLI runs with TZ=UTC. Accept only UTC or an unqualified clock time.
  const match = /^(?:([A-Za-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\((?:UTC|Etc\/UTC|GMT)\))?$/i.exec(text.trim());
  if (!match) return null;

  const [, monthName, day, year, hours, minutes, meridiem] = match;
  const hour = Number(hours);
  const minute = Number(minutes ?? 0);
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;
  const hourUtc = meridiem ? hour % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0) : hour;
  const today = new Date(now);
  const currentYear = today.getUTCFullYear();

  if (!monthName) {
    const reset = Date.UTC(currentYear, today.getUTCMonth(), today.getUTCDate(), hourUtc, minute);
    return reset < now - MINUTE ? reset + DAY : reset;
  }

  const month = months.findIndex(value => value.toLowerCase() === monthName.slice(0, 3).toLowerCase());
  if (month === -1) return null;
  let reset = Date.UTC(Number(year ?? currentYear), month, Number(day), hourUtc, minute);
  if (!year && reset < now - 180 * DAY) reset = Date.UTC(currentYear + 1, month, Number(day), hourUtc, minute);
  if (!year && reset > now + 180 * DAY) reset = Date.UTC(currentYear - 1, month, Number(day), hourUtc, minute);
  return new Date(reset).getUTCMonth() === month ? reset : null;
}

function parseClaudeLimits(result, now = Date.now()) {
  const windows = [];
  for (const line of (typeof result === 'string' ? result.split(/\r?\n/) : [])) {
    const match = /^\s*Current (session|week)(?:\s*\(([^)]+)\))?:\s*([0-9]+(?:\.[0-9]+)?)%\s+used(?:\s*[·—-]\s*resets\s+(.+))?\s*$/i.exec(line);
    if (!match) continue;
    const [, period, qualifier, percent, reset] = match;
    const isSession = period.toLowerCase() === 'session';
    const model = qualifier && qualifier.toLowerCase() !== 'all models' ? qualifier : '';
    windows.push({
      label: isSession ? '5h' : model ? `Weekly (${model})` : 'Weekly',
      used: Number(percent),
      resetsAt: parseClaudeReset(reset, now)
    });
  }
  return windows;
}

function codexLabel(minutes) {
  if (minutes === 10080) return 'Weekly';
  if (!Number.isFinite(minutes) || minutes <= 0) return 'Limit';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function parseCodexLimits(result) {
  const snapshot = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  return [snapshot?.primary, snapshot?.secondary]
    .filter(window => Number.isFinite(window?.usedPercent) && window.usedPercent >= 0)
    .sort((a, b) => (a.windowDurationMins ?? Infinity) - (b.windowDurationMins ?? Infinity))
    .map(window => ({
      label: codexLabel(window.windowDurationMins),
      used: window.usedPercent,
      resetsAt: Number.isFinite(window.resetsAt) && window.resetsAt > 0 ? window.resetsAt * 1000 : null
    }));
}

function countdown(resetsAt, now = Date.now()) {
  const minutes = Math.ceil((resetsAt - now) / MINUTE);
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor(minutes / 60) % 24;
  const remainder = minutes % 60;
  return [days && `${days}d`, hours && `${hours}h`, remainder && `${remainder}m`]
    .filter(Boolean).join(' ') || '0m';
}

module.exports = { MINUTE, countdown, parseClaudeLimits, parseCodexLimits };
