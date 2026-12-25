export type UiLocale = 'en' | 'zh'

export type LanguageSetting = 'auto' | 'en' | 'zh'

export type I18nColumnId = 'todo' | 'doing' | 'waiting' | 'testing' | 'cleanup'

export interface ColumnMeta {
  id: I18nColumnId
  label: string
  hint: string
  accent: string
}

const COLUMN_ACCENTS: Record<I18nColumnId, string> = {
  todo: '#788296',
  doing: '#3b82f6',
  waiting: '#d97706',
  testing: '#0891b2',
  cleanup: '#dc2626'
}

const COLUMN_ORDER: readonly I18nColumnId[] = ['todo', 'doing', 'waiting', 'testing', 'cleanup']

function isChineseLocale(raw: string): boolean {
  const normalized = raw.trim().toLowerCase().replace(/_/g, '-')
  return normalized === 'zh' || normalized.startsWith('zh-')
}

export function normalizeLanguageSetting(setting?: unknown): LanguageSetting {
  if (typeof setting !== 'string') return 'auto'
  const normalized = setting.trim().toLowerCase().replace(/_/g, '-')
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en'
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh'
  return 'auto'
}

export function resolveLocale(setting?: unknown, hintLocale?: string): UiLocale {
  const normalized = normalizeLanguageSetting(setting)
  if (normalized === 'en') return 'en'
  if (normalized === 'zh') return 'zh'

  if (typeof hintLocale === 'string' && hintLocale.trim()) {
    return isChineseLocale(hintLocale) ? 'zh' : 'en'
  }

  let detected = ''
  try {
    detected = Intl.DateTimeFormat().resolvedOptions().locale || ''
  } catch {
    detected = ''
  }

  if (!detected) {
    const maybeEnv = (
      globalThis as { process?: { env?: Record<string, string | undefined> } }
    ).process?.env
    if (maybeEnv) {
      detected = maybeEnv.LC_ALL || maybeEnv.LC_MESSAGES || maybeEnv.LANG || ''
    }
  }

  if (!detected && typeof navigator !== 'undefined' && navigator?.language) {
    detected = navigator.language
  }

  return detected && isChineseLocale(detected) ? 'zh' : 'en'
}

export function pickText(locale: UiLocale, zh: string, en: string): string {
  return locale === 'zh' ? zh : en
}

export function formatRelativeTime(ts: number, locale: UiLocale, nowMs = Date.now()): string {
  if (!ts) return '—'
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) {
    return locale === 'zh' ? '刚刚' : 'just now'
  }
  const min = Math.floor(diffSec / 60)
  if (min < 60) {
    return locale === 'zh' ? `${min} 分钟前` : `${min}m ago`
  }
  const hr = Math.floor(min / 60)
  if (hr < 24) {
    return locale === 'zh' ? `${hr} 小时前` : `${hr}h ago`
  }
  const day = Math.floor(hr / 24)
  if (day < 30) {
    return locale === 'zh' ? `${day} 天前` : `${day}d ago`
  }
  return new Date(ts).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US')
}

const EN_MESSAGES = {
  // App & Columns
  'app.title': 'Mission Board',
  'col.todo.label': 'To Do',
  'col.todo.hint': 'Jira backlog & missions without worktrees',
  'col.doing.label': 'In Progress',
  'col.doing.hint': 'Active worktrees & multi-repo missions',
  'col.waiting.label': 'Waiting / Parked',
  'col.waiting.hint': 'Manually parked missions awaiting dependencies',
  'col.testing.label': 'Review / QA',
  'col.testing.hint': 'Integration, QA verification & code review',
  'col.cleanup.label': 'Cleanup',
  'col.cleanup.hint': 'Merged to main, marked shipped, or cancelled',

  // Topbar & Filters
  'topbar.searchPlaceholder': 'Search key, title, repo, branch, session…',
  'topbar.stats': '{missions} missions · {worktrees} worktrees · {agents} live',
  'filter.all': 'All',
  'filter.withWt': 'With Worktrees',
  'filter.liveAgent': 'Live Agents',
  'filter.waiting': 'Waiting',
  'topbar.newMission': '+ New Mission',
  'topbar.conventions': 'Repo Conventions',
  'topbar.help': 'Help & Shortcuts',
  'topbar.refresh': 'Refresh',
  'topbar.refreshing': 'Refreshing…',
  'topbar.refreshTooltip': 'Updated {time} · Shortcut r',
  'topbar.refreshShortcutTooltip': 'Shortcut r',
  'topbar.pendingUpdate': 'Board updated · Click to refresh',
  'topbar.pendingUpdateWithSummary': 'Pending update ({summary}) · Click to refresh (r)',
  'topbar.refreshUpdated': 'Updated ({summary})',
  'topbar.refreshUpToDate': 'Already up to date',
  'refresh.updateSingle': '1 update: {keys}',
  'refresh.updateMulti': '{count} updates: {keys}',
  'refresh.changeSingle': '1 change: {keys}',
  'refresh.changeMulti': '{count} changes: {keys}',
  'refresh.moreSuffix': ' (+{count})',
  'refresh.deltaWorktrees': 'Worktrees {delta}',
  'refresh.deltaJira': 'Jira {delta}',
  'refresh.jiraConnected': 'Jira connected',
  'refresh.jiraDisconnected': 'Jira disconnected',
  'refresh.boardSettings': 'Board status updated',
  'topbar.jiraDisconnected': 'Jira not connected',
  'topbar.jiraDisconnectedHint':
    'Connect Jira in Orca Settings to sync issues automatically, or turn off "Enable Jira Sync" in Mission Board settings for local-only mode.',
  'topbar.localOnlyMode': 'Local-only mode',

  // Badges & Status Labels
  'badge.liveWorking': 'Working',
  'badge.waitingReply': 'Needs Reply',
  'badge.unreadDone': 'Unread',
  'badge.openIdle': 'Open · Idle',
  'badge.history': 'History',
  'badge.mergedMain': 'Merged to main',
  'badge.mergedDevelop': 'Merged to develop',
  'badge.unmergedMain': 'Unmerged',
  'badge.noOwnCommits': 'No new commits',
  'badge.dirtyCount': '{count} uncommitted',
  'badge.unpushedCount': '{count} unpushed',
  'badge.shipped': 'Shipped',
  'badge.customMission': 'Custom',
  'badge.jiraClosedPending': 'Jira {status} · Unmerged',
  'badge.blockedBy': 'Blocked: {reason}',
  'badge.note': 'Note',
  'badge.promptsCount': '{count} prompts',
  'badge.subWorkers': '+{count} workers',
  'badge.currentWorktree': 'Current',

  // Board & Closed Search
  'board.emptyColumn': 'No missions here',
  'board.loading': 'Loading Mission Board…',
  'board.closedMatchesHeader':
    'Matched {count} closed / shipped issues (hidden from active columns):',
  'board.reopenTodo': 'Move to To Do',
  'board.reopenDoing': 'Move to In Progress',

  // Drawer Tabs & Actions
  'drawer.tab.sessions': 'Sessions ({count})',
  'drawer.tab.worktrees': 'Worktrees ({count})',
  'drawer.tab.notes': 'Notes & Prompts ({count})',
  'drawer.tab.handoff': 'Park / Handoff',
  'drawer.close': 'Close',
  'drawer.moveColumn': 'Column',
  'drawer.markShipped': 'Mark Shipped',
  'drawer.unmarkShipped': 'Shipped ✓',
  'drawer.deleteLocal': 'Delete Local',
  'drawer.openJira': 'Jira',
  'drawer.openPrd': 'PRD',
  'drawer.openNoteFile': 'Open .md',
  'drawer.newSession': 'New Session',
  'drawer.startNewSession': 'Start New Session',
  'drawer.startingSession': 'Starting…',
  'drawer.showSubWorkers': 'Show sub-workers ({count})',
  'drawer.hideSubWorkers': 'Hide sub-workers',
  'drawer.addWorktree': 'Add Worktree',
  'drawer.creatingWorktree': 'Creating…',
  'drawer.parkMission': 'Park Mission',
  'drawer.resumeMission': 'Resume Mission',
  'drawer.saveNote': 'Save Note',
  'drawer.savingNote': 'Saving…',
  'drawer.unsavedBadge': 'Unsaved',
  'drawer.addPromptBlock': '+ Add Prompt Block',
  'drawer.removePromptBlock': 'Remove',
  'drawer.sendPrompt': 'Send to Agent',
  'drawer.copyPrompt': 'Copy',
  'drawer.copiedPrompt': 'Prompt copied to clipboard',
  'drawer.linkWorktree': 'Link to Mission',
  'drawer.linkPlaceholder': 'Jira Key or Mission Key…',
  'drawer.cleanWorktree': 'Clean Worktree',
  'drawer.confirmCleanWorktree': 'Confirm Cleanup?',
  'drawer.openDiff': 'Open Diff',
  'drawer.openAllDiffs': 'Open All Diffs',
  'drawer.switchWorktree': 'Switch Here',
  'drawer.focusTerminal': 'Focus Terminal',
  'drawer.resumeSession': 'Resume Session',
  'drawer.plainTerminal': 'Shell: {title}',
  'drawer.codePlaceholder': '[code]',

  // Drawer Forms & Notes
  'form.worktree.repo': 'Repository',
  'form.worktree.baseBranch': 'Base Branch',
  'form.worktree.branch': 'New Branch Name',
  'form.worktree.name': 'Worktree Display Name',
  'form.worktree.launchAgent': 'Launch agent after creation',
  'form.worktree.agent': 'Agent',
  'form.worktree.prompt': 'Initial Prompt (optional)',
  'form.handoff.summary': 'Current Progress',
  'form.handoff.summaryPlaceholder': 'What is done so far?',
  'form.handoff.blockedBy': 'Waiting / Blocked By',
  'form.handoff.blockedByPlaceholder': 'e.g. Backend API contract, design review…',
  'form.handoff.mocked': 'Temporary Mocks / Workarounds',
  'form.handoff.mockedPlaceholder': 'List mocked endpoints, flags, or stubbed data…',
  'form.handoff.nextStep': 'Next Step on Resume',
  'form.handoff.nextStepPlaceholder': 'What should be verified first when resuming?',
  'form.handoff.writeFile': 'Also write HANDOFF.md into linked worktrees',
  'form.notes.docUrl': 'PRD / Design Doc URL',
  'form.notes.docUrlPlaceholder': 'https://… (overrides auto-extracted Jira doc link)',
  'form.notes.body': 'Local Markdown Notes',
  'form.notes.bodyPlaceholder': 'Write implementation notes, links, or checklists… (Cmd/Ctrl+S to save)',
  'form.notes.promptTitlePlaceholder': 'Prompt title (optional)',
  'form.notes.promptContentPlaceholder': 'Reusable prompt sent directly to a worktree agent…',
  'form.newSession.worktree': 'Target Worktree',
  'form.newSession.agent': 'Agent',
  'form.newSession.prompt': 'Context Prompt (optional)',
  'form.newSession.fillContext': 'Insert Mission Context',

  // Modals: New Custom Mission, Repo Conventions, Delete Local
  'modal.newMission.title': 'New Custom Mission',
  'modal.newMission.keyLabel': 'Mission Key',
  'modal.newMission.keyPlaceholder': 'e.g. PERF-OPT or AUTH-MIGRATION',
  'modal.newMission.titleLabel': 'Title',
  'modal.newMission.titlePlaceholder': 'Short description of this mission',
  'modal.newMission.columnLabel': 'Initial Column',
  'modal.newMission.submit': 'Create Mission',
  'modal.cancel': 'Cancel',
  'modal.save': 'Save',

  'modal.conventions.title': 'Repo Branch Conventions',
  'modal.conventions.desc':
    'Standardize base branches and branch naming templates when adding worktrees for a mission.',
  'modal.conventions.autofill': 'Fill from Orca Repos',
  'modal.conventions.autofillAdded': 'Added {count} repo conventions from Orca',
  'modal.conventions.autofillNone': 'All Git repos in Orca already have conventions configured',
  'modal.conventions.addRow': '+ Add Repo',
  'modal.conventions.repoCol': 'Repo Name',
  'modal.conventions.baseCol': 'Base Branch',
  'modal.conventions.templateCol': 'Branch Template',
  'modal.conventions.nameCol': 'Worktree Name (optional)',
  'modal.conventions.varsHint':
    'Template variables: {KEY} = uppercase key (DEMO-101), {key} = lowercase (demo-101), {slug} = URL-safe slug.',
  'modal.conventions.empty':
    'No repo conventions yet. Click "Fill from Orca Repos" to auto-populate your Git repositories.',
  'modal.conventions.saved': 'Repo conventions saved',

  'modal.delete.title': 'Delete Local Mission Data',
  'modal.delete.desc':
    'This deletes local Mission Board metadata and local Markdown notes for {key}. Remote Jira issues are never modified.',
  'modal.delete.forceWorktrees': 'Also remove linked feature worktrees ({count})',
  'modal.delete.confirm': 'Delete Local Data',
  'modal.delete.deleting': 'Deleting…',

  // Onboarding Banner
  'onboarding.title': 'Quick Start · Mission Board',
  'onboarding.dismiss': 'Dismiss',
  'onboarding.step1.title': '1. Connect Jira or Go Local-Only',
  'onboarding.step1.desc':
    'Connect Jira in Orca to sync issues automatically, or click "+ New Mission" to track local multi-repo missions without Jira.',
  'onboarding.step2.title': '2. Set Up Repo Conventions',
  'onboarding.step2.desc':
    'Open "Repo Conventions" and auto-fill your Orca Git repos so new worktrees use consistent base branches and naming templates.',
  'onboarding.step3.title': '3. Manage Worktrees, Notes & Prompts',
  'onboarding.step3.desc':
    'Click any card to add multi-repo worktrees, edit local .md notes, park/resume handoffs, or launch agent sessions.',
  'onboarding.action.newMission': '+ New Mission',
  'onboarding.action.conventions': 'Repo Conventions',

  // Help & Shortcuts Modal
  'help.title': 'Mission Board · Shortcuts & Guide',
  'help.close': 'Got it',
  'help.shortcuts.title': 'Keyboard Shortcuts',
  'help.shortcuts.openBoard': 'Open or focus the full-width Mission Board',
  'help.shortcuts.saveNote': 'Save local Markdown notes & prompt blocks in the drawer',
  'help.shortcuts.closeModal': 'Close active modal or drawer',
  'help.tips.title': 'Workflow Tips',
  'help.tips.dragPin':
    'Drag & pin: Dragging a card to another column pins its column override so Jira sync will not snap it back.',
  'help.tips.gitBadges':
    'Git inspection: Click any Git status badge (Unmerged, Merged to develop, Uncommitted, Unpushed) to inspect commits or open diffs in Orca.',
  'help.tips.cleanupGuard':
    'Fail-closed cleanup guard: Worktree removal is automatically blocked if Git checks fail, or if uncommitted files, unpushed commits, or unmerged branches exist.',
  'help.tips.localNotes':
    'Local .md notes: Notes are saved lazily as plain Markdown with YAML frontmatter and "## Prompts" fenced blocks—editable in the board or any external editor.',

  // Sidebar Panel
  'panel.view.current': 'Current',
  'panel.view.all': 'All Missions',
  'panel.viewLabel': 'Sidebar mode',
  'panel.searchLabel': 'Search missions',
  'panel.searchPlaceholder': 'Filter missions…',
  'panel.openFullBoard': 'Open Full Mission Board',
  'panel.refresh': 'Refresh',
  'panel.noLinkedMission.title': 'No linked mission',
  'panel.noLinkedMission.desc':
    'This workspace is not linked to a mission card yet. Switch to "All Missions" or open the full board to organize it.',
  'panel.currentWorkspace': 'Workspace: {name}',
  'panel.unnamedWorkspace': 'Untitled',
  'panel.openMainSessions': 'Open Main Sessions ({count}) · Click to jump',
  'panel.tab.focus': 'Focus',
  'panel.tab.live': 'Live',
  'panel.tab.waiting': 'Waiting',
  'panel.tab.cleanup': 'Cleanup',
  'panel.tab.all': 'All',
  'panel.detailTabsLabel': 'Current mission details',
  'panel.subtab.worktrees': 'Repos ({count})',
  'panel.subtab.sessions': 'Sessions ({count})',
  'panel.subtab.notes': 'Notes / Prompts ({count})',
  'panel.locateOnBoard': 'Locate on Board',
  'panel.locateOnBoardTooltip': 'Focus this mission card in the full-width board',
  'panel.newSessionTooltip': 'Start a fresh session in {repo} with the default agent',
  'panel.newSessionInRepo': 'New Session in {repo}',
  'panel.resumeTooltip': 'Clear parked status and move back to In Progress',
  'panel.resumeAction': 'Resume',
  'panel.quickLinkLabel': 'Link to Jira Key or Mission Key',
  'panel.quickLinkPlaceholder': 'Link to Jira Key or Mission Key…',
  'panel.quickLinkAction': 'Link',
  'panel.emptyWorktrees.title': 'No linked worktrees',
  'panel.emptyWorktrees.desc': 'Open the full board to add worktrees using repo conventions.',
  'panel.emptySessions.title': 'No main sessions',
  'panel.emptySessions.desc': 'No recorded main agent sessions for this mission yet.',
  'panel.emptyNotes.title': 'No local notes yet',
  'panel.emptyNotes.desc': 'Open the full board to write Markdown notes and reusable prompt blocks.',
  'panel.editNotesOnBoard': 'Edit Notes on Full Board',
  'panel.sendPromptToCurrent': 'Send to Current Workspace Agent',
  'panel.sessionsTruncated': 'Showing latest {shown} of {total} sessions',
  'panel.gitLoading': 'Loading Git commits…',
  'panel.gitUnmergedCommits': 'Commits not merged into {mainRef} ({count})',
  'panel.gitNoUnmergedCommits': 'No standalone unmerged commits relative to {mainRef}.',
  'panel.gitUnpushedCommits': 'Unpushed commits ({count})',
  'panel.gitDevelopMerge': 'Develop merge: {line}',
  'panel.gitDirtyFiles': 'Uncommitted files ({count})',
  'panel.currentRepoTitle': '● {repo} (Current)',

  // Status Bar
  'statusBar.waitingReply': '{count} waiting reply',
  'statusBar.sessionsRunning': '{open} sessions ({active} active)',
  'statusBar.sessions': '{open} sessions',
  'statusBar.waiting': '{count} parked',
  'statusBar.cleanup': '{count} cleanup',
  'statusBar.tooltip':
    'Missions {total} · Needs reply {waitingAgents} · In progress {doing} · Parked {waiting} · Cleanup {cleanup} (Mod+Shift+B to open board)',
  'statusBar.idleTooltip': 'Open Mission Board (Mod+Shift+B)',

  // Cleanup Guards & Backend Messages
  'guard.notFound': 'Cleanup blocked: worktree path not found, cannot verify Git state.',
  'guard.mainWorktree': 'Cleanup blocked: main branch worktrees cannot be removed.',
  'guard.gitCheckFailed':
    'Cleanup blocked: Git status check failed or timed out; aborted to protect your work.',
  'guard.dirty':
    'Cleanup blocked: {count} uncommitted changes remain (file list expanded; click to view diff).',
  'guard.unpushed': 'Cleanup blocked: {count} unpushed commits remain.',
  'guard.developOnly':
    'Cleanup blocked: branch is only merged into develop, not yet merged into master/main.',
  'guard.unmerged': 'Cleanup blocked: branch is not yet merged into master/main.',

  'cleanup.origin.shipped': 'Marked shipped',
  'cleanup.origin.manual': 'Moved to Cleanup',
  'cleanup.origin.jira': 'Jira "{status}"',
  'cleanup.origin.completed': 'Worktree completed',
  'cleanup.reason.dirty': '{origin} · Warning: uncommitted changes remain, verify before cleanup',
  'cleanup.reason.mergedClean': '{origin} · Merged to main and clean, safe to remove',
  'cleanup.reason.developOnly': '{origin} · Only merged to develop, not main (cannot clean yet)',
  'cleanup.reason.unmerged': '{origin} · Warning: branch not merged to main (cannot clean yet)',
  'cleanup.reason.remaining': '{origin} · {count} worktree(s) remaining to verify',
  'cleanup.removedOk': 'Verified merged to main and clean; worktree safely removed.',
  'cleanup.removeFailed':
    'Removal did not complete (uncommitted changes or active terminals may exist; inspect changes or open the worktree to check).',

  'worker.cliFallbackWarning':
    'Orca CLI is temporarily unavailable; degraded to Host API basic view (Jira links & worktree comments unavailable).',
  'worker.jiraQueryFailed':
    'Jira JQL query failed. Check your jiraJql setting or Orca Jira connection.',
  'worker.notesReadFailed': 'Unable to read local notes directory ({dir}): {error}',
  'worker.noFolderWorkspace':
    'Could not find the dedicated ~/.mission-board folder workspace to host the full-width board. Add ~/.mission-board as a local folder workspace in Orca, configure boardWorkspaceName, or use the sidebar view.',
  'worker.configuredFolderNotFound':
    'Configured boardWorkspaceName "{name}" was not found among local folder workspaces in Orca. Add that folder workspace in Orca or clear boardWorkspaceName to use ~/.mission-board.',
  'worker.folderBootstrapFailed':
    'Could not auto-register ~/.mission-board as an Orca folder workspace ({error}). Add ~/.mission-board manually in Orca or configure boardWorkspaceName in settings.',
  'worker.sessionTitleFallback': '{agent} session',
  'worker.terminalSessionFallback': '{agent} terminal session',
  'worker.historySessionFallback': '{agent} history session',
  'worker.messageCount': '{count} messages',
  'worker.waitingPrefix': 'Blocked: {reason}',
  'worker.shippedStatus': 'Shipped',
  'worker.openedFileDiff': 'Opened diff for {filePath}',
  'worker.openedFile': 'Opened file {filePath}',
  'worker.openedDirtyDiff': 'Opened uncommitted diff in {repo}',
  'worker.switchedToScm': 'Switched to workspace Source Control view',
  'worker.createdViaHostWithSession': 'Created worktree via Host API and opened session',
  'worker.createdViaHost': 'Created worktree via Host API and switched to it',
  'worker.createdWithSession': 'Created branch {branch} in {repo} and opened session',
  'worker.createdAndSwitched': 'Created branch {branch} in {repo} and switched to it',
  'worker.worktreeNotFound': 'Target worktree not found. Create a worktree for this mission first.',
  'worker.openNoteFailed': 'Unable to open note file',
  'worker.openNoteSystemFailed': 'Unable to open note file with system default app',
  'worker.openedNoteFile': 'Opened local note file',
  'worker.missingKeyForDelete': 'Missing mission key; cannot delete.',
  'worker.removeWorktreeFailed': 'Failed to remove worktree',
  'worker.partialDeleteAborted':
    'Could not remove all worktrees; local note deletion aborted ({detail}).',
  'worker.deletedLocalSummary': 'Deleted {parts}{suffix}',
  'worker.deletedPartNote': 'local note',
  'worker.deletedPartWorktrees': '{count} worktree(s)',
  'worker.deletedPartRecord': 'local record',
  'worker.deletedJiraSuffix': ' (local data only; remote Jira issue was not modified)',
  'worker.deletedSkippedMainSuffix': ' ({count} main worktree(s) skipped)',
  'worker.newSessionFailed': 'Failed to start new session',
  'worker.newSessionStarted': 'Started {agent} session in {repo}',
  'worker.targetWorkspaceFallback': 'target workspace',
  'worker.currentWorkspaceFallback': 'current workspace',
  'worker.markedShippedToast': 'Marked as shipped',
  'worker.unmarkedShippedToast': 'Cleared shipped mark',
  'worker.reopenedToast': 'Moved {key} back to {column}',
  'worker.resumedToast': 'Resumed to In Progress and switched to workspace',
  'worker.linkedToast': 'Linked to {key}',
  'worker.promptSentToast': 'Sent prompt to workspace agent',

  // Note Storage Messages
  'note.invalidKey': 'Invalid mission key; cannot save note.',
  'note.invalidPath': 'Note path failed security validation.',
  'note.clearedDeleted': 'Cleared note content and removed empty file.',
  'note.emptyNotCreated': 'Note is empty; no file created.',
  'note.notRegularFile': 'Target note path is not a regular file; write refused.',
  'note.statFailed': 'Unable to inspect target note file: {error}',
  'note.saved': 'Local note saved',
  'note.missingFile': 'No local note file exists for this mission yet.',

  // Context, Resume & Handoff Prompts
  'prompt.context.header': '[Mission Context: {key}] {title}',
  'prompt.context.worktrees': 'Linked worktrees:',
  'prompt.resume.header': '[Mission Resume: {key}] {title}',
  'prompt.resume.rulesTitle':
    'Resume guardrails (verify live state first; do not blindly trust old snapshots):',
  'prompt.resume.rule1':
    '1. Check the current Git branch, uncommitted changes, and latest commits across linked repos first.',
  'prompt.resume.rule2':
    '2. If mocks or pending API dependencies existed earlier, verify the latest contract and codebase state before continuing.',
  'prompt.resume.worktrees': 'Linked worktrees:',
  'prompt.resume.handoffTitle': 'Last parked handoff:',
  'prompt.resume.summary': '- Progress: {value}',
  'prompt.resume.blockedBy': '- Was blocked by: {value}',
  'prompt.resume.mocked': '- Temporary mocks: {value}',
  'prompt.resume.nextStep': '- Next step: {value}',
  'prompt.resume.notesExcerpt': 'Local mission notes excerpt:',
  'prompt.resume.extraNote': 'Additional instruction: {value}',

  'handoff.comment.blocked': 'Blocked: {reason}',
  'handoff.comment.parked': 'Parked',
  'handoff.comment.nextStep': 'Next: {step}',
  'handoff.file.updatedAt': '- Updated at: {value}',
  'handoff.file.blockedBy': '- Blocked / waiting on: {value}',
  'handoff.file.summary': '- Current progress: {value}',
  'handoff.file.mocked': '- Mocks / temporary workarounds: {value}',
  'handoff.file.nextStep': '- Next step on resume: {value}',
  'handoff.file.none': 'None',
  'handoff.file.defaultNextStep':
    'Verify the latest API contract and branch state before continuing development'
} as const

export type MessageKey = keyof typeof EN_MESSAGES

const ZH_MESSAGES: Record<MessageKey, string> = {
  // App & Columns
  'app.title': 'Mission Board',
  'col.todo.label': '待开发',
  'col.todo.hint': 'Jira 待办 / 未开仓任务',
  'col.doing.label': '开发中',
  'col.doing.hint': '活跃工作区与多仓任务',
  'col.waiting.label': '等后端 / 挂起',
  'col.waiting.hint': '仅显示看板内手动挂起的任务',
  'col.testing.label': '联调 / 测试中',
  'col.testing.hint': '联调、待测与 Review',
  'col.cleanup.label': '待清理',
  'col.cleanup.hint': '已合主干 / 标已上线 / 已废弃',

  // Topbar & Filters
  'topbar.searchPlaceholder': '搜索 Key、标题、仓库、分支、会话…',
  'topbar.stats': '{missions} 个任务 · {worktrees} 个工作区 · {agents} 活跃会话',
  'filter.all': '全部',
  'filter.withWt': '有工作区',
  'filter.liveAgent': '有活跃会话',
  'filter.waiting': '挂起中',
  'topbar.newMission': '+ 新建任务',
  'topbar.conventions': '仓库规范',
  'topbar.help': '帮助与快捷键',
  'topbar.refresh': '刷新',
  'topbar.refreshing': '刷新中…',
  'topbar.refreshTooltip': '上次更新 {time} · 快捷键 r',
  'topbar.refreshShortcutTooltip': '快捷键 r',
  'topbar.pendingUpdate': '看板有更新 · 点击刷新',
  'topbar.pendingUpdateWithSummary': '有待同步更新（{summary}）· 点击刷新（快捷键 r）',
  'topbar.refreshUpdated': '已同步最新数据（{summary}）',
  'topbar.refreshUpToDate': '已是最新数据',
  'refresh.updateSingle': '1 项变更：{keys}',
  'refresh.updateMulti': '{count} 项变更：{keys}',
  'refresh.changeSingle': '1 项变化：{keys}',
  'refresh.changeMulti': '{count} 项变化：{keys}',
  'refresh.moreSuffix': ' 等',
  'refresh.deltaWorktrees': '工作区 {delta}',
  'refresh.deltaJira': 'Jira {delta}',
  'refresh.jiraConnected': 'Jira 已连接',
  'refresh.jiraDisconnected': 'Jira 已断开',
  'refresh.boardSettings': '看板状态已更新',
  'topbar.jiraDisconnected': 'Jira 未连接',
  'topbar.jiraDisconnectedHint':
    '可在 Orca 设置中连接 Jira 自动同步任务；若仅需本地模式，可在插件设置中关闭「启用 Jira 同步」。',
  'topbar.localOnlyMode': '纯本地模式',

  // Badges & Status Labels
  'badge.liveWorking': '执行中',
  'badge.waitingReply': '待回复',
  'badge.unreadDone': '未读',
  'badge.openIdle': '已打开·空闲',
  'badge.history': '历史',
  'badge.mergedMain': '已合主分支',
  'badge.mergedDevelop': '已合 develop',
  'badge.unmergedMain': '未合主分支',
  'badge.noOwnCommits': '尚无新提交',
  'badge.dirtyCount': '未提交 {count}',
  'badge.unpushedCount': '未推送 {count}',
  'badge.shipped': '已上线',
  'badge.customMission': '自定义',
  'badge.jiraClosedPending': 'Jira {status} · 未合主干',
  'badge.blockedBy': '等：{reason}',
  'badge.note': '笔记',
  'badge.promptsCount': '{count} 条 Prompt',
  'badge.subWorkers': '+{count} 子任务',
  'badge.currentWorktree': '当前所在',

  // Board & Closed Search
  'board.emptyColumn': '暂无任务',
  'board.loading': '正在加载 Mission Board…',
  'board.closedMatchesHeader': '匹配到 {count} 条已关闭 / 已上线任务（默认不在活跃列展示）：',
  'board.reopenTodo': '拉回待开发',
  'board.reopenDoing': '拉回开发中',

  // Drawer Tabs & Actions
  'drawer.tab.sessions': '主会话 ({count})',
  'drawer.tab.worktrees': '多仓 ({count})',
  'drawer.tab.notes': '笔记 / Prompt ({count})',
  'drawer.tab.handoff': '挂起 / 交接',
  'drawer.close': '关闭',
  'drawer.moveColumn': '所在列',
  'drawer.markShipped': '标已上线',
  'drawer.unmarkShipped': '已上线 ✓',
  'drawer.deleteLocal': '删除本地记录',
  'drawer.openJira': 'Jira',
  'drawer.openPrd': 'PRD',
  'drawer.openNoteFile': '打开 .md',
  'drawer.newSession': '新会话',
  'drawer.startNewSession': '新开会话',
  'drawer.startingSession': '启动中…',
  'drawer.showSubWorkers': '展开子任务会话 ({count})',
  'drawer.hideSubWorkers': '隐藏子任务会话',
  'drawer.addWorktree': '新增工作区',
  'drawer.creatingWorktree': '创建中…',
  'drawer.parkMission': '挂起任务',
  'drawer.resumeMission': '唤醒续做',
  'drawer.saveNote': '保存笔记',
  'drawer.savingNote': '保存中…',
  'drawer.unsavedBadge': '未保存',
  'drawer.addPromptBlock': '+ 新增 Prompt 块',
  'drawer.removePromptBlock': '删除',
  'drawer.sendPrompt': '发送到 Agent',
  'drawer.copyPrompt': '复制',
  'drawer.copiedPrompt': '已复制 Prompt 到剪贴板',
  'drawer.linkWorktree': '归并到任务',
  'drawer.linkPlaceholder': '输入 Jira Key 或任务 Key…',
  'drawer.cleanWorktree': '清理工作区',
  'drawer.confirmCleanWorktree': '确认清理？',
  'drawer.openDiff': '查看 Diff',
  'drawer.openAllDiffs': '打开全部 Diff',
  'drawer.switchWorktree': '切换到此仓',
  'drawer.focusTerminal': '定位终端',
  'drawer.resumeSession': '恢复会话',
  'drawer.plainTerminal': '终端: {title}',
  'drawer.codePlaceholder': '[代码]',

  // Drawer Forms & Notes
  'form.worktree.repo': '目标仓库',
  'form.worktree.baseBranch': '基准分支',
  'form.worktree.branch': '新分支名',
  'form.worktree.name': '工作区名称',
  'form.worktree.launchAgent': '创建后自动启动 Agent',
  'form.worktree.agent': 'Agent',
  'form.worktree.prompt': '初始 Prompt（可选）',
  'form.handoff.summary': '当前做到哪',
  'form.handoff.summaryPlaceholder': '简述已完成的部分与当前状态',
  'form.handoff.blockedBy': '等待 / 阻塞原因',
  'form.handoff.blockedByPlaceholder': '例如：等后端接口联调、等设计确认…',
  'form.handoff.mocked': '临时 Mock / 兼容逻辑',
  'form.handoff.mockedPlaceholder': '记录临时 Mock 接口、开关或假数据…',
  'form.handoff.nextStep': '唤醒后下一步',
  'form.handoff.nextStepPlaceholder': '恢复开发时第一步该核对什么？',
  'form.handoff.writeFile': '同时写入 HANDOFF.md 到关联工作区',
  'form.notes.docUrl': 'PRD / 设计文档链接',
  'form.notes.docUrlPlaceholder': 'https://…（填写后优先于 Jira 自动提取链接）',
  'form.notes.body': '本地 Markdown 笔记',
  'form.notes.bodyPlaceholder': '记录实现思路、联调要点或待办清单…（Cmd/Ctrl+S 保存）',
  'form.notes.promptTitlePlaceholder': 'Prompt 标题（可选）',
  'form.notes.promptContentPlaceholder': '可复用的 Prompt 内容，一键发送到工作区 Agent…',
  'form.newSession.worktree': '目标工作区',
  'form.newSession.agent': 'Agent',
  'form.newSession.prompt': '上下文 Prompt（可选）',
  'form.newSession.fillContext': '填入任务背景',

  // Modals: New Custom Mission, Repo Conventions, Delete Local
  'modal.newMission.title': '新建自定义任务',
  'modal.newMission.keyLabel': '任务 Key',
  'modal.newMission.keyPlaceholder': '例如 PERF-OPT 或 AUTH-MIGRATION',
  'modal.newMission.titleLabel': '任务标题',
  'modal.newMission.titlePlaceholder': '简述此多仓任务的目标',
  'modal.newMission.columnLabel': '初始列',
  'modal.newMission.submit': '创建任务',
  'modal.cancel': '取消',
  'modal.save': '保存',

  'modal.conventions.title': '仓库分支规范',
  'modal.conventions.desc': '为各仓库配置基准分支与分支命名模板，新增工作区时自动套用。',
  'modal.conventions.autofill': '从 Orca 仓库一键填充',
  'modal.conventions.autofillAdded': '已从 Orca 自动填充 {count} 个仓库规范',
  'modal.conventions.autofillNone': '当前 Orca 中的 Git 仓库均已配置规范',
  'modal.conventions.addRow': '+ 添加仓库',
  'modal.conventions.repoCol': '仓库名',
  'modal.conventions.baseCol': '基准分支',
  'modal.conventions.templateCol': '分支模板',
  'modal.conventions.nameCol': '工作区名模板（可选）',
  'modal.conventions.varsHint':
    '模板变量：{KEY} = 大写 Key（DEMO-101），{key} = 小写（demo-101），{slug} = URL 安全标识。',
  'modal.conventions.empty': '暂未配置仓库规范。点击「从 Orca 仓库一键填充」可快速生成默认规则。',
  'modal.conventions.saved': '仓库规范已保存',

  'modal.delete.title': '删除本地任务数据',
  'modal.delete.desc': '将删除 {key} 在 Mission Board 中的本地记录与本地 Markdown 笔记，不会修改远端 Jira。',
  'modal.delete.forceWorktrees': '同时移除关联的 feature 工作区（{count} 个）',
  'modal.delete.confirm': '确认删除本地数据',
  'modal.delete.deleting': '删除中…',

  // Onboarding Banner
  'onboarding.title': '快速上手 · Mission Board',
  'onboarding.dismiss': '不再提示',
  'onboarding.step1.title': '1. 连接 Jira 或纯本地使用',
  'onboarding.step1.desc':
    '在 Orca 中连接 Jira 即可自动同步任务；也可直接点击「+ 新建任务」进行无 Jira 的本地多仓管理。',
  'onboarding.step2.title': '2. 配置仓库分支规范',
  'onboarding.step2.desc':
    '打开「仓库规范」一键填充 Orca 仓库，新增 Worktree 时自动套用基准分支与命名模板。',
  'onboarding.step3.title': '3. 多仓开发、笔记与 Prompt 派发',
  'onboarding.step3.desc':
    '点击任意卡片即可新增多仓工作区、编辑本地 .md 笔记与 Prompt 块，或一键挂起/唤醒续做。',
  'onboarding.action.newMission': '+ 新建任务',
  'onboarding.action.conventions': '仓库规范',

  // Help & Shortcuts Modal
  'help.title': 'Mission Board · 快捷键与使用说明',
  'help.close': '知道了',
  'help.shortcuts.title': '快捷键',
  'help.shortcuts.openBoard': '打开或切回全宽 Mission Board',
  'help.shortcuts.saveNote': '在抽屉中保存本地 Markdown 笔记与 Prompt 块',
  'help.shortcuts.closeModal': '关闭当前弹窗或抽屉',
  'help.tips.title': '高频技巧',
  'help.tips.dragPin':
    '拖拽固定列：把卡片拖到其他列会记录手动列覆盖，后续 Jira 同步不会把卡片弹回原列。',
  'help.tips.gitBadges':
    '点击 Git 徽标：点击「未合主分支 / 已合 develop / 未提交 / 未推送」可直接查看提交列表或打开 Diff。',
  'help.tips.cleanupGuard':
    '安全清理守卫（Fail-Closed）：若 Git 核验失败，或存在未提交改动、未推送提交、未合主干分支，清理会被自动拦截。',
  'help.tips.localNotes':
    '本地 .md 笔记：按需生成带 YAML Frontmatter 与 `## Prompts` 代码块的纯文本 Markdown，可用看板或任意编辑器直接编辑。',

  // Sidebar Panel
  'panel.view.current': '当前任务',
  'panel.view.all': '全部任务',
  'panel.viewLabel': '侧边栏模式',
  'panel.searchLabel': '搜索任务',
  'panel.searchPlaceholder': '筛选任务…',
  'panel.openFullBoard': '打开全宽看板',
  'panel.refresh': '刷新',
  'panel.noLinkedMission.title': '未识别到关联任务',
  'panel.noLinkedMission.desc':
    '当前工作区暂未绑定到多仓任务卡片。你可以切到「全部任务」浏览，或打开全宽看板进行归组。',
  'panel.currentWorkspace': '当前工作区：{name}',
  'panel.unnamedWorkspace': '未命名',
  'panel.openMainSessions': '开着的主会话 ({count}) · 点即跳',
  'panel.tab.focus': '关注',
  'panel.tab.live': '活跃',
  'panel.tab.waiting': '挂起',
  'panel.tab.cleanup': '待清',
  'panel.tab.all': '全部',
  'panel.detailTabsLabel': '当前任务详情',
  'panel.subtab.worktrees': '多仓 ({count})',
  'panel.subtab.sessions': '主会话 ({count})',
  'panel.subtab.notes': '笔记/Prompt ({count})',
  'panel.locateOnBoard': '看板定位',
  'panel.locateOnBoardTooltip': '在全宽看板中直接定位到此任务卡片',
  'panel.newSessionTooltip': '用默认 Agent 在 {repo} 新开干净会话',
  'panel.newSessionInRepo': '在 {repo} 新开会话',
  'panel.resumeTooltip': '解除挂起状态并恢复为开发中',
  'panel.resumeAction': '唤醒续做',
  'panel.quickLinkLabel': '归并到 Jira Key 或任务 Key',
  'panel.quickLinkPlaceholder': '输入 Jira Key 或任务 Key 归并…',
  'panel.quickLinkAction': '归并',
  'panel.emptyWorktrees.title': '暂无关联工作区',
  'panel.emptyWorktrees.desc': '打开全宽看板按仓库规范新增 Worktree。',
  'panel.emptySessions.title': '暂无主会话',
  'panel.emptySessions.desc': '该任务下还没有记录的主会话。',
  'panel.emptyNotes.title': '暂无本地笔记',
  'panel.emptyNotes.desc': '打开全宽看板即可编写 Markdown 笔记与可复用 Prompt 块。',
  'panel.editNotesOnBoard': '在全宽看板中编辑笔记',
  'panel.sendPromptToCurrent': '发送到当前工作区 Agent',
  'panel.sessionsTruncated': '仅展示最近 {shown} 条，共 {total} 条',
  'panel.gitLoading': '读取 Git 提交记录…',
  'panel.gitUnmergedCommits': '未合入 {mainRef} 的提交（{count}）',
  'panel.gitNoUnmergedCommits': '相对 {mainRef} 暂无未合入的独立提交。',
  'panel.gitUnpushedCommits': '未推送提交（{count}）',
  'panel.gitDevelopMerge': 'develop 合入：{line}',
  'panel.gitDirtyFiles': '未提交文件（{count}）',
  'panel.currentRepoTitle': '● {repo}（当前）',

  // Status Bar
  'statusBar.waitingReply': '待回复 {count}',
  'statusBar.sessionsRunning': '会话 {open} (跑 {active})',
  'statusBar.sessions': '会话 {open}',
  'statusBar.waiting': '等待中 {count}',
  'statusBar.cleanup': '待清 {count}',
  'statusBar.tooltip':
    '任务总数 {total} · 待回复 {waitingAgents} · 进行中 {doing} · 等待中 {waiting} · 待清理 {cleanup} (Mod+Shift+B 打开全宽看板)',
  'statusBar.idleTooltip': '打开 Mission Board (Mod+Shift+B)',

  // Cleanup Guards & Backend Messages
  'guard.notFound': '已拦截清理：未找到目标工作区路径，无法核验 Git 状态',
  'guard.mainWorktree': '已拦截清理：主分支工作区禁止清理',
  'guard.gitCheckFailed': '已拦截清理：Git 状态核验失败或超时，为防止丢失改动已中止清理',
  'guard.dirty': '已拦截清理：仍有 {count} 项未提交改动（已展开文件列表，可点击查看 Diff）',
  'guard.unpushed': '已拦截清理：仍有 {count} 个未推送提交',
  'guard.developOnly': '已拦截清理：当前仅合入 develop，尚未合入主分支（master/main）',
  'guard.unmerged': '已拦截清理：当前分支尚未合入主分支（master/main）',

  'cleanup.origin.shipped': '已标记上线',
  'cleanup.origin.manual': '手动移入待清理',
  'cleanup.origin.jira': 'Jira「{status}」',
  'cleanup.origin.completed': '工作区已标记完成',
  'cleanup.reason.dirty': '{origin} · 注意：仍有未提交改动，清理前请先核对',
  'cleanup.reason.mergedClean': '{origin} · 已合入主分支且工作区干净，可安全清理',
  'cleanup.reason.developOnly': '{origin} · 仅合入 develop，尚未合入主分支（不可清理）',
  'cleanup.reason.unmerged': '{origin} · 注意：分支尚未合入主分支，不可直接清理',
  'cleanup.reason.remaining': '{origin} · 残留 {count} 个工作区待核对',
  'cleanup.removedOk': '已确认合入主分支且工作区干净，工作区已安全移除',
  'cleanup.removeFailed': '移除未成功（可能存在未提交改动或活跃终端，请点击查看改动或打开该工作区核对）',

  'worker.cliFallbackWarning':
    'orca CLI 暂不可用，已降级为 Host API 基础视图（缺少 Jira 引用与工作区备注）',
  'worker.jiraQueryFailed': 'Jira JQL 查询失败，请检查 jiraJql 配置或 Orca Jira 连接状态',
  'worker.notesReadFailed': '无法读取本地笔记目录 ({dir}): {error}',
  'worker.noFolderWorkspace':
    '未找到专用的 ~/.mission-board 文件夹工作区用于承载全宽看板。请在 Orca 中添加 ~/.mission-board 作为本地文件夹工作区、配置 boardWorkspaceName，或使用右侧边栏紧凑视图。',
  'worker.configuredFolderNotFound':
    '未在 Orca 本地文件夹工作区中找到已配置的 boardWorkspaceName「{name}」。请先在 Orca 中添加该文件夹工作区，或清空 boardWorkspaceName 以使用默认的 ~/.mission-board。',
  'worker.folderBootstrapFailed':
    '自动注册 ~/.mission-board 为 Orca 文件夹工作区失败（{error}）。请手动在 Orca 中添加 ~/.mission-board，或在设置中指定 boardWorkspaceName。',
  'worker.sessionTitleFallback': '{agent} 会话',
  'worker.terminalSessionFallback': '{agent} 终端会话',
  'worker.historySessionFallback': '{agent} 历史会话',
  'worker.messageCount': '{count} 条消息',
  'worker.waitingPrefix': '等：{reason}',
  'worker.shippedStatus': '已标记上线',
  'worker.openedFileDiff': '已打开 {filePath} 的 Diff',
  'worker.openedFile': '已打开文件 {filePath}',
  'worker.openedDirtyDiff': '已在 {repo} 打开未提交文件 Diff',
  'worker.switchedToScm': '已切换到工作区源码管理视图',
  'worker.createdViaHostWithSession': '已通过 Host API 创建工作区并打开会话',
  'worker.createdViaHost': '已通过 Host API 创建工作区并切换过去',
  'worker.createdWithSession': '已按规范在 {repo} 创建分支 {branch} 并打开会话',
  'worker.createdAndSwitched': '已按规范在 {repo} 创建分支 {branch} 并切换过去',
  'worker.worktreeNotFound': '未找到目标工作区，请先为该任务创建工作区',
  'worker.openNoteFailed': '无法打开笔记文件',
  'worker.openNoteSystemFailed': '无法通过系统默认应用打开笔记文件',
  'worker.openedNoteFile': '已打开本地笔记文件',
  'worker.missingKeyForDelete': '缺少任务 Key，无法删除',
  'worker.removeWorktreeFailed': '移除工作区失败',
  'worker.partialDeleteAborted': '未能删除全部工作区，已中止删除本地笔记（{detail}）',
  'worker.deletedLocalSummary': '已删除 {parts}{suffix}',
  'worker.deletedPartNote': '本地笔记',
  'worker.deletedPartWorktrees': '{count} 个工作区',
  'worker.deletedPartRecord': '本地记录',
  'worker.deletedJiraSuffix': '（仅删除本地笔记与工作区，不会修改远端 Jira）',
  'worker.deletedSkippedMainSuffix': '（已跳过 {count} 个主分支工作区）',
  'worker.newSessionFailed': '新开会话失败',
  'worker.newSessionStarted': '已在 {repo} 新开 {agent} 会话',
  'worker.targetWorkspaceFallback': '目标工作区',
  'worker.currentWorkspaceFallback': '当前工作区',
  'worker.markedShippedToast': '已标记上线',
  'worker.unmarkedShippedToast': '已取消上线标记',
  'worker.reopenedToast': '已将 {key} 拉回{column}',
  'worker.resumedToast': '已恢复为开发中并切换到工作区',
  'worker.linkedToast': '已归并到 {key}',
  'worker.promptSentToast': '已发送 Prompt 到目标工作区 Agent',

  // Note Storage Messages
  'note.invalidKey': '无效的任务 Key，无法保存笔记',
  'note.invalidPath': '笔记路径安全校验未通过',
  'note.clearedDeleted': '笔记内容已清空并移除空文件',
  'note.emptyNotCreated': '笔记内容为空，未创建文件',
  'note.notRegularFile': '目标笔记路径不是普通文件，已拒绝写入',
  'note.statFailed': '无法检查目标笔记文件: {error}',
  'note.saved': '本地笔记已保存',
  'note.missingFile': '该任务尚未创建本地笔记文件',

  // Context, Resume & Handoff Prompts
  'prompt.context.header': '【任务背景：{key}】{title}',
  'prompt.context.worktrees': '关联工作区：',
  'prompt.resume.header': '【任务唤醒：{key}】{title}',
  'prompt.resume.rulesTitle': '⚠️ 唤醒铁律（先核对现况，不盲信旧快照）：',
  'prompt.resume.rule1': '1. 先检查当前关联仓库的 git 分支、未提交改动与最新 commit。',
  'prompt.resume.rule2': '2. 若之前存在 Mock 或等待依赖接口，先核对最新接口契约与代码现况，再决定继续修改。',
  'prompt.resume.worktrees': '关联工作区：',
  'prompt.resume.handoffTitle': '上次挂起断点：',
  'prompt.resume.summary': '- 做到哪：{value}',
  'prompt.resume.blockedBy': '- 曾卡在：{value}',
  'prompt.resume.mocked': '- 当时 Mock：{value}',
  'prompt.resume.nextStep': '- 下一步：{value}',
  'prompt.resume.notesExcerpt': '本地任务笔记摘录：',
  'prompt.resume.extraNote': '本次补充指令：{value}',

  'handoff.comment.blocked': '等: {reason}',
  'handoff.comment.parked': '已挂起',
  'handoff.comment.nextStep': '下一步: {step}',
  'handoff.file.updatedAt': '- 更新时间: {value}',
  'handoff.file.blockedBy': '- 阻塞/等待: {value}',
  'handoff.file.summary': '- 当前进度: {value}',
  'handoff.file.mocked': '- Mock/临时逻辑: {value}',
  'handoff.file.nextStep': '- 唤醒下一步: {value}',
  'handoff.file.none': '无',
  'handoff.file.defaultNextStep': '核对最新接口契约与分支现状后继续开发'
}

export const MESSAGES: Record<UiLocale, Record<MessageKey, string>> = {
  en: EN_MESSAGES,
  zh: ZH_MESSAGES
}

export function t(
  locale: UiLocale,
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  const template = MESSAGES[locale][key] ?? MESSAGES.en[key]
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    const val = params[name]
    return val === undefined ? match : String(val)
  })
}

export function getColumnLabel(locale: UiLocale, id: I18nColumnId): string {
  return t(locale, `col.${id}.label` as MessageKey)
}

export function getColumnHint(locale: UiLocale, id: I18nColumnId): string {
  return t(locale, `col.${id}.hint` as MessageKey)
}

export function getColumnsMeta(locale: UiLocale): ColumnMeta[] {
  return COLUMN_ORDER.map((id) => ({
    id,
    label: getColumnLabel(locale, id),
    hint: getColumnHint(locale, id),
    accent: COLUMN_ACCENTS[id]
  }))
}
