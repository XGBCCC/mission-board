**English** | [简体中文](./README.zh-CN.md)

# Mission Board for Orca

A full-width mission board and multi-repo worktree lifecycle plugin for [Orca](https://orca.so) (`>=1.4.300`).

Mission Board brings your Jira issues, custom local missions, cross-repo Git worktrees, active coding agent sessions, editable local Markdown notes & prompt blocks, and park/resume handoffs into a single full-width workspace tab plus a compact sidebar panel—now with native English & Simplified Chinese (`en` / `zh`) support.

![Mission Board Overview](./docs/screenshots/board-overview-en.png)

## Features

- **Full-Width 5-Column Mission Board**: Opens as a `.mission-board` custom editor tab (`To Do / In Progress / Waiting / Parked / Review / QA / Cleanup`), paired with a compact **Mission Board** right-sidebar panel for quick lookup, workspace switching, and prompt dispatch. Dragging a card to another column pins its column override so Jira sync will not snap it back.
- **Native Bilingual UI (`en` + `zh`)**: Automatically follows your system locale (`language: auto`) or lets you force `English` or `简体中文` across the full-width board, sidebar panel, status bar, cleanup guards, and generated agent context/resume prompts.
- **Zero-Friction Full-Width Board Host Setup**: Opening the full-width board works out of the box—Mission Board automatically creates and registers a dedicated `~/.mission-board` folder workspace via `orca repo add --kind folder` to host `.mission-board`, without touching your Git repositories or unrelated local folder workspaces.
- **In-Board Onboarding & Help (`?`)**: Includes a dismissible 3-step Quick-Start banner for first-time setup, a helpful clickable `Jira not connected` indicator, and a lightweight `?` Shortcuts & Guide modal (`Mod+Shift+B`, `Cmd/Ctrl+S`, `/`, `r`, `1–4`, `Esc`).
- **Orca-Native Jira Sync (Zero Stored Tokens)**: Reads issues via Orca's built-in Jira integration (`orca jira`). Supports custom JQL, on-demand issue fetch for active worktree keys, automatic column routing via Jira `status.categoryKey`, and graceful offline/local-only fallback when Jira is disabled or disconnected.
- **Multi-Repo Worktree Orchestration & Repo Conventions Auto-Fill**: Groups worktrees across repositories by Jira key or Custom Mission key. Open **Repo Conventions** and click **Fill from Orca Repos** to populate base branches and branch naming templates (`{KEY}`, `{key}`, `{slug}`), then create standardized worktrees with optional agent auto-launch.
- **Editable Local Markdown Notes & Prompt Blocks**: Edit mission notes, optional PRD/design doc links (`docUrl`), and structured reusable prompt blocks directly in the board drawer—backed by plain `.md` files in `~/.mission-board/notes/` (lazy-created on write, easy for both you and coding agents to read or edit). One-click dispatch sends any prompt block to a selected worktree's agent.
- **Park & Resume Handoffs**: Capture structured checkpoints (*current progress / blocked by / temporary mocks / next step*) into Orca workspace metadata and an optional `HANDOFF.md`, then resume later with context injected into a fresh agent session.
- **Dynamic Agent Support**: Auto-detects installed coding agents from Orca (`orca agent installed`) rather than hardcoding a fixed agent list.
- **Fail-Closed Worktree Cleanup Radar**: Flags merged, shipped, or closed-issue worktrees, lets you click Git status badges to inspect unmerged commits or open diffs, and enforces fail-closed Git safety checks (dirty files, unpushed commits, unmerged branches) before removing worktrees.

![Mission Detail Drawer — Notes & Prompt Blocks](./docs/screenshots/board-drawer-notes-en.png)

## Installation

Install directly from GitHub via the Orca CLI:

```bash
orca plugin install jibeoy/mission-board
```

Because Mission Board runs as a `trusted-worker` plugin with workspace and agent capabilities, Orca will display the requested permissions and a content fingerprint on first install; re-run with `--approve <fingerprint>` as prompted by Orca.

### Local Folder Install / Development

```bash
git clone https://github.com/jibeoy/mission-board.git
cd mission-board
orca plugin dev load . --json
```

## Quick Start

1. **Open the Full-Width Board**:
   - Click **Mission Board** in the bottom-left status bar, press `Cmd+Shift+B` (macOS) / `Ctrl+Shift+B` (Windows/Linux), or run **Open Mission Board** from the Command Palette.
   - Mission Board automatically creates and registers a dedicated `~/.mission-board` folder workspace to host the `.mission-board` tab (without touching your existing folder or Git workspaces).
2. **Choose Jira Sync or Local-Only Mode**:
   - **With Jira**: Connect your Jira account inside Orca (`orca jira connection --json` reports `"connected": true`). No separate API token is stored in this plugin.
   - **Local-only (No Jira)**: Turn off **Enable Jira Sync** (`jiraEnabled: false`) in plugin settings and click **+ New Mission** to track custom multi-repo missions locally.
3. **Auto-Fill Repo Conventions**:
   - Click **Repo Conventions** in the topbar and press **Fill from Orca Repos** to populate your Git repositories with default base branches and `{KEY}` branch templates.
4. **Use Keyboard Shortcuts & Sidebar**:
   - Click `?` in the board topbar anytime for shortcuts (`Mod+Shift+B`, `Cmd/Ctrl+S` save notes, `/` search, `r` refresh, `1–4` quick filters, `Esc` close).
   - Open **Mission Board** in Orca's right sidebar for current-workspace context, quick switching, prompt dispatch, or jumping directly to the full-width board.

## Settings

Configure under Orca Plugin Settings for **Mission Board**:

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `language` | `string` (`auto` \| `en` \| `zh`) | `"auto"` | Display language (`Auto (System)`, `English`, or `简体中文`). Auto follows the system locale and defaults to English for non-Chinese locales. |
| `jiraEnabled` | `boolean` | `true` | Sync Jira issues via Orca's built-in Jira integration (no credentials stored in this plugin). Disable for local-only mode. |
| `jiraJql` | `string` | `assignee = currentUser() AND (statusCategory != Done OR updated >= -60d) ORDER BY updated DESC` | JQL query executed via `orca jira search`. Customize for team-specific fields, project filters, or time windows. |
| `notesDir` | `string` | `""` | Directory for per-mission Markdown notes and reusable prompt blocks. Empty defaults to `~/.mission-board/notes`. |
| `boardWorkspaceName` | `string` | `""` | Optional non-Git folder workspace name used to host the `.mission-board` tab. Empty uses the dedicated `~/.mission-board` folder workspace (auto-created and registered). |
| `defaultAgent` | `string` | `""` | Preferred agent ID (e.g. `claude`, `codex`, `antigravity`). Empty auto-detects Orca's default installed agent. |
| `showMainWorktrees` | `boolean` | `false` | Show idle main/default branch workspaces. When off, only feature worktrees and main workspaces with active agents are displayed. |

## Workflow Recipes

### 1. Local-Only Mode (No Jira Required)

Mission Board works great as a standalone multi-repo worktree and agent coordinator without Jira:

1. Set `jiraEnabled` to `false` in Mission Board plugin settings (the topbar shows a clean **Local-only mode** indicator).
2. Click **+ New Mission** and create a Custom Mission with a short **Mission Key** (for example `PERF-OPT` or `AUTH-MIGRATION`) and title.
3. Open **Repo Conventions**, click **Fill from Orca Repos**, and customize branch templates such as `feat/{KEY}` or `chore/{slug}`.
4. Click your mission card to add linked worktrees across multiple repos, write notes/prompt blocks, and use **Park / Handoff** when switching context so you can resume cleanly later with `HANDOFF.md` and fresh agent context.

### 2. Custom `jiraJql` Examples

Customize `jiraJql` in plugin settings to match your team's Jira workflow:

```jql
# Only active sprint issues across specific projects
project in (WEB, MOBILE) AND sprint in openSprints() AND assignee = currentUser() ORDER BY updated DESC

# Include issues where you are assignee OR listed in a custom reviewer/dev field
(assignee = currentUser() OR "Frontend Owner" = currentUser()) AND (statusCategory != Done OR updated >= -30d) ORDER BY updated DESC

# Focus strictly on open issues assigned to you
assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC
```

### 3. Local `.md` Note Format (Human & Agent Editable)

Each mission note is saved lazily to `<notesDir>/<KEY>.md` (default `~/.mission-board/notes/<KEY>.md`) using plain Markdown with YAML frontmatter and an optional `## Prompts` section containing fenced code blocks. Both you and coding agents can read or edit these files externally—changes are picked up on the next refresh:

````markdown
---
key: DEMO-101
docUrl: https://docs.example.com/prd/demo-101
updatedAt: 2026-12-24T12:00:00.000Z
---
Checkout UI states are implemented in `web-app` and `mobile-app`.
Waiting on backend `/api/checkout` error enum contract before removing mocks.

## Prompts

### API Integration Verification
```text
1. Verify backend /api/checkout error enum values against docs.
2. Replace temporary mock fixtures in web-app and mobile-app.
3. Run regression tests and report any contract mismatches.
```

### Pre-PR Self Review
```text
Review the current branch diff against main for edge cases, missing error states, and unused mocks.
```
````

- `### <Title>` before a fenced code block sets the prompt block's title (optional).
- If a prompt contains triple backticks internally, Mission Board automatically chooses a longer fence (such as four backticks) when serializing.

## Troubleshooting & FAQ

### Why does the topbar show `Jira not connected`?

Mission Board never stores Jira tokens; it delegates to Orca's native Jira integration.
- **To enable Jira sync**: Connect Jira in Orca Settings, then verify `orca jira connection --json` reports `"connected": true` and click **Refresh**.
- **To work without Jira**: Open Mission Board plugin settings and disable **Enable Jira Sync** (`jiraEnabled: false`).

### Why is worktree cleanup blocked?

Worktree cleanup uses a **fail-closed** Git safety guard to protect your work. Removal is automatically blocked if:
- The worktree has **uncommitted changes** or **unpushed commits**;
- The branch is **not yet merged into `main` / `master`** (branches merged only into `develop` are also blocked until merged to main);
- The target is a **main branch worktree** (main worktrees are never removed);
- Git inspection fails or times out.

Click any Git badge (`Unmerged`, `Merged to develop`, `Uncommitted`, `Unpushed`) in the drawer or sidebar to inspect the exact commits and open diffs directly in Orca.

### How does the full-width board host workspace work, and when should I set `boardWorkspaceName`?

Full-width `.mission-board` custom editor tabs are hosted inside a non-Git Orca folder workspace:
- **Dedicated default**: If `boardWorkspaceName` is empty, Mission Board always uses its dedicated `~/.mission-board` folder workspace (creating and registering it via `orca repo add --path ~/.mission-board --kind folder --json` on first open), so it never hijacks or writes files into your other local folder workspaces.
- **Custom host folder**: Set `boardWorkspaceName` to the exact name of an existing Orca folder workspace if you prefer to keep the `Mission Board.mission-board` tab inside a specific workspace.
- **CLI unavailable fallback**: If `orca` CLI is not on `PATH` when auto-registering `~/.mission-board`, add `~/.mission-board` manually as a local folder workspace in Orca, set `boardWorkspaceName`, or use the Mission Board right-sidebar panel directly.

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
| `storage:own` | Persist board metadata (column overrides, handoffs, custom missions, repo conventions). |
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

## Changelog

See [CHANGELOG.md](./CHANGELOG.md) for release history.

## License

[MIT](./LICENSE)
