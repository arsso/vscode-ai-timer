const vscode = require('vscode');
const { MINUTE, countdown } = require('./limits');
const { findExecutable, readClaude, readCodex, readGeminiCli } = require('./providers');
const { connectCopilot, readCopilot } = require('./copilot');
const { readGemini } = require('./gemini');
const { kiloTokenKey, fetchKiloBalance, readKilo } = require('./kilo');

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dateTime = new Intl.DateTimeFormat('en-US', {
  day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
});
const percent = value => `${number.format(value)}%`;

function remainingText(used) {
  return `${percent(Math.min(100, Math.max(0, 100 - used)))} left`;
}

function describeWindow(window, now) {
  if (window.balance !== undefined) return 'Personal account';
  const { used, resetsAt } = window;
  const usage = `${percent(used)} used`;
  if (resetsAt === null) return `${usage} · Reset time unavailable.`;
  const date = dateTime.format(resetsAt);
  return resetsAt <= now
    ? `Last reported reset ${date} · Waiting for updated usage`
    : `${usage} · Resets ${date} · ${countdown(resetsAt, now)} until reset`;
}

function statusText(window, now) {
  if (window.balance !== undefined) return usd.format(window.balance);
  const prefix = window.label;
  if (window.resetsAt !== null && window.resetsAt <= now) return `${prefix} · Pending`;
  const usage = `${prefix} ${remainingText(window.used)}`;
  if (window.resetsAt === null) return usage;
  return `${usage} · ${countdown(window.resetsAt, now)}`;
}

function stateMessage(state) {
  if (state.error) return state.windows.length ? `Showing last known usage. ${state.error}` : state.error;
  if (state.request) return 'Refreshing usage…';
  if (state.updatedAt) return `Last updated ${dateTime.format(state.updatedAt)}`;
  return 'Waiting for usage data.';
}

function windowLabel(window, now) {
  if (window.balance !== undefined) return `${window.label} · ${usd.format(window.balance)}`;
  const expired = window.resetsAt !== null && window.resetsAt <= now;
  return `${window.label} · ${remainingText(window.used)}${expired ? ' (last reported)' : ''}`;
}

function renderItem(item, state, window, now, tooltip) {
  const label = window ? statusText(window, now) : state.error ? 'Usage unavailable' : 'Loading';
  const text = window ? label : state.error ? '—' : '…';
  item.text = `$(${state.icon}) ${text}`;
  item.accessibilityInformation = { label: `${state.name} ${label}`, role: 'button' };
  item.tooltip = tooltip;
}

function render(state, now) {
  const minutesLeft = state.windows.map(({ resetsAt }) =>
    resetsAt === null ? null : Math.max(0, Math.ceil((resetsAt - now) / MINUTE)));
  const renderKey = JSON.stringify([state.windows, state.error, !!state.request, state.updatedAt, minutesLeft]);
  if (renderKey === state.renderKey) return;
  state.renderKey = renderKey;

  const tooltip = new vscode.MarkdownString();
  tooltip.appendMarkdown(`**${state.name} usage**\n\n`);
  for (const window of state.windows) {
    tooltip.appendText(windowLabel(window, now));
    tooltip.appendMarkdown('  \n');
    tooltip.appendText(describeWindow(window, now));
    tooltip.appendMarkdown('\n\n');
  }
  tooltip.appendText(stateMessage(state));
  tooltip.appendMarkdown('\n\n');
  tooltip.appendText('Click for details and provider settings.');
  const [primary] = state.windows;
  renderItem(state.item, state, primary, now, tooltip);
  if (state.weeklyItem) {
    const weekly = state.windows.find(window => window.label === 'Weekly');
    if (weekly && weekly !== primary) {
      renderItem(state.weeklyItem, state, weekly, now, tooltip);
      state.weeklyItem.show();
    } else {
      state.weeklyItem.hide();
    }
  }
}

function activate(context) {
  function createStatusItem(id, name, priority, providerId) {
    const item = vscode.window.createStatusBarItem(`aiUsageTimer.${id}`, vscode.StatusBarAlignment.Right, priority);
    item.name = name;
    item.color = new vscode.ThemeColor(`aiUsageTimer.${providerId}Foreground`);
    item.command = 'aiUsageTimer.show';
    context.subscriptions.push(item);
    return item;
  }

  const configuration = () => vscode.workspace.getConfiguration('aiUsageTimer');
  const storagePath = context.globalStorageUri.fsPath;

  function cliReader(id, extensionId, read) {
    return async (config, signal) => {
      const extensionPath = vscode.extensions.getExtension(extensionId)?.extensionPath;
      const executable = await findExecutable(id, config.get(`${id}Path`), extensionPath);
      return { windows: await read(executable, signal) };
    };
  }

  const providers = [
    { id: 'claude', name: 'Claude', icon: 'ai-usage-claude', read: cliReader('claude', 'anthropic.claude-code', readClaude), weekly: true },
    { id: 'codex', name: 'Codex', icon: 'ai-usage-codex', read: cliReader('codex', 'openai.chatgpt', readCodex) },
    {
      id: 'gemini', name: 'Gemini', icon: 'ai-usage-gemini', weekly: true,
      read: async (config, signal) => {
        const configuredPath = config.get('geminiPath');
        let executable;
        try {
          executable = await findExecutable('gemini', configuredPath);
        } catch (error) {
          // Without Antigravity CLI, use the last report from the optional status-line bridge.
          if (configuredPath) throw error;
          try { return await readGemini(storagePath, signal); } catch { throw error; }
        }
        return { windows: await readGeminiCli(executable, signal) };
      },
      setup: { label: 'Set Up Gemini', command: 'aiUsageTimer.setupGemini' }
    },
    {
      id: 'copilot', name: 'GitHub Copilot', icon: 'copilot',
      read: (_, signal) => readCopilot(vscode, signal),
      setup: { label: 'Connect Copilot', command: 'aiUsageTimer.connectCopilot' }
    },
    {
      id: 'kilo', name: 'Kilo Code', icon: 'ai-usage-kilo',
      read: (_, signal) => readKilo(context.secrets, signal),
      setup: { label: 'Connect Kilo Code', command: 'aiUsageTimer.connectKilo' }
    }
  ].map((provider, index) => {
    const { id, name, weekly } = provider;
    const priority = 30 - 2 * index;
    return {
      ...provider,
      item: createStatusItem(id, `${name} usage`, priority, id),
      weeklyItem: weekly ? createStatusItem(`${id}Weekly`, `${name} weekly usage`, priority - 1, id) : null,
      enabled: configuration().get(`providers.${id}`),
      windows: [], error: null, request: null, controller: null, updatedAt: null, nextRead: 0, renderKey: null
    };
  });
  let timer;

  function reset(state) {
    state.controller?.abort();
    state.controller = null;
    state.request = null;
    state.windows = [];
    state.error = null;
    state.updatedAt = null;
    state.nextRead = 0;
    state.renderKey = null;
  }

  function refresh(state) {
    if (!state.enabled) return;
    if (state.request) return state.request;
    state.controller = new AbortController();
    const signal = state.controller.signal;
    const config = configuration();
    state.request = (async () => {
      try {
        const { windows, observedAt = Date.now() } = await state.read(config, signal);
        if (signal.aborted) return;
        state.windows = windows;
        state.error = null;
        state.updatedAt = observedAt;
      } catch (error) {
        if (!signal.aborted) state.error = error.message;
      } finally {
        if (!signal.aborted) {
          const now = Date.now();
          const interval = configuration().get('refreshMinutes', 5);
          state.nextRead = now + Math.min(60, Math.max(2, interval)) * MINUTE;
          for (const { resetsAt } of state.windows) {
            if (resetsAt !== null && resetsAt > now) {
              state.nextRead = Math.min(state.nextRead, Math.max(now + MINUTE, resetsAt + 1000));
            }
          }
          state.request = null;
          state.controller = null;
          render(state, now);
        }
      }
    })();
    render(state, Date.now());
    return state.request;
  }

  function tick() {
    const now = Date.now();
    for (const state of providers) {
      if (!state.enabled) continue;
      if (!state.request && state.nextRead <= now) void refresh(state);
      else render(state, now);
    }
  }

  function updateTimer() {
    clearInterval(timer);
    timer = undefined;
    if (!vscode.window.state.focused || !providers.some(state => state.enabled)) return;
    tick();
    timer = setInterval(tick, 15_000);
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('aiUsageTimer.manageProviders', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', 'aiUsageTimer.providers')),
    vscode.commands.registerCommand('aiUsageTimer.connectCopilot', async () => {
      const session = await connectCopilot(vscode);
      if (!session) return;
      const state = providers.find(provider => provider.id === 'copilot');
      reset(state);
      await refresh(state);
    }),
    vscode.commands.registerCommand('aiUsageTimer.setupGemini', async () => {
      const destination = vscode.Uri.joinPath(context.globalStorageUri, 'gemini-statusline.cjs');
      await vscode.workspace.fs.createDirectory(context.globalStorageUri);
      await vscode.workspace.fs.copy(vscode.Uri.joinPath(context.extensionUri, 'src', 'gemini.js'), destination, { overwrite: true });
      const script = destination.fsPath;
      const quoted = process.platform === 'win32' ? `"${script}"` : `'${script.replace(/'/g, "'\\''")}'`;
      const snippet = { statusLine: { type: 'command', command: `node ${quoted}`, stack_with_default: true } };
      const picked = await vscode.window.showInformationMessage(
        'Copy the statusLine setting into Antigravity CLI settings, then restart Antigravity CLI and run /usage.',
        'Copy Setting', 'Open Setup Guide'
      );
      if (picked === 'Copy Setting') {
        await vscode.env.clipboard.writeText(JSON.stringify(snippet, null, 2));
      } else if (picked === 'Open Setup Guide') {
        await vscode.env.openExternal(vscode.Uri.parse('https://antigravity.google/docs/cli/statusline/'));
      }
    }),
    vscode.commands.registerCommand('aiUsageTimer.connectKilo', async () => {
      const token = await vscode.window.showInputBox({
        title: 'Connect Kilo Code',
        prompt: 'Enter the API token from your personal profile at app.kilo.ai',
        password: true,
        ignoreFocusOut: true,
        validateInput: input => input.trim() ? undefined : 'Enter your Kilo Code API token.'
      });
      if (!token?.trim()) return;
      const key = token.trim();
      try {
        await fetchKiloBalance(key);
      } catch (error) {
        await vscode.window.showWarningMessage(error.message);
        return;
      }
      await context.secrets.store(kiloTokenKey, key);
    }),
    vscode.commands.registerCommand('aiUsageTimer.disconnectKilo', () => context.secrets.delete(kiloTokenKey)),
    vscode.commands.registerCommand('aiUsageTimer.refresh', () => Promise.all(providers.map(refresh))),
    vscode.commands.registerCommand('aiUsageTimer.show', async () => {
      const now = Date.now();
      const items = [];
      for (const state of providers) {
        if (!state.enabled) continue;
        items.push({ label: state.name, kind: vscode.QuickPickItemKind.Separator });
        for (const window of state.windows) {
          items.push({ label: windowLabel(window, now), detail: describeWindow(window, now) });
        }
        items.push({ label: stateMessage(state) });
        if (state.error && state.setup) items.push(state.setup);
      }
      items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
      items.push({ label: '$(refresh) Refresh Now', command: 'aiUsageTimer.refresh' });
      items.push({ label: '$(settings-gear) Manage Providers', command: 'aiUsageTimer.manageProviders' });
      const picked = await vscode.window.showQuickPick(items, { title: 'AI Usage' });
      if (picked?.command) await vscode.commands.executeCommand(picked.command);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('aiUsageTimer')) return;
      const config = configuration();
      for (const state of providers) {
        const enabled = config.get(`providers.${state.id}`);
        if (event.affectsConfiguration(`aiUsageTimer.${state.id}Path`)) {
          reset(state);
        }
        if (event.affectsConfiguration('aiUsageTimer.refreshMinutes')) state.nextRead = 0;
        if (enabled !== state.enabled) {
          reset(state);
          state.enabled = enabled;
          if (enabled) state.item.show();
          else {
            state.item.hide();
            state.weeklyItem?.hide();
          }
        }
      }
      updateTimer();
    }),
    vscode.window.onDidChangeWindowState(() => updateTimer()),
    vscode.authentication.onDidChangeSessions(event => {
      if (event.provider.id !== 'github') return;
      const state = providers.find(provider => provider.id === 'copilot');
      reset(state);
      if (vscode.window.state.focused) void refresh(state);
    }),
    context.secrets.onDidChange(event => {
      if (event.key !== kiloTokenKey) return;
      const state = providers.find(provider => provider.id === 'kilo');
      reset(state);
      if (vscode.window.state.focused) void refresh(state);
    })
  );

  context.subscriptions.push({ dispose: () => {
    clearInterval(timer);
    for (const state of providers) state.controller?.abort();
  } });
  for (const state of providers) {
    if (!state.enabled) continue;
    render(state, Date.now());
    state.item.show();
  }
  updateTimer();
}

module.exports = { activate };
