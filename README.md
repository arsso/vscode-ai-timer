# AI Usage Timer

See your remaining AI quota and reset countdowns in the VS Code status bar. The percentage shows how much of the allowance is left, such as `5h 87% left` or `Weekly 66% left`.

![VS Code demo with example data. Click a status bar indicator to see Claude and Codex usage, remaining quota, and reset times.](assets/vscode-usage-demo.gif)

Claude and Codex appear by default. Run **AI Usage: Manage Providers** to open the Settings tab and choose which providers to show. You can also reach this command by clicking any indicator. Hover or click to see both the used and remaining percentages and the reported reset times. In the focused VS Code window, enabled providers refresh every five minutes by default. Countdown updates use the last reported reset times.

## Installation

1. In VS Code 1.90 or later, search Extensions for `arsso.ai-usage-timer` and select **Install**. You can also run `code --install-extension arsso.ai-usage-timer`. [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=arsso.ai-usage-timer)
2. Sign in to your subscription accounts in Claude Code and Codex CLI. If needed, run `claude auth login` and `codex login` in a terminal.

VS Code Settings Sync can install the Marketplace version on your other computers when extension sync is enabled. If you previously installed the `local.ai-usage-timer` VSIX, uninstall that copy after installing the Marketplace version to avoid duplicate indicators.

The extension finds the CLIs in standard system locations or in the official VS Code extensions. For custom installs, set `aiUsageTimer.claudePath`, `aiUsageTimer.codexPath`, and `aiUsageTimer.geminiPath` to absolute executable paths in your user settings.

Set `aiUsageTimer.refreshMinutes` in your user settings to change the refresh interval. Verified on macOS with Claude Code 2.1.332 and Codex CLI 0.166.0.

To customize the status bar colors, set `aiUsageTimer.claudeForeground`, `aiUsageTimer.codexForeground`, `aiUsageTimer.geminiForeground`, `aiUsageTimer.copilotForeground`, or `aiUsageTimer.kiloForeground` inside `workbench.colorCustomizations`.

## Optional providers

- **Gemini.** Enable Gemini in **Manage Providers**. The extension runs `agy usage --json` from Antigravity CLI and shows the Gemini 5-hour and weekly limits. Sign in once with `agy login`. The extension finds `agy` on your PATH or in `~/.gemini/bin`. For a custom install, set `aiUsageTimer.geminiPath`. If Antigravity CLI isn't installed, you can use the older status-line bridge: run **AI Usage: Set Up Gemini** and add the copied `statusLine` block to `~/.gemini/antigravity-cli/settings.json`. [Antigravity status line](https://antigravity.google/docs/cli/statusline/)
- **GitHub Copilot.** Enable GitHub Copilot in **Manage Providers** and run **AI Usage: Connect Copilot**. Approve access to your GitHub account in VS Code. The extension reads Copilot entitlements for that account through the endpoint used by VS Code. [GitHub Copilot usage in VS Code](https://docs.github.com/en/copilot/how-tos/manage-and-track-spending/monitor-ai-usage)
- **Kilo Code.** Enable Kilo Code in **Manage Providers** and run **AI Usage: Connect Kilo Code**. Paste the API token from your personal Kilo profile into the masked VS Code prompt. The indicator reads the remaining credit balance in USD. Run **AI Usage: Disconnect Kilo Code** to remove the token from VS Code Secret Storage. [Kilo Code authentication](https://kilo.ai/docs/getting-started/setup-authentication)

## Data sources

The extension reads Claude Code usage with the local `/usage` command and disables model turns and tools. Changes to the command output across CLI versions can affect the usage or reset times the extension can read. Codex usage comes from the `account/rateLimits/read` App Server method. Gemini usage comes from `agy usage --json`. All three use your existing CLI sessions. [Claude Code commands](https://code.claude.com/docs/en/commands) · [Codex App Server](https://developers.openai.com/codex/app-server)

If a refresh fails, the tooltip identifies the last known usage. After a reported reset time passes, the indicator waits for an updated value. The optional Gemini status-line bridge saves the most recent quota percentages, reset times, and capture time in local VS Code extension storage. Kilo Code tokens are stored in VS Code Secret Storage. The extension does not store prompts or transcripts.

## Development

Run `npm test` for the automated tests. Press F5 to open the **AI Usage Timer** extension development window. Run `npm run package` to build the VSIX.
