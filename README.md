# Mission Board for Orca

A full-width mission board and multi-repo worktree lifecycle plugin for [Orca](https://orca.so) (`>=1.4.300`).

Mission Board brings your Jira issues, cross-repo Git worktrees, active coding agent sessions, editable local Markdown notes/prompts, and park/resume handoffs into a single full-width workspace tab plus a compact sidebar panel.

## Features

- **Full-Width 5-Column Mission Board**: Opens as a `.mission-board` custom editor tab (`To Do / In Progress / Waiting / Testing / Cleanup`), paired with a compact **Mission Board** right-sidebar panel for quick lookup and switching.
- **Orca-Native Jira Sync (Zero Stored Tokens)**: Reads issues via Orca's built-in Jira integration (`orca jira`). Supports custom JQL, on-demand issue fetch for active worktree keys, automatic column routing via Jira `status.categoryKey`, and graceful offline/local-only fallback when Jira is disabled or disconnected.
- **Multi-Repo Worktree Orchestration**: Groups worktrees across repositories by Jira key or custom campaign, lets you configure per-repo base branches and branch naming templates (`{KEY}`, `{key}`, `{slug}`), and creates new worktrees with optional agent auto-launch.
- **Editable Local Markdown Notes & Prompt Blocks**: Edit mission notes, optional PRD/spec links (`docUrl`), and structured reusable prompt blocks directly in the board drawer—backed by plain `.md` files in `~/.mission-board/notes/` (lazy-created on write, easy for both you and coding agents to read or edit). One-click dispatch sends any prompt block to a selected worktree's agent.
- **Park & Resume Handoffs**: Capture structured checkpoints (*summary / blocked by / mocked / next step*) into Orca workspace metadata and an optional `HANDOFF.md`, then resume later with context injected into a fresh agent session.
- **Dynamic Agent Support**: Auto-detects installed coding agents from Orca (`orca agent installed`) rather than hardcoding a fixed agent list.
- **Safe Worktree Cleanup Radar**: Flags stale/closed-issue worktrees and enforces fail-closed Git safety checks (dirty files, unpushed commits, unmerged branches) before removing worktrees.

## Installation

Install directly from GitHub via the Orca CLI:

```bash
orca plugin install XGBCCC/mission-board
```

Because Mission Board runs as a `trusted-worker` plugin with workspace and agent capabilities, Orca will display the requested permissions and a content fingerprint on first install; re-run with `--approve <fingerprint>` as prompted by Orca.

### Local Folder Install / Development

```bash
git clone https://github.com/XGBCCC/mission-board.git
cd mission-board
orca plugin dev load . --json
```

## Quick Start

- **Status Bar**: Click **Mission Board** in the bottom-left status bar to open the full-width board.
- **Shortcut**: `Cmd+Shift+B` (macOS) / `Ctrl+Shift+B` (Windows/Linux).
- **Command Palette**: `Open Mission Board` / `Refresh Mission Board`.
- **Sidebar Panel**: Open **Mission Board** in Orca's right sidebar for quick filtering, workspace switching, prompt sending, and jumping into the full-width editor.

### Connecting Jira (Optional)

Mission Board uses Orca's own Jira connection—no separate Jira API tokens or personal access tokens are configured in this plugin.

1. Connect your Jira account inside Orca (`orca jira connection --json` should report `"connected": true`).
2. Keep `jiraEnabled` set to `true` (default) and optionally customize `jiraJql` in plugin settings.
3. If you do not use Jira, set `jiraEnabled` to `false` for pure local workspace & campaign mode.

## Settings

Configure under Orca Plugin Settings for **Mission Board**:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `jiraEnabled` | `boolean` | `true` | Sync Jira issues via Orca's built-in Jira integration. Disable for local-only mode. |
| `jiraJql` | `string` | `assignee = currentUser() AND (statusCategory != Done OR updated >= -60d) ORDER BY updated DESC` | JQL query executed via `orca jira search`. Customize for team-specific fields or time windows. |
| `notesDir` | `string` | `""` | Directory for per-mission Markdown notes and prompt blocks. Empty defaults to `~/.mission-board/notes`. |
| `boardWorkspaceName` | `string` | `""` | Optional non-Git folder workspace name used to host the `.mission-board` tab. Empty auto-selects the first local folder workspace. |
| `defaultAgent` | `string` | `""` | Preferred agent ID (e.g. `claude`, `codex`, `antigravity`). Empty auto-detects Orca's default installed agent. |
| `showMainWorktrees` | `boolean` | `false` | Show idle main/default branch workspaces. When off, only feature worktrees and main workspaces with active agents are displayed. |

## Security & Permissions

Mission Board follows least-privilege design:

- **No Jira credentials stored**: All Jira access delegates to Orca's authenticated `orca jira` CLI.
- **No `terminal:send` permission**: The plugin never injects arbitrary shell keystrokes into existing terminals.
- **Fail-closed worktree cleanup**: Standard worktree cleanup refuses removal if Git inspection fails or if uncommitted changes, unpushed commits, or unmerged commits are detected; main worktrees are never removed.
- **Path-traversal guarded local notes**: Note reads, writes, and deletes are strictly confined inside the resolved `notesDir` directory.
- **Local-only delete semantics**: Deleting a mission locally removes only local worktrees (when requested) and the local `.md` note file; remote Jira issues are never modified or deleted.

Declared capabilities in `orca-plugin.json`:

| Capability | Purpose |
| --- | --- |
| `workspace:read` | List projects, worktrees, branches, agent status, and terminals. |
| `workspace:write` | Open workspaces, focus terminals, open files in Orca, and run built-in Orca commands. |
| `workspace:create` | Create new Git worktrees from configured repo conventions. |
| `agent:read` | Subscribe to `agent.status.changed` updates. |
| `agent:launch` | Start or resume coding agent sessions with context or prompt blocks. |
| `history:read` | Display recent agent session history per worktree. |
| `storage:own` | Persist board metadata (column overrides, handoffs, campaigns, repo conventions). |
| `settings:own` | Read plugin settings. |
| `notifications:show` | Show desktop notifications for board actions and errors. |

## Local Development & Verification

```bash
# Validate manifest, limits, and declared files
orca plugin validate . --json

# Inspect contributions, capabilities, and content hash
orca plugin inspect . --json

# Run plugin unit and panel tests
orca plugin test . --json

# Run static checks and panel render verification
orca plugin check . --json

# Load into a running local Orca instance for live development
orca plugin dev load . --json
```

## License

[MIT](./LICENSE)
