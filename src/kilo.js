const kiloTokenKey = 'kilo-code-api-token';

async function fetchKiloBalance(token, signal = new AbortController().signal) {
  const response = await fetch('https://api.kilo.ai/api/profile/balance', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  }).catch(() => { throw new Error('Could not reach Kilo Code to read the credit balance.'); });

  if (response.status === 401 || response.status === 403) {
    throw new Error('Kilo Code rejected the API token. Run AI Usage: Connect Kilo Code to update it.');
  }
  if (!response.ok) throw new Error('Kilo Code could not return the credit balance.');

  const data = await response.json().catch(() => null);
  if (!Number.isFinite(data?.balance)) throw new Error('Kilo Code did not report a credit balance.');
  return data.balance;
}

async function readKilo(secrets, signal) {
  const token = await secrets.get(kiloTokenKey);
  if (!token) throw new Error('Run AI Usage: Connect Kilo Code to add your personal API token.');
  signal?.throwIfAborted();
  const balance = await fetchKiloBalance(token, signal);
  return { windows: [{ label: 'Credit balance', balance, resetsAt: null }] };
}

module.exports = { kiloTokenKey, fetchKiloBalance, readKilo };
