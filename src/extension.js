const vscode = require('vscode');
const { MINUTE, countdown } = require('./limits');
const { findExecutable, readClaude, readCodex } = require('./providers');

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('en-US', {
  day: 'numeric', month: 'long', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short'
});
const percent = value => `${number.format(value)}%`;

function describeWindow(window, now) {
  const { used, resetsAt } = window;
  if (resetsAt === null) return 'Reset time unavailable.';
  const date = dateTime.format(resetsAt);
  return resetsAt <= now
    ? `Last reported reset ${date} · Waiting for updated usage`
    : `Resets ${date} · ${countdown(resetsAt, now)} until reset · ${percent(Math.max(0, 100 - used))} of allowance left`;
}

function statusText(state, window, now) {
  if (!window) return state.name + (state.error ? ' · Usage unavailable' : ' · Loading');
  const prefix = `${state.name} ${window.label}`;
  if (window.resetsAt !== null && window.resetsAt <= now) return `${prefix} · Waiting for updated usage`;
  const usage = `${prefix} ${percent(window.used)}`;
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
  const expired = window.resetsAt !== null && window.resetsAt <= now;
  return `${window.label} · ${percent(window.used)} used${expired ? ' (last reported)' : ''}`;
}

function renderItem(item, state, window, now, tooltip) {
  const label = statusText(state, window, now);
  const icon = state.error ? '$(warning)' : window ? '$(watch)' : '$(sync~spin)';
  item.text = `${icon} ${label}`;
  item.accessibilityInformation = { label, role: 'button' };
  item.tooltip = tooltip;
}

function render(state, now) {
  const tooltip = new vscode.MarkdownString();
  tooltip.appendMarkdown(`**${state.name} subscription limits**\n\n`);
  for (const window of state.windows) {
    tooltip.appendText(windowLabel(window, now));
    tooltip.appendMarkdown('  \n');
    tooltip.appendText(describeWindow(window, now));
    tooltip.appendMarkdown('\n\n');
  }
  tooltip.appendText(stateMessage(state));
  tooltip.appendMarkdown('\n\n');
  tooltip.appendText('Click to view details or refresh.');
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
  const claudeColor = new vscode.ThemeColor('aiUsageTimer.claudeForeground');
  const codexColor = new vscode.ThemeColor('aiUsageTimer.codexForeground');

  function createStatusItem(id, name, priority, color) {
    const item = vscode.window.createStatusBarItem(`aiUsageTimer.${id}`, vscode.StatusBarAlignment.Right, priority);
    item.name = name;
    item.color = color;
    item.command = 'aiUsageTimer.show';
    context.subscriptions.push(item);
    return item;
  }

  const providers = [
    {
      id: 'claude', name: 'Claude', extensionId: 'anthropic.claude-code', read: readClaude,
      item: createStatusItem('claude', 'Claude subscription usage', 30, claudeColor),
      weeklyItem: createStatusItem('claudeWeekly', 'Claude weekly usage', 29, claudeColor)
    },
    {
      id: 'codex', name: 'Codex', extensionId: 'openai.chatgpt', read: readCodex,
      item: createStatusItem('codex', 'Codex subscription usage', 28, codexColor)
    }
  ].map(provider => ({ ...provider, windows: [], error: null, request: null, updatedAt: null, nextRead: 0 }));
  let lifetime = new AbortController();
  const configuration = () => vscode.workspace.getConfiguration('aiUsageTimer');

  function refresh(state) {
    if (state.request) return state.request;
    const signal = lifetime.signal;
    const config = configuration();
    state.request = (async () => {
      try {
        const extensionPath = vscode.extensions.getExtension(state.extensionId)?.extensionPath;
        const executable = await findExecutable(state.id, config.get(`${state.id}Path`), extensionPath);
        const windows = await state.read(executable, signal);
        if (signal.aborted) return;
        state.windows = windows;
        state.error = null;
        state.updatedAt = Date.now();
      } catch (error) {
        if (!signal.aborted) state.error = error.message;
      } finally {
        if (!signal.aborted) {
          const now = Date.now();
          const interval = config.get('refreshMinutes', 5);
          state.nextRead = now + Math.min(60, Math.max(2, interval)) * MINUTE;
          for (const { resetsAt } of state.windows) {
            if (resetsAt !== null && resetsAt > now) {
              state.nextRead = Math.min(state.nextRead, Math.max(now + MINUTE, resetsAt + 1000));
            }
          }
          state.request = null;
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
      if (!state.request && state.nextRead <= now) void refresh(state);
      else render(state, now);
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('aiUsageTimer.refresh', () => Promise.all(providers.map(refresh))),
    vscode.commands.registerCommand('aiUsageTimer.show', async () => {
      const now = Date.now();
      const items = [];
      for (const state of providers) {
        items.push({ label: state.name, kind: vscode.QuickPickItemKind.Separator });
        for (const window of state.windows) {
          items.push({ label: windowLabel(window, now), detail: describeWindow(window, now) });
        }
        items.push({ label: stateMessage(state) });
      }
      items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
      const refreshItem = { label: '$(refresh) Refresh now' };
      items.push(refreshItem);
      const picked = await vscode.window.showQuickPick(items, { title: 'Claude and Codex Usage Limits' });
      if (picked === refreshItem) await vscode.commands.executeCommand('aiUsageTimer.refresh');
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('aiUsageTimer')) return;
      lifetime.abort();
      lifetime = new AbortController();
      for (const state of providers) {
        if (event.affectsConfiguration(`aiUsageTimer.${state.id}Path`)) {
          state.windows = [];
          state.updatedAt = null;
          state.error = null;
        }
        state.request = null;
        state.nextRead = 0;
      }
      tick();
    })
  );

  const timer = setInterval(tick, 5000);
  context.subscriptions.push({ dispose: () => {
    clearInterval(timer);
    lifetime.abort();
  } });
  tick();
  for (const state of providers) state.item.show();
}

module.exports = { activate };
