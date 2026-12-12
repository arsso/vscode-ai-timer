const fs = require('node:fs/promises');
const path = require('node:path');

const snapshotName = 'gemini-quota.json';

function parseGeminiLimits(payload, capturedAt = Date.now()) {
  const windows = [];
  for (const [id, bucket] of Object.entries(payload?.quota ?? {})) {
    if (!/^gemini(?:[-_.][a-z0-9]+)*$/i.test(id) || bucket?.disabled) continue;
    const fraction = bucket?.remaining_fraction;
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
    let resetsAt = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
    if (!Number.isFinite(resetsAt) && Number.isFinite(bucket.reset_in_seconds) && bucket.reset_in_seconds >= 0) {
      resetsAt = capturedAt + bucket.reset_in_seconds * 1000;
    }
    const label = /(?:5[-_.]?h|five[-_.]?hour)(?:$|[-_.])/i.test(id) ? '5h'
      : /(?:weekly|7[-_.]?d|seven[-_.]?day)(?:$|[-_.])/i.test(id) ? 'Weekly'
        : id === 'gemini' ? 'Quota' : id.slice('gemini-'.length);
    windows.push({ label, used: (1 - fraction) * 100, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null });
  }
  const priority = window => window.label === '5h' ? 0 : window.label === 'Weekly' ? 1 : 2;
  return windows.sort((a, b) => priority(a) - priority(b));
}

// Output of `agy usage --json`: quota groups whose buckets match the status-line payload's quota entries.
function parseAntigravityUsage(response, capturedAt = Date.now()) {
  if (response?.status !== 'SUCCESS' || response?.command?.name !== 'usage') return [];
  const quota = {};
  for (const group of response.command.data?.groups ?? []) {
    for (const bucket of group?.buckets ?? []) {
      if (typeof bucket?.id === 'string') quota[bucket.id] = bucket;
    }
  }
  return parseGeminiLimits({ quota }, capturedAt);
}

async function readGemini(storagePath, signal) {
  const file = path.join(storagePath, snapshotName);
  let snapshot;
  try {
    snapshot = JSON.parse(await fs.readFile(file, { encoding: 'utf8', signal }));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('Use AI Usage: Set Up Gemini, then open /usage in Antigravity CLI.');
    }
    throw new Error('Could not read the Gemini quota report.');
  }
  if (!Number.isFinite(snapshot?.observedAt) || !Array.isArray(snapshot.windows)) {
    throw new Error('The Gemini quota report is invalid. Refresh /usage in Antigravity CLI.');
  }
  const windows = snapshot.windows.filter(window =>
    typeof window?.label === 'string' && Number.isFinite(window.used) &&
    (window.resetsAt === null || Number.isFinite(window.resetsAt))
  );
  if (!windows.length) throw new Error('Antigravity did not report a percentage-based Gemini quota.');
  return { windows, observedAt: snapshot.observedAt };
}

// VS Code copies this file into its stable global storage for use as an Antigravity status-line command.
async function capture() {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1024 * 1024) return;
  }
  const payload = JSON.parse(input);
  const observedAt = Date.now();
  const windows = parseGeminiLimits(payload, observedAt);
  if (!windows.length) return;

  const file = path.join(__dirname, snapshotName);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    const report = JSON.stringify({ observedAt, windows });
    await fs.writeFile(temporary, report, { mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

if (require.main === module) {
  capture().catch(() => { process.exitCode = 1; });
}

module.exports = { parseAntigravityUsage, parseGeminiLimits, readGemini };
