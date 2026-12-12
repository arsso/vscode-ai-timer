const { execFile, spawn } = require('node:child_process');
const { constants } = require('node:fs');
const { access, stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { promisify } = require('node:util');
const { version } = require('../package.json');
const { parseClaudeLimits, parseCodexLimits } = require('./limits');
const { parseAntigravityUsage } = require('./gemini');

const run = promisify(execFile);
const TIMEOUT = 20_000;

const CLIS = {
  claude: { command: 'claude', name: 'Claude Code' },
  codex: { command: 'codex', name: 'Codex' },
  // The Antigravity CLI installer puts agy in ~/.gemini/bin, which is not always on the PATH of VS Code.
  gemini: { command: 'agy', name: 'Antigravity CLI', paths: [path.join(os.homedir(), '.gemini', 'bin')] }
};

async function findExecutable(provider, configuredPath, extensionPath) {
  const cli = CLIS[provider];
  const windows = process.platform === 'win32';
  const executable = windows ? `${cli.command}.exe` : cli.command;
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  const platform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform];
  const bundled = provider === 'claude'
    ? path.join('resources', 'native-binary', executable)
    : path.join('bin', `${platform}-${arch}`, executable);
  const pathEntries = (process.env.PATH ?? '').split(path.delimiter);
  const commonPaths = windows ? [] : [
    path.join(os.homedir(), '.local', 'bin'),
    '/opt/homebrew/bin', '/usr/local/bin'
  ];
  const candidates = configuredPath
    ? [configuredPath]
    : [...pathEntries, ...commonPaths, ...(cli.paths ?? [])].filter(dir => path.isAbsolute(dir))
      .map(dir => path.join(dir, executable));
  if (!configuredPath && extensionPath) candidates.push(path.join(extensionPath, bundled));

  for (const candidate of new Set(candidates)) {
    if (!path.isAbsolute(candidate)) continue;
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Check the next location.
    }
  }
  const name = cli.name.endsWith(' CLI') ? cli.name : `${cli.name} CLI`;
  throw new Error(configuredPath
    ? `Set aiUsageTimer.${provider}Path to a valid absolute executable path.`
    : `${name} was not found. Install it or set aiUsageTimer.${provider}Path.`);
}

async function readClaude(executable, signal) {
  let response;
  try {
    // /usage is a local slash command. Disable model turns, tools, and session persistence.
    const { stdout } = await run(executable, [
      '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--tools', '',
      '--max-turns', '0', '--max-budget-usd', '0.000001',
      '--output-format', 'json', '-p', '/usage'
    ], {
      cwd: os.tmpdir(),
      env: { ...process.env, TZ: 'UTC', LC_ALL: 'en_US.UTF-8', NO_COLOR: '1' },
      signal, timeout: TIMEOUT, maxBuffer: 512 * 1024, windowsHide: true
    });
    response = JSON.parse(stdout);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error.killed) throw new Error('Claude Code timed out.');
    if (/not logged in|please.*(?:log in|login)|authentication required/i.test(error.stdout ?? '')) {
      throw new Error('Sign in to your Claude subscription by running claude auth login in a terminal.');
    }
    throw new Error('Claude Code /usage failed. Check your login and CLI version.');
  }
  if (response?.is_error || response?.local_command !== 'usage' || response?.num_turns !== 0) {
    throw new Error('Claude Code did not return a local /usage result. Check your login and CLI version.');
  }
  const windows = parseClaudeLimits(response.result);
  if (!windows.length) {
    throw new Error('Claude Code did not report subscription limits. Check /usage in a terminal.');
  }
  return windows;
}

function requestCodexLimits(executable, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);

    const child = spawn(executable, ['app-server', '--stdio', '-c', 'analytics.enabled=false'], {
      cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
    });
    const lines = readline.createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(new Error('Codex timed out.')), TIMEOUT);
    const abort = () => finish(signal.reason);
    let finished = false;

    function finish(error, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(value);
    }

    function send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }

    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', () => finish(new Error('Could not start Codex CLI.')));
    child.stdin.on('error', () => finish(new Error('The Codex App Server connection closed.')));
    child.on('close', () => finish(new Error('Codex App Server closed before returning usage limits.')));
    lines.on('line', line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.id === 1) {
        if (message.error || !message.result) {
          finish(new Error('Could not initialize Codex App Server. Check your CLI version.'));
        } else {
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        }
      } else if (message?.id === 2) {
        if (!message.error) finish(null, message.result);
        else if (/authenticat|not logged|sign in|login|api key/i.test(message.error.message ?? '')) {
          finish(new Error('Sign in to your ChatGPT subscription by running codex login in a terminal.'));
        } else {
          finish(new Error('Could not read Codex usage limits. Check your connection and Codex login.'));
        }
      }
    });

    send({
      id: 1, method: 'initialize',
      params: { clientInfo: { name: 'ai_usage_timer', version } }
    });
  });
}

async function readCodex(executable, signal) {
  const windows = parseCodexLimits(await requestCodexLimits(executable, signal));
  if (!windows.length) throw new Error('Codex did not return any subscription limits to display.');
  return windows;
}

async function readGeminiCli(executable, signal) {
  let response;
  try {
    const { stdout } = await run(executable, ['usage', '--json'], {
      cwd: os.tmpdir(),
      env: { ...process.env, NO_COLOR: '1' },
      signal, timeout: TIMEOUT, maxBuffer: 512 * 1024, windowsHide: true
    });
    response = JSON.parse(stdout);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error.killed) throw new Error('Antigravity CLI timed out.');
    if (/not (?:currently )?signed in|sign in|log ?in|authenticat/i.test(`${error.stdout ?? ''}${error.stderr ?? ''}`)) {
      throw new Error('Sign in to Antigravity by running agy login in a terminal.');
    }
    throw new Error('Antigravity CLI usage failed. Run agy usage in a terminal to check your login and CLI version.');
  }
  const windows = parseAntigravityUsage(response);
  if (!windows.length) throw new Error('Antigravity CLI did not report a Gemini quota. Run agy usage in a terminal.');
  return windows;
}

module.exports = { findExecutable, readClaude, readCodex, readGeminiCli };
