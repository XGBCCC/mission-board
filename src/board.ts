import {
  formatRelativeTime,
  getColumnLabel,
  getColumnsMeta,
  pickText,
  resolveLocale,
  t,
  type UiLocale
} from './i18n'
import { buildNewSessionContextPrompt } from './prompts'
import type {
  BoardSnapshot,
  MissionCard,
  MissionColumnId,
  PromptBlockInput,
  RepoConvention,
  WorktreeGitDetail
} from './protocol'

const FALLBACK_AGENTS = ['claude', 'codex', 'antigravity']
const PREFS_STORAGE_KEY = 'mission-board.ui-prefs.v1'
const ONBOARDING_DISMISSED_KEY = 'mission-board.onboarding-dismissed.v1'

type QuickFilter = 'all' | 'with-wt' | 'live-agent' | 'waiting'

interface EditablePromptDraft {
  id: string
  title: string
  content: string
}

interface NoteDraft {
  missionKey: string
  docUrl: string
  notes: string
  promptBlocks: EditablePromptDraft[]
  dirty: boolean
}

interface UiState {
  snapshot: BoardSnapshot | null
  loading: boolean
  refreshing: boolean
  error: string | null
  search: string
  filter: QuickFilter
  selectedKey: string | null
  drawerTab: 'worktrees' | 'handoff' | 'notes' | 'sessions'
  newSessionFormKey: string | null
  launchingSessionKey: string | null
  creatingWorktree: boolean
  savingNote: boolean
  noteDraft: NoteDraft | null
  showSubWorkers: boolean
  showConventionsModal: boolean
  conventionsDraft: RepoConvention[] | null
  showNewMissionModal: boolean
  showHelpModal: boolean
  onboardingDismissed: boolean
  deleteModalKey: string | null
  deletingMissionKey: string | null
  hasPendingUpdate: boolean
  pendingUpdateSummary: string | null
  expandedGitWtId: string | null
  gitDetailByWt: Record<string, WorktreeGitDetail>
  gitDetailLoadingWtId: string | null
  confirmCleanWtId: string | null
  toast: { text: string; tone: 'ok' | 'err' } | null
  draggingCardKey: string | null
}

function loadSavedPrefs(): { filter: QuickFilter; showSubWorkers: boolean } {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY)
    if (!raw) return { filter: 'all', showSubWorkers: false }
    const parsed = JSON.parse(raw) as { filter?: string; showSubWorkers?: boolean }
    const validFilters: QuickFilter[] = ['all', 'with-wt', 'live-agent', 'waiting']
    const filter = validFilters.includes(parsed.filter as QuickFilter)
      ? (parsed.filter as QuickFilter)
      : 'all'
    return { filter, showSubWorkers: Boolean(parsed.showSubWorkers) }
  } catch {
    return { filter: 'all', showSubWorkers: false }
  }
}

function savePrefs(): void {
  try {
    window.localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ filter: state.filter, showSubWorkers: state.showSubWorkers })
    )
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

function loadOnboardingDismissed(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

function saveOnboardingDismissed(): void {
  try {
    window.localStorage.setItem(ONBOARDING_DISMISSED_KEY, '1')
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

const initialPrefs = loadSavedPrefs()

const state: UiState = {
  snapshot: null,
  loading: true,
  refreshing: false,
  error: null,
  search: '',
  filter: initialPrefs.filter,
  selectedKey: null,
  drawerTab: 'sessions',
  newSessionFormKey: null,
  launchingSessionKey: null,
  creatingWorktree: false,
  savingNote: false,
  noteDraft: null,
  showSubWorkers: initialPrefs.showSubWorkers,
  showConventionsModal: false,
  conventionsDraft: null,
  showNewMissionModal: false,
  showHelpModal: false,
  onboardingDismissed: loadOnboardingDismissed(),
  deleteModalKey: null,
  deletingMissionKey: null,
  hasPendingUpdate: false,
  pendingUpdateSummary: null,
  expandedGitWtId: null,
  gitDetailByWt: {},
  gitDetailLoadingWtId: null,
  confirmCleanWtId: null,
  toast: null,
  draggingCardKey: null
}

let toastTimer: number | null = null
let confirmCleanTimer: number | null = null
let isComposingSearch = false

function getLocale(): UiLocale {
  const navLang = typeof navigator !== 'undefined' ? navigator.language : undefined
  return state.snapshot?.locale ?? resolveLocale('auto', navLang)
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatClockTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return `${hh}:${mm}`
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mo}-${dd} ${hh}:${mm}`
}

function formatTimeLabel(ts: number, locale: UiLocale): string {
  if (!ts) return '—'
  return `${formatClockTime(ts)} · ${formatRelativeTime(ts, locale)}`
}

function renderTemplatePreview(template: string, key: string): string {
  const safeKey = key.trim()
  const safeSlug = safeKey
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return template
    .replace(/\{KEY\}/g, safeKey.toUpperCase())
    .replace(/\{key\}/g, safeKey.toLowerCase())
    .replace(/\{slug\}/g, safeSlug || 'task')
}

function cleanMarkdownPreview(raw: string, locale: UiLocale, maxLen = 180): string {
  const codePlaceholder = t(locale, 'drawer.codePlaceholder')
  const cleaned = (raw || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/```[\s\S]*?```/g, codePlaceholder)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1)}…`
}

function showToast(text: string, tone: 'ok' | 'err' = 'ok', durationMs = 3200): void {
  state.toast = { text, tone }
  renderToast()
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastTimer = null
    state.toast = null
    renderToast()
  }, durationMs)
}

function getSelectedCard(): MissionCard | null {
  if (!state.selectedKey || !state.snapshot) return null
  return state.snapshot.missions.find((m) => m.key === state.selectedKey) ?? null
}

function createNoteDraftFromCard(card: MissionCard): NoteDraft {
  return {
    missionKey: card.key,
    docUrl: card.docUrl || '',
    notes: card.notes || '',
    promptBlocks: card.promptBlocks.map((p) => ({
      id: p.id,
      title: p.title || '',
      content: p.content
    })),
    dirty: false
  }
}

function ensureNoteDraft(card: MissionCard): NoteDraft {
  if (state.noteDraft && state.noteDraft.missionKey === card.key) {
    return state.noteDraft
  }
  state.noteDraft = createNoteDraftFromCard(card)
  return state.noteDraft
}

function syncNoteDirtyIndicators(): void {
  const locale = getLocale()
  const dirty = Boolean(state.noteDraft?.dirty)
  const badge = document.getElementById('mb-note-dirty-badge')
  if (badge) badge.classList.toggle('mb-hidden', !dirty)
  const tabDot = document.getElementById('mb-notes-tab-dirty')
  if (tabDot) tabDot.classList.toggle('mb-hidden', !dirty)
  const saveBtn = document.getElementById('mb-save-note') as HTMLButtonElement | null
  if (saveBtn) {
    saveBtn.disabled = state.savingNote || !dirty
    saveBtn.textContent = state.savingNote
      ? t(locale, 'drawer.savingNote')
      : t(locale, 'drawer.saveNote')
  }
}

function getAgentOptions(): string[] {
  const fromSnap = (state.snapshot?.availableAgents ?? [])
    .map((a) => a.trim())
    .filter(Boolean)
  const list = fromSnap.length > 0 ? [...fromSnap] : [...FALLBACK_AGENTS]
  const configured = state.snapshot?.defaultAgent?.trim()
  if (configured && !list.includes(configured)) {
    list.unshift(configured)
  }
  return Array.from(new Set(list))
}

function getDefaultAgent(): string {
  const configured = state.snapshot?.defaultAgent?.trim()
  if (configured) return configured
  return getAgentOptions()[0] ?? 'claude'
}

function matchesFilters(card: MissionCard): boolean {
  if (state.filter === 'with-wt' && card.worktrees.length === 0) return false
  if (state.filter === 'live-agent' && card.openAgentCount === 0) {
    return false
  }
  if (state.filter === 'waiting' && card.column !== 'waiting') return false

  const q = state.search.trim().toLowerCase()
  if (!q) return true
  const hay = [
    card.key,
    card.title,
    card.issueStatus,
    card.issueType,
    card.latestProgress,
    card.handoff?.blockedBy ?? '',
    card.handoff?.summary ?? '',
    ...card.worktrees.map((w) => `${w.repoName} ${w.branch} ${w.displayName}`),
    ...card.agents.map((a) => `${a.agent} ${a.title}`)
  ]
    .join(' ')
    .toLowerCase()
  return hay.includes(q)
}

function isAnyModalOpen(): boolean {
  return Boolean(
    state.showConventionsModal ||
      state.showNewMissionModal ||
      state.showHelpModal ||
      state.deleteModalKey
  )
}

function missionVisibleSignature(m: MissionCard): string {
  return JSON.stringify([
    m.key,
    m.title,
    m.column,
    m.issueStatus,
    m.isZombie ? 1 : 0,
    m.jiraClosedWorkPending ? 1 : 0,
    m.shippedMarked ? 1 : 0,
    m.allWorktreesMerged ? 1 : 0,
    m.hasDirtyWorktree ? 1 : 0,
    m.hasLocalNote ? 1 : 0,
    m.docUrl,
    m.notes,
    m.promptBlocks.map((p) => `${p.id}:${p.title ?? ''}:${p.content}`),
    m.handoff
      ? [m.handoff.summary, m.handoff.blockedBy, m.handoff.mocked, m.handoff.nextStep]
      : null,
    m.worktrees.length,
    m.openAgentCount,
    m.activeAgentCount,
    m.waitingAgentCount,
    m.unreadDoneAgentCount,
    m.openDoneAgentCount,
    m.mainSessionCount,
    m.agents
      .filter((a) => a.kind !== 'history')
      .map((a) => `${a.sessionId}:${a.kind}:${a.state}`)
      .sort(),
    m.worktrees
      .map((w) => [
        w.id,
        w.branch,
        w.workspaceStatus,
        w.gitState?.dirtyCount ?? -1,
        w.gitState?.unpushedCount ?? -1,
        w.gitState?.mergedToMainRef ?? '',
        w.gitState?.mergedToDevelop ? 1 : 0,
        (w.plainTerminals ?? []).length,
        (w.plainTerminals ?? []).map((pt) => pt.handle).sort()
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  ])
}

function boardVisibleSignature(snap: BoardSnapshot): string {
  return JSON.stringify({
    locale: snap.locale,
    stats: snap.stats,
    defaultAgent: snap.defaultAgent,
    availableAgents: snap.availableAgents,
    jiraEnabled: snap.diagnostics.jiraEnabled,
    jiraConnected: snap.diagnostics.jiraConnected,
    jiraIssueCount: snap.diagnostics.jiraIssueCount,
    localNoteCount: snap.diagnostics.localNoteCount,
    hasFolderWorkspace: snap.diagnostics.hasFolderWorkspace,
    missions: snap.missions
      .slice()
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((m) => missionVisibleSignature(m))
  })
}

function summarizeManualRefreshChanges(
  prev: BoardSnapshot,
  next: BoardSnapshot,
  locale: UiLocale
): string | null {
  const prevByKey = new Map<string, string>()
  for (const m of prev.missions) {
    prevByKey.set(m.key, missionVisibleSignature(m))
  }
  const nextByKey = new Map<string, string>()
  const changedKeys: string[] = []
  for (const m of next.missions) {
    const sig = missionVisibleSignature(m)
    nextByKey.set(m.key, sig)
    if (prevByKey.get(m.key) !== sig) {
      changedKeys.push(m.key)
    }
  }
  for (const m of prev.missions) {
    if (!nextByKey.has(m.key)) {
      changedKeys.push(m.key)
    }
  }

  if (changedKeys.length > 0) {
    const sep = pickText(locale, '、', ', ')
    const shown = changedKeys.slice(0, 3).join(sep)
    const more =
      changedKeys.length > 3
        ? t(locale, 'refresh.moreSuffix', { count: changedKeys.length - 3 })
        : ''
    const keysText = `${shown}${more}`
    return changedKeys.length === 1
      ? t(locale, 'refresh.changeSingle', { keys: keysText })
      : t(locale, 'refresh.changeMulti', { count: changedKeys.length, keys: keysText })
  }

  const deltas: string[] = []
  if (prev.diagnostics.jiraConnected !== next.diagnostics.jiraConnected) {
    deltas.push(
      next.diagnostics.jiraConnected
        ? t(locale, 'refresh.jiraConnected')
        : t(locale, 'refresh.jiraDisconnected')
    )
  }
  const jiraDelta = next.diagnostics.jiraIssueCount - prev.diagnostics.jiraIssueCount
  if (jiraDelta !== 0) {
    deltas.push(
      t(locale, 'refresh.deltaJira', { delta: `${jiraDelta > 0 ? '+' : ''}${jiraDelta}` })
    )
  }
  const wtDelta = next.stats.totalWorktrees - prev.stats.totalWorktrees
  if (wtDelta !== 0) {
    deltas.push(
      t(locale, 'refresh.deltaWorktrees', { delta: `${wtDelta > 0 ? '+' : ''}${wtDelta}` })
    )
  }
  if (deltas.length > 0) {
    return deltas.join(' · ')
  }

  if (boardVisibleSignature(prev) !== boardVisibleSignature(next)) {
    return t(locale, 'refresh.boardSettings')
  }

  return null
}

function flushPendingUpdateIfReady(): void {
  if (state.hasPendingUpdate && !state.draggingCardKey && !isAnyModalOpen()) {
    void loadSnapshot(false, true)
  }
}

function closeAllModals(): void {
  state.showConventionsModal = false
  state.conventionsDraft = null
  state.showNewMissionModal = false
  state.showHelpModal = false
  state.deleteModalKey = null
  renderModal()
  flushPendingUpdateIfReady()
}

function triggerManualRefresh(): void {
  if (state.refreshing) return
  void loadSnapshot(true, false, { manualFeedback: true })
}

function isDrawerFormActive(): boolean {
  if (state.creatingWorktree || state.savingNote || state.noteDraft?.dirty) return true
  const drawerEl = document.getElementById('mb-drawer-host')
  if (!drawerEl) return false
  const active = document.activeElement
  if (active && drawerEl.contains(active)) {
    const tag = active.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  }
  const controls = drawerEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input, textarea'
  )
  for (const el of controls) {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.checked !== el.defaultChecked) return true
    } else if (el.value !== el.defaultValue) {
      return true
    }
  }
  return false
}

function captureBoardScroll(): { boardLeft: number; cols: Record<string, number> } {
  const boardEl = document.getElementById('mb-board')
  const cols: Record<string, number> = {}
  document.querySelectorAll<HTMLElement>('.mb-col-body[data-col-id]').forEach((el) => {
    const id = el.dataset.colId
    if (id) cols[id] = el.scrollTop
  })
  return {
    boardLeft: boardEl?.scrollLeft ?? 0,
    cols
  }
}

function restoreBoardScroll(saved: { boardLeft: number; cols: Record<string, number> }): void {
  const boardEl = document.getElementById('mb-board')
  if (boardEl) boardEl.scrollLeft = saved.boardLeft
  document.querySelectorAll<HTMLElement>('.mb-col-body[data-col-id]').forEach((el) => {
    const id = el.dataset.colId
    if (id && saved.cols[id] !== undefined) el.scrollTop = saved.cols[id]
  })
}

function shouldShowOnboarding(): boolean {
  if (state.onboardingDismissed) return false
  const snap = state.snapshot
  if (!snap) return false
  return snap.missions.length === 0 || snap.conventions.length === 0
}

function readConventionsFromDom(): RepoConvention[] {
  const rows = document.querySelectorAll<HTMLElement>('[data-conv-row]')
  const result: RepoConvention[] = []
  rows.forEach((row) => {
    const repoName = (row.querySelector('.mb-conv-repo') as HTMLInputElement | null)?.value ?? ''
    const baseBranch = (row.querySelector('.mb-conv-base') as HTMLInputElement | null)?.value ?? ''
    const branchTemplate =
      (row.querySelector('.mb-conv-tpl') as HTMLInputElement | null)?.value ?? ''
    result.push({
      repoName,
      baseBranch,
      branchTemplate
    })
  })
  return result
}

function openConventionsModal(): void {
  state.conventionsDraft = (state.snapshot?.conventions ?? []).map((c) => ({ ...c }))
  state.showConventionsModal = true
  state.showNewMissionModal = false
  state.showHelpModal = false
  renderModal()
}

function openNewMissionModal(): void {
  state.showNewMissionModal = true
  state.showConventionsModal = false
  state.showHelpModal = false
  renderModal()
  const keyInput = document.getElementById('mb-nm-key') as HTMLInputElement | null
  keyInput?.focus()
}

function openHelpModal(): void {
  state.showHelpModal = true
  state.showConventionsModal = false
  state.showNewMissionModal = false
  renderModal()
}

function focusMissionCard(key: string, options?: { openNewSession?: boolean }): void {
  const normalized = key.trim()
  if (!normalized || !state.snapshot) return
  const exists = state.snapshot.missions.find((m) => m.key === normalized)
  if (!exists) return
  // Reset filter/search if the target mission would otherwise be hidden
  if (!matchesFilters(exists)) {
    state.filter = 'all'
    state.search = ''
    const searchEl = document.getElementById('mb-search') as HTMLInputElement | null
    if (searchEl) searchEl.value = ''
    savePrefs()
    renderTopbar()
  }
  if (state.selectedKey !== exists.key) {
    state.noteDraft = null
  }
  state.selectedKey = exists.key
  if (options?.openNewSession) {
    state.drawerTab = 'sessions'
    state.newSessionFormKey = exists.key
  }
  renderBoard()
  renderDrawer()
  if (options?.openNewSession) {
    const wtSel = document.getElementById('mb-ns-wt') as HTMLSelectElement | null
    wtSel?.focus()
  }
  const cardEl = document.querySelector<HTMLElement>(
    `.mb-card[data-select-card="${CSS.escape(exists.key)}"]`
  )
  cardEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
}

async function loadSnapshot(
  force = false,
  silent = false,
  options?: { manualFeedback?: boolean }
): Promise<void> {
  const prevSnap = state.snapshot
  if (!silent) {
    state.loading = !state.snapshot
    state.refreshing = true
    state.error = null
    renderTopbar()
    renderWarnbar()
  }
  let nextSnap: BoardSnapshot | null = null
  try {
    const snap = await orca.plugin.request('board.getSnapshot', { force })
    if (!state.snapshot || snap.generatedAt >= state.snapshot.generatedAt) {
      state.snapshot = snap
      nextSnap = snap
    } else {
      nextSnap = state.snapshot
    }
    state.hasPendingUpdate = false
    state.pendingUpdateSummary = null
    if (snap.focusMissionKey) {
      if (state.selectedKey !== snap.focusMissionKey) {
        state.noteDraft = null
      }
      state.selectedKey = snap.focusMissionKey
      if (snap.focusOpenNewSession) {
        state.drawerTab = 'sessions'
        state.newSessionFormKey = snap.focusMissionKey
      }
    }
  } catch (err) {
    if (!silent) {
      state.error = err instanceof Error ? err.message : String(err)
      if (options?.manualFeedback) {
        const locale = getLocale()
        showToast(
          pickText(locale, `刷新失败：${state.error}`, `Refresh failed: ${state.error}`),
          'err'
        )
      }
    }
  } finally {
    state.loading = false
    if (!silent) {
      state.refreshing = false
    }
    renderTopbar()
    renderWarnbar()
    renderOnboarding()
    renderClosedMatches()
    renderBoard()
    // Never clobber an active form or dirty note draft in the drawer during silent background updates
    if (!silent || !isDrawerFormActive()) {
      const selected = getSelectedCard()
      if (selected && (!state.noteDraft || !state.noteDraft.dirty)) {
        state.noteDraft = createNoteDraftFromCard(selected)
      }
      renderDrawer()
    }
    if (options?.manualFeedback && nextSnap) {
      const locale = nextSnap.locale
      const summary = prevSnap ? summarizeManualRefreshChanges(prevSnap, nextSnap, locale) : null
      if (summary) {
        showToast(t(locale, 'topbar.refreshUpdated', { summary }))
      } else {
        showToast(t(locale, 'topbar.refreshUpToDate'))
      }
    }
  }
}

function injectStyles(): void {
  const style = document.createElement('style')
  style.textContent = `
    :root {
      --mb-todo: #788296;
      --mb-doing: #3b82f6;
      --mb-waiting: #d97706;
      --mb-testing: #0891b2;
      --mb-cleanup: #dc2626;
      --mb-live-fg: #22c55e;
      --mb-live-bg: rgba(22, 163, 74, 0.14);
      --mb-live-border: rgba(22, 163, 74, 0.45);
      --mb-wait-fg: #f59e0b;
      --mb-wait-bg: rgba(217, 119, 6, 0.14);
      --mb-wait-border: rgba(217, 119, 6, 0.45);
      --mb-open-fg: #60a5fa;
      --mb-open-bg: rgba(59, 130, 246, 0.14);
      --mb-open-border: rgba(59, 130, 246, 0.45);
      --mb-danger-fg: #ef4444;
      --mb-danger-bg: rgba(220, 38, 38, 0.14);
      --mb-danger-border: rgba(220, 38, 38, 0.5);
    }
    html.light {
      --mb-live-fg: #15803d;
      --mb-live-bg: rgba(22, 163, 74, 0.1);
      --mb-live-border: rgba(21, 128, 61, 0.35);
      --mb-wait-fg: #b45309;
      --mb-wait-bg: rgba(217, 119, 6, 0.1);
      --mb-wait-border: rgba(180, 83, 9, 0.35);
      --mb-open-fg: #1d4ed8;
      --mb-open-bg: rgba(37, 99, 235, 0.1);
      --mb-open-border: rgba(29, 78, 216, 0.35);
      --mb-danger-fg: #b91c1c;
      --mb-danger-bg: rgba(220, 38, 38, 0.1);
      --mb-danger-border: rgba(185, 28, 28, 0.38);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--orca-background, #111318);
      color: var(--orca-foreground, #e5e7eb);
      font-family: var(--orca-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: 13px;
      line-height: 1.45;
      overflow: hidden;
    }
    button, input, select, textarea {
      font: inherit;
      color: inherit;
    }
    .mb-shell {
      display: flex;
      flex-direction: column;
      height: 100vh;
      width: 100%;
    }
    .mb-topbar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 16px;
      border-bottom: 1px solid var(--orca-border, rgba(255,255,255,0.1));
      background: var(--orca-card, #161922);
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .mb-brand {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-right: 4px;
      flex-wrap: wrap;
    }
    .mb-brand-title {
      font-weight: 600;
      font-size: 14px;
      letter-spacing: -0.01em;
    }
    .mb-brand-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--orca-muted-foreground, #9ca3af);
      font-variant-numeric: tabular-nums;
    }
    .mb-search {
      flex: 1;
      min-width: 190px;
      max-width: 340px;
      padding: 5px 10px;
      border-radius: var(--orca-radius, 6px);
      border: 1px solid var(--orca-input, var(--orca-border));
      background: var(--orca-background);
      outline: none;
    }
    .mb-search:focus {
      border-color: var(--orca-ring, #3b82f6);
    }
    .mb-filters {
      display: flex;
      gap: 4px;
      background: var(--orca-background);
      padding: 2px;
      border-radius: 7px;
      border: 1px solid var(--orca-border);
    }
    .mb-filter-btn {
      border: none;
      background: transparent;
      padding: 4px 9px;
      border-radius: 5px;
      cursor: pointer;
      color: var(--orca-muted-foreground);
      font-size: 12px;
    }
    .mb-filter-btn.active {
      background: var(--orca-accent, rgba(59,130,246,0.18));
      color: var(--orca-accent-foreground, var(--orca-foreground));
      font-weight: 500;
    }
    .mb-actions {
      display: flex;
      gap: 6px;
      margin-left: auto;
      align-items: center;
    }
    .mb-btn {
      border: 1px solid var(--orca-border);
      background: var(--orca-secondary, transparent);
      color: var(--orca-secondary-foreground, var(--orca-foreground));
      padding: 5px 10px;
      border-radius: var(--orca-radius, 6px);
      cursor: pointer;
      font-size: 12px;
      white-space: nowrap;
    }
    .mb-btn:hover { background: var(--orca-accent); }
    .mb-btn.primary {
      background: var(--orca-primary, #2563eb);
      color: var(--orca-primary-foreground, #ffffff);
      border-color: transparent;
    }
    .mb-btn.primary:hover { filter: brightness(1.08); }
    .mb-btn.warn {
      border-color: var(--mb-wait-border);
      color: var(--mb-wait-fg);
      background: var(--mb-wait-bg);
    }
    .mb-btn.has-update {
      border-color: var(--mb-open-border);
      background: var(--mb-open-bg);
      color: var(--orca-foreground);
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .mb-update-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--mb-open-fg);
      flex-shrink: 0;
    }
    .mb-btn.danger {
      border-color: var(--mb-danger-border);
      color: var(--mb-danger-fg);
    }
    .mb-btn.sm { padding: 3px 8px; font-size: 11px; }
    .mb-btn.icon {
      width: 28px;
      height: 28px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 600;
    }
    .mb-btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .mb-warnbar {
      padding: 6px 16px;
      background: var(--mb-wait-bg);
      border-bottom: 1px solid var(--mb-wait-border);
      font-size: 12px;
      color: var(--mb-wait-fg);
      flex-shrink: 0;
    }
    .mb-onboarding {
      padding: 10px 16px;
      background: var(--orca-card);
      border-bottom: 1px solid var(--orca-border);
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex-shrink: 0;
    }
    .mb-onboarding-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .mb-onboarding-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--orca-foreground);
    }
    .mb-onboarding-steps {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 900px) {
      .mb-onboarding-steps {
        grid-template-columns: 1fr;
      }
    }
    .mb-onboarding-step {
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .mb-onboarding-step-title {
      font-size: 12px;
      font-weight: 600;
    }
    .mb-onboarding-step-desc {
      font-size: 11.5px;
      color: var(--orca-muted-foreground);
      line-height: 1.45;
    }
    .mb-onboarding-step-act {
      margin-top: 2px;
      display: flex;
      gap: 6px;
    }
    .mb-closed-bar {
      padding: 8px 16px;
      background: var(--orca-card);
      border-bottom: 1px solid var(--mb-wait-border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      flex-shrink: 0;
    }
    .mb-closed-head {
      font-size: 11.5px;
      color: var(--mb-wait-fg);
      font-weight: 500;
    }
    .mb-closed-list {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .mb-closed-item {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      font-size: 11.5px;
      max-width: 100%;
    }
    .mb-closed-summary {
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--orca-muted-foreground);
    }

    .mb-main {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow: hidden;
      position: relative;
    }
    .mb-board {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(5, minmax(270px, 1fr));
      gap: 12px;
      padding: 14px 16px;
      overflow-x: auto;
      overflow-y: hidden;
      align-items: start;
    }
    .mb-col {
      display: flex;
      flex-direction: column;
      max-height: 100%;
      background: var(--orca-muted, rgba(255,255,255,0.03));
      border: 1px solid var(--orca-border);
      border-radius: 8px;
      overflow: hidden;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }
    .mb-col.drag-over {
      border-color: var(--orca-primary, #3b82f6);
      box-shadow: inset 0 0 0 1px var(--orca-primary, #3b82f6);
    }
    .mb-col-head {
      padding: 10px 12px 8px;
      border-top: 2px solid var(--col-accent);
      border-bottom: 1px solid var(--orca-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: var(--orca-card);
      flex-shrink: 0;
    }
    .mb-col-title {
      font-weight: 600;
      font-size: 13px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .mb-col-count {
      font-size: 11px;
      font-family: var(--orca-font-mono, monospace);
      padding: 1px 6px;
      border-radius: 99px;
      background: var(--orca-background);
      color: var(--orca-muted-foreground);
      border: 1px solid var(--orca-border);
    }
    .mb-col-hint {
      font-size: 11px;
      color: var(--orca-muted-foreground);
      padding: 4px 12px 6px;
      border-bottom: 1px solid var(--orca-border);
      background: var(--orca-card);
      flex-shrink: 0;
    }
    .mb-col-body {
      padding: 8px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 90px;
    }
    .mb-empty {
      padding: 20px 10px;
      text-align: center;
      color: var(--orca-muted-foreground);
      font-size: 12px;
    }

    .mb-card {
      background: var(--orca-card);
      color: var(--orca-card-foreground, var(--orca-foreground));
      border: 1px solid var(--orca-border);
      border-radius: 7px;
      padding: 10px 11px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 7px;
      transition: opacity 120ms ease, border-color 120ms ease;
    }
    .mb-card:hover {
      border-color: var(--orca-ring, #3b82f6);
    }
    .mb-card.selected {
      border-color: var(--orca-primary, #3b82f6);
      box-shadow: 0 0 0 1px var(--orca-primary, #3b82f6);
    }
    .mb-card.dragging {
      opacity: 0.45;
    }
    .mb-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .mb-key {
      font-family: var(--orca-font-mono, monospace);
      font-size: 11px;
      font-weight: 600;
      color: var(--orca-foreground);
      letter-spacing: 0.01em;
    }
    .mb-badges {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .mb-badge {
      font-size: 10px;
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid var(--orca-border);
      color: var(--orca-muted-foreground);
      background: var(--orca-background);
    }
    .mb-badge.live {
      border-color: var(--mb-live-border);
      color: var(--mb-live-fg);
      background: var(--mb-live-bg);
    }
    .mb-badge.wait {
      border-color: var(--mb-wait-border);
      color: var(--mb-wait-fg);
      background: var(--mb-wait-bg);
    }
    .mb-badge.open {
      border-color: var(--mb-open-border);
      color: var(--mb-open-fg);
      background: var(--mb-open-bg);
    }
    .mb-badge.zombie {
      border-color: var(--mb-danger-border);
      color: var(--mb-danger-fg);
      background: var(--mb-danger-bg);
    }
    .mb-badge-btn {
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-weight: 500;
    }
    .mb-badge-btn:hover {
      filter: brightness(1.12);
      text-decoration: underline;
    }
    .mb-card-title {
      font-size: 13px;
      font-weight: 500;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .mb-wt-list {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .mb-wt-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 100%;
      padding: 2px 7px;
      border-radius: 5px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      font-size: 11px;
      font-family: var(--orca-font-mono, monospace);
      cursor: pointer;
      color: var(--orca-foreground);
    }
    .mb-wt-chip:hover {
      border-color: var(--orca-primary, #3b82f6);
      background: var(--orca-accent);
    }
    .mb-wt-chip span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 185px;
    }
    .mb-progress {
      font-size: 11.5px;
      color: var(--orca-muted-foreground);
      padding-left: 7px;
      border-left: 2px solid var(--orca-border);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .mb-progress.waiting {
      border-left-color: var(--mb-waiting);
      color: var(--orca-foreground);
    }
    .mb-card-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11px;
      color: var(--orca-muted-foreground);
      padding-top: 2px;
    }
    .mb-card-foot-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    #mb-drawer-host {
      display: contents;
    }
    .mb-drawer {
      width: 470px;
      max-width: 48vw;
      height: 100%;
      border-left: 1px solid var(--orca-border);
      background: var(--orca-card);
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
    }
    .mb-drawer-head {
      padding: 12px 16px;
      border-bottom: 1px solid var(--orca-border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .mb-drawer-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }
    .mb-drawer-top-left {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
      flex: 1;
    }
    .mb-drawer-top .mb-key {
      white-space: nowrap;
      flex-shrink: 0;
    }
    .mb-drawer-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .mb-drawer-links {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .mb-drawer-tabs {
      display: flex;
      gap: 4px;
      padding: 8px 16px 0;
      border-bottom: 1px solid var(--orca-border);
    }
    .mb-tab {
      border: none;
      background: transparent;
      padding: 6px 10px;
      font-size: 12px;
      color: var(--orca-muted-foreground);
      cursor: pointer;
      border-bottom: 2px solid transparent;
    }
    .mb-tab.active {
      color: var(--orca-foreground);
      font-weight: 600;
      border-bottom-color: var(--orca-primary, #3b82f6);
    }
    .mb-drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .mb-section-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--orca-muted-foreground);
      margin: 0 0 6px;
    }
    .mb-row-card {
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      border-radius: 6px;
      padding: 9px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .mb-row-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .mb-mono {
      font-family: var(--orca-font-mono, monospace);
      font-size: 11.5px;
    }
    .mb-muted {
      color: var(--orca-muted-foreground);
      font-size: 11.5px;
    }
    .mb-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      border-radius: 6px;
      padding: 10px;
    }
    .mb-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .mb-field label {
      font-size: 11px;
      color: var(--orca-muted-foreground);
    }
    .mb-field input, .mb-field select, .mb-field textarea {
      width: 100%;
      padding: 5px 8px;
      border-radius: 5px;
      border: 1px solid var(--orca-input, var(--orca-border));
      background: var(--orca-card);
      outline: none;
    }
    .mb-field textarea { resize: vertical; min-height: 54px; }
    .mb-autosize {
      field-sizing: content;
      width: 100%;
      height: auto;
      min-block-size: 4lh;
      max-block-size: 16lh;
    }
    .mb-autosize-sm {
      field-sizing: content;
      width: 100%;
      height: auto;
      min-block-size: 3lh;
      max-block-size: 14lh;
    }
    .mb-prompt-title-input {
      flex: 1;
      min-width: 110px;
      padding: 3px 7px;
      border-radius: 5px;
      border: 1px solid var(--orca-input, var(--orca-border));
      background: var(--orca-card);
      font-size: 12px;
      font-weight: 500;
      outline: none;
    }
    .mb-prompt-title-input:focus {
      border-color: var(--orca-ring, #3b82f6);
    }
    .mb-details {
      border: 1px solid var(--orca-border);
      border-radius: 6px;
      background: var(--orca-background);
      overflow: hidden;
    }
    .mb-details-summary {
      list-style: none;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      user-select: none;
    }
    .mb-details-summary::-webkit-details-marker { display: none; }
    .mb-details-summary::before {
      content: "▸";
      display: inline-block;
      font-size: 11px;
      color: var(--orca-muted-foreground);
      transform: rotate(0deg);
    }
    .mb-details[open] > .mb-details-summary::before {
      transform: rotate(90deg);
    }
    @media (prefers-reduced-motion: no-preference) {
      .mb-details-summary::before {
        transition: transform 0.18s ease;
      }
      .mb-details::details-content {
        transition: block-size, content-visibility, display;
        transition-duration: 0.2s;
        transition-timing-function: ease-in-out;
        transition-behavior: allow-discrete;
      }
    }
    .mb-details::details-content {
      interpolate-size: allow-keywords;
      overflow: clip;
      contain: layout;
    }
    .mb-details:not([open])::details-content {
      block-size: 0;
    }
    .mb-details-body {
      padding: 0 10px 10px;
    }
    .mb-grid2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .mb-pre {
      margin: 0;
      padding: 8px;
      border-radius: 5px;
      background: var(--orca-card);
      border: 1px solid var(--orca-border);
      font-family: var(--orca-font-mono, monospace);
      font-size: 11.5px;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 180px;
      overflow-y: auto;
    }
    .mb-modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.52);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 40;
      padding: 20px;
    }
    .mb-modal {
      width: 640px;
      max-width: 94vw;
      max-height: 85vh;
      background: var(--orca-popover, var(--orca-card));
      color: var(--orca-popover-foreground, var(--orca-foreground));
      border: 1px solid var(--orca-border);
      border-radius: 9px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .mb-modal-head {
      padding: 12px 16px;
      border-bottom: 1px solid var(--orca-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 600;
    }
    .mb-modal-body {
      padding: 14px 16px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .mb-modal-foot {
      padding: 10px 16px;
      border-top: 1px solid var(--orca-border);
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    .mb-hint-box {
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      font-size: 11.5px;
      color: var(--orca-muted-foreground);
      line-height: 1.5;
    }
    .mb-kbd-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 6px 8px;
      border-radius: 6px;
      border: 1px solid var(--orca-border);
      background: var(--orca-background);
      font-size: 12px;
    }
    .mb-kbd {
      font-family: var(--orca-font-mono, monospace);
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--orca-border);
      background: var(--orca-card);
      color: var(--orca-foreground);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .mb-tip-list {
      margin: 0;
      padding-left: 18px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 12px;
      color: var(--orca-foreground);
      line-height: 1.5;
    }
    .mb-toast {
      position: fixed;
      right: 18px;
      bottom: 18px;
      max-width: 460px;
      padding: 8px 14px;
      border-radius: 7px;
      font-size: 12px;
      z-index: 60;
      border: 1px solid var(--orca-border);
      background: var(--orca-popover, var(--orca-card));
      color: var(--orca-popover-foreground, var(--orca-foreground));
      box-shadow: 0 6px 24px rgba(0,0,0,0.3);
    }
    .mb-toast.err {
      border-color: var(--mb-danger-border);
      color: var(--mb-danger-fg);
    }
    .mb-hidden { display: none !important; }
  `
  document.head.appendChild(style)
}

function renderCardHtml(card: MissionCard): string {
  const locale = getLocale()
  const isSelected = state.selectedKey === card.key
  const wtChips = card.worktrees
    .map((w) => {
      const chipText = w.branch ? `${w.repoName} · ${w.branch}` : w.repoName
      const chipTitle = pickText(locale, `点击切到 ${chipText}`, `Switch to ${chipText}`)
      return `
      <button class="mb-wt-chip" data-open-wt="${esc(w.workspaceListId || w.id)}" title="${esc(chipTitle)}">
        <span>${esc(chipText)}</span>
      </button>`
    })
    .join('')

  const pickOpenAgent = (mode: 'waiting' | 'done' | 'working') => {
    const candidates = card.agents.filter((a) => {
      if (mode === 'waiting') return a.state === 'waiting' || a.state === 'blocked'
      if (mode === 'done') return a.kind !== 'history' && a.state === 'done'
      return a.state === 'working'
    })
    return candidates.find((a) => a.isMainSession) ?? candidates[0] ?? null
  }

  const badges: string[] = []
  if (card.waitingAgentCount > 0) {
    const waiting = pickOpenAgent('waiting')
    if (waiting) {
      const tip = pickText(
        locale,
        `点击直接跳转到待回复会话：${waiting.title} (${waiting.repoName})`,
        `Jump to session awaiting reply: ${waiting.title} (${waiting.repoName})`
      )
      badges.push(
        `<button class="mb-badge wait mb-badge-btn" data-jump-agent="${esc(waiting.sessionId)}" data-agent-wt="${esc(waiting.worktreeId)}" data-agent-kind="${esc(waiting.agent)}" data-term-id="${esc(waiting.terminalId || '')}" data-term-handle="${esc(waiting.terminalHandle || '')}" title="${esc(tip)}">${esc(t(locale, 'badge.waitingReply'))} ${card.waitingAgentCount} ↗</button>`
      )
    }
  }
  if (card.openDoneAgentCount > 0) {
    const openDone = pickOpenAgent('done')
    if (openDone) {
      const hasUnread = card.unreadDoneAgentCount > 0
      const tip = pickText(
        locale,
        `点击直接跳转到已打开的会话：${openDone.title} (${openDone.repoName})`,
        `Jump to open session: ${openDone.title} (${openDone.repoName})`
      )
      const label = hasUnread
        ? `${t(locale, 'badge.unreadDone')} ${card.unreadDoneAgentCount}`
        : `${pickText(locale, '空闲', 'Idle')} ${card.openDoneAgentCount}`
      badges.push(
        `<button class="mb-badge ${hasUnread ? 'open' : ''} mb-badge-btn" data-jump-agent="${esc(openDone.sessionId)}" data-agent-wt="${esc(openDone.worktreeId)}" data-agent-kind="${esc(openDone.agent)}" data-term-id="${esc(openDone.terminalId || '')}" data-term-handle="${esc(openDone.terminalHandle || '')}" title="${esc(tip)}">${esc(label)} ↗</button>`
      )
    }
  }
  if (card.activeAgentCount > 0) {
    const live = pickOpenAgent('working')
    if (live) {
      const tip = pickText(
        locale,
        `点击直接跳转到执行中的会话：${live.title} (${live.repoName})`,
        `Jump to active session: ${live.title} (${live.repoName})`
      )
      badges.push(
        `<button class="mb-badge live mb-badge-btn" data-jump-agent="${esc(live.sessionId)}" data-agent-wt="${esc(live.worktreeId)}" data-agent-kind="${esc(live.agent)}" data-term-id="${esc(live.terminalId || '')}" data-term-handle="${esc(live.terminalHandle || '')}" title="${esc(tip)}">● ${esc(pickText(locale, '执行', 'Working'))} ${card.activeAgentCount} ↗</button>`
      )
    }
  }
  const anyDevelopOnly = card.worktrees.some(
    (w) => !w.isMainWorktree && w.gitState?.mergedToDevelop && !w.gitState?.mergedToMainRef
  )
  if (card.isZombie) {
    if (card.allWorktreesMerged && !card.hasDirtyWorktree) {
      badges.push(
        `<span class="mb-badge live">${esc(pickText(locale, '已合主分支 · 可清理', 'Merged · Safe to clean'))}</span>`
      )
    } else if (card.hasDirtyWorktree) {
      badges.push(
        `<span class="mb-badge zombie">${esc(pickText(locale, '有未提交 · 勿删', 'Uncommitted · Hold'))}</span>`
      )
    } else if (anyDevelopOnly) {
      badges.push(
        `<span class="mb-badge wait">${esc(pickText(locale, '仅合 develop · 勿删', 'Develop only · Hold'))}</span>`
      )
    } else {
      badges.push(
        `<span class="mb-badge wait">${esc(pickText(locale, '未合主分支 · 勿删', 'Unmerged · Hold'))}</span>`
      )
    }
  } else {
    if (card.shippedMarked) {
      badges.push(`<span class="mb-badge live">${esc(t(locale, 'badge.shipped'))}</span>`)
    } else if (card.jiraClosedWorkPending) {
      const pendingLabel =
        card.worktrees.length === 0
          ? pickText(locale, `Jira ${card.issueStatus} · 待开仓`, `Jira ${card.issueStatus} · No WT`)
          : card.allWorktreesMerged && card.hasDirtyWorktree
            ? pickText(
                locale,
                `Jira ${card.issueStatus} · 有未提交`,
                `Jira ${card.issueStatus} · Dirty`
              )
            : card.allWorktreesMerged
              ? pickText(
                  locale,
                  `Jira ${card.issueStatus} · 有未推送`,
                  `Jira ${card.issueStatus} · Unpushed`
                )
              : anyDevelopOnly
                ? pickText(
                    locale,
                    `Jira ${card.issueStatus} · 仅合 develop`,
                    `Jira ${card.issueStatus} · Develop only`
                  )
                : t(locale, 'badge.jiraClosedPending', { status: card.issueStatus })
      const pendingTitle = pickText(
        locale,
        `Jira 已标记为「${card.issueStatus}」，但本地仍有未完成/未合入主干的工作区`,
        `Jira is marked "${card.issueStatus}", but local worktrees are not yet merged to main`
      )
      badges.push(`<span class="mb-badge wait" title="${esc(pendingTitle)}">${esc(pendingLabel)}</span>`)
    } else if (card.allWorktreesMerged && !card.hasDirtyWorktree && card.worktrees.length > 0) {
      badges.push(`<span class="mb-badge live">${esc(t(locale, 'badge.mergedMain'))}</span>`)
    } else if (anyDevelopOnly) {
      badges.push(`<span class="mb-badge wait">${esc(t(locale, 'badge.mergedDevelop'))}</span>`)
    } else if (card.issueStatus) {
      badges.push(`<span class="mb-badge">${esc(card.issueStatus)}</span>`)
    } else if (card.source === 'campaign') {
      badges.push(`<span class="mb-badge">${esc(t(locale, 'badge.customMission'))}</span>`)
    }
  }
  if (card.promptBlocks.length > 0) {
    badges.push(`<span class="mb-badge">Prompt ×${card.promptBlocks.length}</span>`)
  }

  const progressText = card.isZombie
    ? card.zombieReason
    : cleanMarkdownPreview(card.latestProgress, locale, 140)
  const footTime = card.latestMainSessionAt
    ? pickText(
        locale,
        `主会话 ${formatClockTime(card.latestMainSessionAt)}`,
        `Session ${formatClockTime(card.latestMainSessionAt)}`
      )
    : formatRelativeTime(card.updatedAt, locale)
  const defaultAgent = getDefaultAgent()
  const newSessionBtn =
    card.worktrees.length > 0
      ? `<button class="mb-badge open mb-badge-btn" data-card-new-session="${esc(card.key)}" title="${esc(
          card.worktrees.length === 1
            ? pickText(
                locale,
                `用默认 Agent (${defaultAgent}) 在 ${card.worktrees[0].repoName} 新开干净会话`,
                `Start a fresh ${defaultAgent} session in ${card.worktrees[0].repoName}`
              )
            : pickText(
                locale,
                `此任务关联 ${card.worktrees.length} 个工作区，点击选择仓库与 Agent 新开会话`,
                `This mission has ${card.worktrees.length} worktrees; click to pick repo & agent`
              )
        )}">+ ${esc(t(locale, 'drawer.newSession'))}</button>`
      : ''

  const subCount = card.agents.length - card.mainSessionCount
  const footStats = pickText(
    locale,
    `${card.worktrees.length} 仓 · 主会话 ${card.mainSessionCount}${subCount > 0 ? ` (+${subCount}子)` : ''}`,
    `${card.worktrees.length} ${card.worktrees.length === 1 ? 'repo' : 'repos'} · ${card.mainSessionCount} ${card.mainSessionCount === 1 ? 'session' : 'sessions'}${subCount > 0 ? ` (+${subCount})` : ''}`
  )

  return `
    <div class="mb-card ${isSelected ? 'selected' : ''}" draggable="true" data-card-key="${esc(card.key)}" data-select-card="${esc(card.key)}">
      <div class="mb-card-top">
        <span class="mb-key">${esc(card.key)}</span>
        <div class="mb-badges">${badges.join('')}</div>
      </div>
      <div class="mb-card-title">${esc(card.title)}</div>
      ${wtChips ? `<div class="mb-wt-list">${wtChips}</div>` : ''}
      ${
        progressText
          ? `<div class="mb-progress ${card.column === 'waiting' ? 'waiting' : ''}">${esc(progressText)}</div>`
          : ''
      }
      <div class="mb-card-foot">
        <span>${esc(footStats)}</span>
        <span class="mb-card-foot-right">
          <span class="mb-mono" style="font-size:10.5px;">${esc(footTime)}</span>
          ${newSessionBtn}
        </span>
      </div>
    </div>
  `
}

function renderDrawerHtml(card: MissionCard, snap: BoardSnapshot): string {
  const locale = getLocale()
  const columns = getColumnsMeta(locale)
  const defaultAgent = getDefaultAgent()
  const agentOptions = getAgentOptions()
  const columnOptions = columns
    .map(
      (c) =>
        `<option value="${c.id}" ${card.column === c.id ? 'selected' : ''}>${esc(c.label)}</option>`
    )
    .join('')

  const repoOptions = snap.repos
    .map(
      (r) =>
        `<option value="${esc(r.id)}" data-name="${esc(r.name)}" data-base="${esc(r.defaultBaseBranch)}" data-tpl="${esc(r.branchTemplate)}">${esc(r.name)} (base: ${esc(r.defaultBaseBranch)})</option>`
    )
    .join('')

  const agentOpts = agentOptions
    .map((a) => `<option value="${esc(a)}" ${a === defaultAgent ? 'selected' : ''}>${esc(a)}</option>`)
    .join('')

  const firstRepo = snap.repos[0]
  const defaultBranchPreview = firstRepo
    ? renderTemplatePreview(firstRepo.branchTemplate, card.key)
    : card.key

  let tabContent = ''

  if (state.drawerTab === 'worktrees') {
    const wtRows =
      card.worktrees.length === 0
        ? `<div class="mb-muted">${esc(
            pickText(
              locale,
              '当前尚未关联任何 worktree，可在下方按仓库规范一键创建。',
              'No linked worktrees yet. Use the form below to create one from your repo conventions.'
            )
          )}</div>`
        : card.worktrees
            .map((w) => {
              const gs = w.gitState
              const gitBadges: string[] = []
              let cleanBtnLabel = t(locale, 'badge.unmergedMain')
              let canSafeClean = false
              if (gs?.checked) {
                if (gs.mergedToMainRef) {
                  gitBadges.push(
                    `<button class="mb-badge live mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击查看提交与合入详情', 'Click to inspect commits & merge status')
                    )}">${esc(
                      pickText(
                        locale,
                        `已合入主分支 ${gs.mergedToMainRef}`,
                        `Merged into ${gs.mergedToMainRef}`
                      )
                    )}</button>`
                  )
                  if (gs.dirtyCount === 0 && gs.unpushedCount === 0) {
                    canSafeClean = true
                    cleanBtnLabel = t(locale, 'drawer.cleanWorktree')
                  } else {
                    cleanBtnLabel =
                      gs.dirtyCount > 0
                        ? pickText(locale, '有未提交', 'Uncommitted')
                        : pickText(locale, '有未推送', 'Unpushed')
                  }
                } else if (gs.noOwnCommitsBaseRef) {
                  const behindText =
                    gs.behindMainCount > 0
                      ? pickText(
                          locale,
                          `，落后 ${gs.behindMainCount} 提交`,
                          `, ${gs.behindMainCount} behind`
                        )
                      : ''
                  gitBadges.push(
                    `<button class="mb-badge mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击查看详情', 'Click to view details')
                    )}">${esc(
                      pickText(
                        locale,
                        `尚无新提交（基于 ${gs.noOwnCommitsBaseRef}${behindText}）`,
                        `No new commits (from ${gs.noOwnCommitsBaseRef}${behindText})`
                      )
                    )}</button>`
                  )
                  if (gs.dirtyCount === 0) {
                    canSafeClean = true
                    cleanBtnLabel = pickText(locale, '清理空工作区', 'Clean Empty')
                  } else {
                    cleanBtnLabel = pickText(locale, '有未提交', 'Uncommitted')
                  }
                } else {
                  gitBadges.push(
                    `<button class="mb-badge wait mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(
                        locale,
                        '点击查看尚未合入主分支的 commit 列表',
                        'Click to inspect commits not yet merged to main'
                      )
                    )}">${esc(t(locale, 'badge.unmergedMain'))} ▾</button>`
                  )
                  cleanBtnLabel =
                    gs.dirtyCount > 0
                      ? pickText(locale, '有未提交', 'Uncommitted')
                      : t(locale, 'badge.unmergedMain')
                }
                if (gs.mergedToDevelop) {
                  gitBadges.push(
                    `<button class="mb-badge ${gs.mergedToMainRef ? '' : 'wait'} mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击查看 develop 合入记录', 'Click to view develop merge info')
                    )}">${esc(t(locale, 'badge.mergedDevelop'))}</button>`
                  )
                }
                if (gs.dirtyCount > 0) {
                  gitBadges.push(
                    `<button class="mb-badge zombie mb-badge-btn" data-open-changes="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击在 Orca 打开未提交文件的 Diff', 'Open uncommitted diffs in Orca')
                    )}">${esc(t(locale, 'badge.dirtyCount', { count: gs.dirtyCount }))} ↗</button>`
                  )
                } else {
                  gitBadges.push(
                    `<button class="mb-badge mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击查看当前 Git 改动与提交详情', 'Inspect Git changes & commits')
                    )}">${esc(pickText(locale, '工作区干净', 'Clean'))}</button>`
                  )
                }
                if (gs.unpushedCount > 0) {
                  gitBadges.push(
                    `<button class="mb-badge wait mb-badge-btn" data-git-detail="${esc(w.id)}" title="${esc(
                      pickText(locale, '点击查看未推送的 commit', 'Inspect unpushed commits')
                    )}">${esc(t(locale, 'badge.unpushedCount', { count: gs.unpushedCount }))}</button>`
                  )
                }
              } else {
                cleanBtnLabel = pickText(locale, '检查 Git', 'Check Git')
              }
              const detail = state.expandedGitWtId === w.id ? state.gitDetailByWt[w.id] : null
              const isLoadingDetail =
                state.expandedGitWtId === w.id && state.gitDetailLoadingWtId === w.id
              const gitDetailHtml =
                state.expandedGitWtId === w.id
                  ? isLoadingDetail
                    ? `<div class="mb-muted" style="padding-top:4px;">${esc(t(locale, 'panel.gitLoading'))}</div>`
                    : detail
                      ? `<div style="border-top:1px solid var(--orca-border);padding-top:8px;margin-top:4px;display:flex;flex-direction:column;gap:6px;">
                          ${
                            detail.dirtyFiles.length > 0
                              ? `<div style="display:flex;flex-direction:column;gap:4px;">
                                  <div class="mb-row-line">
                                    <span style="font-size:11.5px;font-weight:600;color:var(--mb-danger-fg);">${esc(t(locale, 'panel.gitDirtyFiles', { count: detail.dirtyFiles.length }))}</span>
                                    <button class="mb-btn sm primary" data-open-changes="${esc(w.id)}">${esc(t(locale, 'drawer.openAllDiffs'))}</button>
                                  </div>
                                  ${detail.dirtyFiles
                                    .slice(0, 15)
                                    .map(
                                      (f) =>
                                        `<button class="mb-wt-chip" data-open-file-diff="${esc(w.id)}" data-file-path="${esc(f.path)}" title="${esc(
                                          pickText(locale, '点击在 Orca 打开该文件 Diff', 'Open diff for this file in Orca')
                                        )}"><span>[${esc(f.status)}] ${esc(f.path)}</span></button>`
                                    )
                                    .join('')}
                                </div>`
                              : `<div class="mb-muted">${esc(
                                  pickText(locale, '工作区无未提交改动。', 'No uncommitted changes.')
                                )}</div>`
                          }
                          ${
                            detail.unpushedCommits.length > 0
                              ? `<div style="display:flex;flex-direction:column;gap:3px;padding-top:4px;">
                                  <span style="font-size:11.5px;font-weight:600;">${esc(t(locale, 'panel.gitUnpushedCommits', { count: detail.unpushedCommits.length }))}</span>
                                  ${detail.unpushedCommits
                                    .slice(0, 10)
                                    .map(
                                      (c) =>
                                        `<div class="mb-mono mb-muted" style="font-size:11px;">${esc(c.sha)} ${esc(c.subject)}</div>`
                                    )
                                    .join('')}
                                </div>`
                              : ''
                          }
                          <div class="mb-row-line" style="padding-top:2px;">
                            <span style="font-size:11.5px;font-weight:600;">${esc(t(locale, 'panel.gitUnmergedCommits', { mainRef: detail.mainRef, count: detail.unmergedCommits.length }))}</span>
                          </div>
                          ${
                            detail.unmergedCommits.length > 0
                              ? detail.unmergedCommits
                                  .slice(0, 10)
                                  .map(
                                    (c) =>
                                      `<div class="mb-mono mb-muted" style="font-size:11px;">${esc(c.sha)} (${esc(c.date)}) ${esc(c.subject)}</div>`
                                  )
                                  .join('')
                              : `<div class="mb-muted">${esc(t(locale, 'panel.gitNoUnmergedCommits', { mainRef: detail.mainRef }))}</div>`
                          }
                          ${
                            detail.developMergeLine
                              ? `<div class="mb-mono mb-muted" style="font-size:11px;">${esc(t(locale, 'panel.gitDevelopMerge', { line: detail.developMergeLine }))}</div>`
                              : ''
                          }
                        </div>`
                      : ''
                  : ''
              const isConfirmingClean = canSafeClean && state.confirmCleanWtId === w.id
              return `
          <div class="mb-row-card">
            <div class="mb-row-line">
              <strong class="mb-mono">${esc(w.repoName)}</strong>
              <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
                <button class="mb-btn sm primary" data-open-wt="${esc(w.workspaceListId || w.id)}">${esc(
                  pickText(locale, '打开工作区', 'Open')
                )}</button>
                <button class="mb-btn sm" data-new-session-wt="${esc(w.workspaceListId || w.id)}" data-mission-key="${esc(card.key)}" data-wt-repo="${esc(w.repoName)}" title="${esc(
                  pickText(
                    locale,
                    `用默认 Agent (${defaultAgent}) 在 ${w.repoName} 新开干净会话`,
                    `Start a fresh ${defaultAgent} session in ${w.repoName}`
                  )
                )}">+ ${esc(t(locale, 'drawer.newSession'))}</button>
                <button class="mb-btn sm" data-git-detail="${esc(w.id)}" title="${esc(
                  pickText(locale, '展开实时 Git 改动文件与提交详情', 'Inspect live Git changes & commits')
                )}">${esc(
                  gs?.checked && gs.dirtyCount > 0
                    ? pickText(locale, `查看改动 (${gs.dirtyCount})`, `Changes (${gs.dirtyCount})`)
                    : pickText(locale, '查看改动', 'Inspect Git')
                )}</button>
                ${
                  !w.isMainWorktree && canSafeClean
                    ? `<button class="mb-btn sm danger" data-clean-wt="${esc(w.id)}" title="${esc(
                        isConfirmingClean
                          ? pickText(locale, '再次点击将真正移除此工作区', 'Click again to remove this worktree')
                          : pickText(locale, '点击后需再次确认才会移除', 'Requires second click to confirm removal')
                      )}">${esc(isConfirmingClean ? t(locale, 'drawer.confirmCleanWorktree') : cleanBtnLabel)}</button>`
                    : ''
                }
              </div>
            </div>
            <div class="mb-mono mb-muted">${esc(
              pickText(
                locale,
                `分支：${w.branch} · 状态：${w.workspaceStatus}`,
                `Branch: ${w.branch} · Status: ${w.workspaceStatus}`
              )
            )}</div>
            ${gitBadges.length > 0 ? `<div class="mb-badges">${gitBadges.join('')}</div>` : ''}
            ${(() => {
              const wtAgents = card.agents.filter(
                (a) => a.worktreeId === w.id && a.kind !== 'history' && a.isMainSession
              )
              const terms = w.plainTerminals ?? []
              if (wtAgents.length === 0 && terms.length === 0) return ''
              const agentBtns = wtAgents
                .map((a) => {
                  const cls =
                    a.state === 'working'
                      ? 'live'
                      : a.state === 'waiting' || a.state === 'blocked'
                        ? 'wait'
                        : 'open'
                  const tip = pickText(locale, `定位 Agent 会话：${a.title}`, `Focus agent session: ${a.title}`)
                  return `<button class="mb-badge ${cls} mb-badge-btn" data-jump-agent="${esc(a.sessionId)}" data-agent-wt="${esc(a.worktreeId)}" data-agent-kind="${esc(a.agent)}" data-term-id="${esc(a.terminalId || '')}" data-term-handle="${esc(a.terminalHandle || '')}" title="${esc(tip)}">Agent: ${esc(a.agent)} ↗</button>`
                })
                .join('')
              const termBtns = terms
                .map((term) => {
                  const tip = pickText(
                    locale,
                    `点击切到该工作区里开着的普通终端：${term.title}`,
                    `Focus shell terminal in this worktree: ${term.title}`
                  )
                  return `<button class="mb-badge mb-badge-btn" data-jump-agent="" data-agent-wt="${esc(w.workspaceListId || w.id)}" data-term-id="${esc(term.terminalId || '')}" data-term-handle="${esc(term.handle)}" title="${esc(tip)}">${esc(t(locale, 'drawer.plainTerminal', { title: term.title }))} ↗</button>`
                })
                .join('')
              return `<div class="mb-badges">${agentBtns}${termBtns}</div>`
            })()}
            <div class="mb-muted" style="word-break:break-all;">${esc(w.path)}</div>
            ${w.comment ? `<div class="mb-muted">${esc(pickText(locale, `备注：${w.comment}`, `Note: ${w.comment}`))}</div>` : ''}
            ${gitDetailHtml}
          </div>`
            })
            .join('')

    const orphanLinkBox =
      card.source === 'orphan' && card.worktrees[0]
        ? `
        <div class="mb-form">
          <div class="mb-section-title">${esc(t(locale, 'drawer.linkWorktree'))}</div>
          <div style="display:flex;gap:6px;">
            <input id="mb-link-key" placeholder="${esc(t(locale, 'drawer.linkPlaceholder'))}" />
            <button class="mb-btn primary" id="mb-link-submit" data-wt="${esc(card.worktrees[0].id)}">${esc(t(locale, 'panel.quickLinkAction'))}</button>
          </div>
        </div>`
        : ''

    const firstPrompt = card.promptBlocks[0]?.content ?? ''

    tabContent = `
      <div>
        <div class="mb-section-title">${esc(
          pickText(locale, `关联工作区 (${card.worktrees.length})`, `Linked Worktrees (${card.worktrees.length})`)
        )}</div>
        <div style="display:flex;flex-direction:column;gap:8px;">${wtRows}</div>
      </div>
      ${orphanLinkBox}
      <form class="mb-form" id="mb-add-wt-form">
        <div class="mb-section-title">${esc(
          pickText(locale, '按仓库规范新增 Worktree', 'Add Worktree via Repo Conventions')
        )}</div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.worktree.repo'))}</label>
          <select id="mb-wt-repo">${repoOptions}</select>
        </div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>${esc(t(locale, 'form.worktree.baseBranch'))}</label>
            <input id="mb-wt-base" value="${esc(firstRepo?.defaultBaseBranch || 'main')}" />
          </div>
          <div class="mb-field">
            <label>${esc(t(locale, 'form.worktree.branch'))}</label>
            <input id="mb-wt-branch" value="${esc(defaultBranchPreview)}" />
          </div>
        </div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.worktree.name'))}</label>
          <input id="mb-wt-name" value="${esc(card.key)}" />
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
          <input type="checkbox" id="mb-wt-launch-agent" />
          ${esc(t(locale, 'form.worktree.launchAgent'))}
        </label>
        <div id="mb-wt-agent-opts" class="mb-hidden" style="display:flex;flex-direction:column;gap:8px;">
          <div class="mb-field">
            <label>${esc(t(locale, 'form.worktree.agent'))}</label>
            <select id="mb-wt-agent">${agentOpts}</select>
          </div>
          <div class="mb-field">
            <label>${esc(t(locale, 'form.worktree.prompt'))}</label>
            <textarea id="mb-wt-prompt" placeholder="${esc(
              pickText(locale, '留空则仅打开 Agent 会话', 'Leave blank to open a clean agent session')
            )}">${esc(firstPrompt)}</textarea>
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="mb-btn primary" ${snap.repos.length === 0 ? 'disabled' : ''}>${esc(
            pickText(locale, `创建并绑定到 ${card.key}`, `Create & Link to ${card.key}`)
          )}</button>
        </div>
      </form>
    `
  } else if (state.drawerTab === 'handoff') {
    const h = card.handoff
    const wtSelect = card.worktrees
      .map(
        (w) =>
          `<option value="${esc(w.workspaceListId || w.id)}">${esc(w.repoName)} · ${esc(w.branch)}</option>`
      )
      .join('')

    tabContent = `
      <form class="mb-form" id="mb-park-form">
        <div class="mb-section-title">${esc(
          pickText(locale, '挂起任务 / 留存断点快照', 'Park Mission & Save Handoff Snapshot')
        )}</div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.handoff.blockedBy'))}</label>
          <input id="mb-park-blocked" placeholder="${esc(t(locale, 'form.handoff.blockedByPlaceholder'))}" value="${esc(h?.blockedBy || '')}" />
        </div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.handoff.summary'))}</label>
          <textarea id="mb-park-summary" placeholder="${esc(t(locale, 'form.handoff.summaryPlaceholder'))}">${esc(h?.summary || '')}</textarea>
        </div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.handoff.mocked'))}</label>
          <input id="mb-park-mocked" placeholder="${esc(t(locale, 'form.handoff.mockedPlaceholder'))}" value="${esc(h?.mocked || '')}" />
        </div>
        <div class="mb-field">
          <label>${esc(t(locale, 'form.handoff.nextStep'))}</label>
          <input id="mb-park-next" placeholder="${esc(t(locale, 'form.handoff.nextStepPlaceholder'))}" value="${esc(h?.nextStep || '')}" />
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
          <input type="checkbox" id="mb-park-handoff-file" checked />
          ${esc(t(locale, 'form.handoff.writeFile'))}
        </label>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="submit" class="mb-btn warn">${esc(t(locale, 'drawer.parkMission'))}</button>
        </div>
      </form>

      <form class="mb-form" id="mb-resume-form">
        <div class="mb-section-title">${esc(
          pickText(
            locale,
            '一键唤醒续做（自动注入断点 + 核对铁律）',
            'One-Click Resume (Injects Handoff & Verification Guardrails)'
          )
        )}</div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>${esc(t(locale, 'form.newSession.worktree'))}</label>
            <select id="mb-resume-wt">${wtSelect || `<option value="">${esc(t(locale, 'panel.emptyWorktrees.title'))}</option>`}</select>
          </div>
          <div class="mb-field">
            <label>${esc(t(locale, 'form.newSession.agent'))}</label>
            <select id="mb-resume-agent">${agentOpts}</select>
          </div>
        </div>
        <div class="mb-field">
          <label>${esc(pickText(locale, '本次唤醒补充说明（可选）', 'Additional Resume Note (optional)'))}</label>
          <input id="mb-resume-extra" placeholder="${esc(
            pickText(
              locale,
              '例如：测试环境接口已就绪，请替换 mock 开始联调',
              'e.g. Staging API is ready; replace mocks and run integration checks'
            )
          )}" />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="mb-btn" id="mb-resume-only-open" ${card.worktrees.length === 0 ? 'disabled' : ''}>${esc(
            pickText(locale, '仅恢复状态并打开', 'Resume & Open Only')
          )}</button>
          <button type="submit" class="mb-btn primary" ${card.worktrees.length === 0 ? 'disabled' : ''}>${esc(
            pickText(locale, '唤醒并带断点启 Agent', 'Resume & Launch Agent')
          )}</button>
        </div>
      </form>
    `
  } else if (state.drawerTab === 'notes') {
    const draft = ensureNoteDraft(card)
    const wtSelect = card.worktrees
      .map(
        (w) =>
          `<option value="${esc(w.workspaceListId || w.id)}">${esc(w.repoName)} · ${esc(w.branch)}</option>`
      )
      .join('')
    const jiraDescBlock = card.issueDescription?.trim()
      ? `
      <details class="mb-details">
        <summary class="mb-details-summary">${esc(
          pickText(locale, 'Jira 需求描述预览', 'Jira Issue Description')
        )}</summary>
        <div class="mb-details-body">
          <pre class="mb-pre" style="max-height:220px;">${esc(card.issueDescription.trim())}</pre>
        </div>
      </details>`
      : ''

    const promptCards =
      draft.promptBlocks.length === 0
        ? `<div class="mb-muted">${esc(
            pickText(
              locale,
              '暂无预设 Prompt 块，点击右上角「+ 新增 Prompt 块」即可添加可复用的 Agent 指令。',
              'No prompt blocks yet. Click "+ Add Prompt Block" to save reusable instructions for your agents.'
            )
          )}</div>`
        : draft.promptBlocks
            .map(
              (p, idx) => `
          <div class="mb-row-card" data-prompt-card="${idx}">
            <div class="mb-row-line">
              <input
                type="text"
                class="mb-prompt-title-input"
                data-prompt-title="${idx}"
                value="${esc(p.title)}"
                placeholder="${esc(t(locale, 'form.notes.promptTitlePlaceholder'))}"
                aria-label="Prompt ${idx + 1}"
              />
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button type="button" class="mb-btn sm primary" data-send-prompt-idx="${idx}" ${card.worktrees.length === 0 ? 'disabled' : ''} title="${esc(
                  card.worktrees.length === 0
                    ? pickText(locale, '请先添加关联工作区', 'Add a linked worktree first')
                    : pickText(
                        locale,
                        '将此 Prompt 发送到选定工作区的 Agent',
                        'Send this prompt to the selected worktree agent'
                      )
                )}">${esc(t(locale, 'drawer.sendPrompt'))}</button>
                <button type="button" class="mb-btn sm danger" data-del-prompt-idx="${idx}" title="${esc(
                  t(locale, 'drawer.removePromptBlock')
                )}">${esc(pickText(locale, '删', '×'))}</button>
              </div>
            </div>
            <textarea
              class="mb-autosize-sm"
              data-prompt-content="${idx}"
              placeholder="${esc(t(locale, 'form.notes.promptContentPlaceholder'))}"
              aria-label="Prompt ${idx + 1} content"
              style="padding:6px 8px;border-radius:5px;border:1px solid var(--orca-input, var(--orca-border));background:var(--orca-card);font-family:var(--orca-font-mono, monospace);font-size:11.5px;outline:none;resize:vertical;"
            >${esc(p.content)}</textarea>
          </div>`
            )
            .join('')

    const fileHint = card.hasLocalNote
      ? pickText(
          locale,
          `本地文件：${card.noteFileName || `${card.key}.md`}`,
          `Local file: ${card.noteFileName || `${card.key}.md`}`
        )
      : pickText(
          locale,
          `按需保存：首次保存时写入 ${card.key}.md`,
          `Lazy write: creates ${card.key}.md on first save`
        )

    tabContent = `
      ${jiraDescBlock}
      <form class="mb-form" id="mb-note-form">
        <div class="mb-row-line">
          <div style="display:flex;align-items:center;gap:6px;">
            <strong style="font-size:12.5px;">${esc(t(locale, 'form.notes.body'))}</strong>
            <span id="mb-note-dirty-badge" class="mb-badge wait ${draft.dirty ? '' : 'mb-hidden'}">${esc(t(locale, 'drawer.unsavedBadge'))}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="mb-btn sm" id="mb-open-note-file" data-create-missing="1" title="${esc(
              pickText(
                locale,
                '在编辑器或系统默认应用中打开本地 Markdown 笔记',
                'Open local Markdown note in Orca or default editor'
              )
            )}">${esc(
              card.hasLocalNote
                ? t(locale, 'drawer.openNoteFile')
                : pickText(locale, '新建并打开 .md', 'Create & Open .md')
            )}</button>
            <button type="submit" class="mb-btn sm primary" id="mb-save-note" ${state.savingNote || !draft.dirty ? 'disabled' : ''}>${esc(
              state.savingNote ? t(locale, 'drawer.savingNote') : t(locale, 'drawer.saveNote')
            )}</button>
          </div>
        </div>
        <div class="mb-field">
          <label for="mb-note-doc-url">${esc(t(locale, 'form.notes.docUrl'))}</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="mb-note-doc-url" type="url" placeholder="${esc(t(locale, 'form.notes.docUrlPlaceholder'))}" value="${esc(draft.docUrl)}" />
            ${
              draft.docUrl.trim()
                ? `<button type="button" class="mb-btn sm" id="mb-open-draft-doc" title="${esc(
                    pickText(locale, '在浏览器中打开此文档链接', 'Open link in browser')
                  )}">${esc(pickText(locale, '打开', 'Open'))}</button>`
                : ''
            }
          </div>
        </div>
        <div class="mb-field">
          <label for="mb-note-body">${esc(
            pickText(
              locale,
              '任务笔记（Markdown，Cmd/Ctrl+S 快捷保存）',
              'Mission Notes (Markdown, Cmd/Ctrl+S to save)'
            )
          )}</label>
          <textarea
            id="mb-note-body"
            class="mb-autosize"
            placeholder="${esc(t(locale, 'form.notes.bodyPlaceholder'))}"
          >${esc(draft.notes)}</textarea>
        </div>
        <div class="mb-muted" style="font-size:11px;">${esc(fileHint)}</div>
      </form>
      <div>
        <div class="mb-row-line" style="margin-bottom:8px;">
          <div class="mb-section-title" style="margin:0;">${esc(
            pickText(
              locale,
              `结构化 Prompt 块 (${draft.promptBlocks.length})`,
              `Prompt Blocks (${draft.promptBlocks.length})`
            )
          )}</div>
          <button type="button" class="mb-btn sm" id="mb-add-prompt-block">${esc(t(locale, 'drawer.addPromptBlock'))}</button>
        </div>
        ${
          card.worktrees.length > 0
            ? `<div class="mb-grid2" style="margin-bottom:8px;">
                 <div class="mb-field">
                   <label for="mb-prompt-wt">${esc(t(locale, 'form.newSession.worktree'))}</label>
                   <select id="mb-prompt-wt">${wtSelect}</select>
                 </div>
                 <div class="mb-field">
                   <label for="mb-prompt-agent">${esc(t(locale, 'form.newSession.agent'))}</label>
                   <select id="mb-prompt-agent">${agentOpts}</select>
                 </div>
               </div>`
            : `<div class="mb-muted" style="margin-bottom:8px;">${esc(
                pickText(
                  locale,
                  '请先在「多仓」页签为该任务添加至少一个 worktree，即可一键发送 Prompt。',
                  'Add at least one worktree in the Worktrees tab to send prompts directly to an agent.'
                )
              )}</div>`
        }
        <div style="display:flex;flex-direction:column;gap:8px;">${promptCards}</div>
      </div>
    `
  } else {
    const mainList = card.agents.filter((a) => a.isMainSession)
    const subList = card.agents.filter((a) => !a.isMainSession)
    const visibleAgents = state.showSubWorkers ? card.agents : mainList

    const agentRows =
      visibleAgents.length === 0
        ? `<div class="mb-muted">${esc(
            subList.length > 0
              ? pickText(
                  locale,
                  `当前没有主会话（已隐藏 ${subList.length} 个子任务会话，可点击上方开关展开）。`,
                  `No main sessions yet (${subList.length} sub-worker sessions hidden; toggle above to inspect).`
                )
              : pickText(
                  locale,
                  '当前无关联活跃或近期历史会话。',
                  'No active or recent agent sessions for this mission.'
                )
          )}</div>`
        : visibleAgents
            .map((a) => {
              const stateLabel =
                a.state === 'working'
                  ? t(locale, 'badge.liveWorking')
                  : a.state === 'waiting' || a.state === 'blocked'
                    ? t(locale, 'badge.waitingReply')
                    : a.state === 'done'
                      ? a.terminalHandle || a.terminalId
                        ? t(locale, 'badge.openIdle')
                        : pickText(locale, '已完成', 'Done')
                      : t(locale, 'badge.history')
              return `
          <div class="mb-row-card">
            <div class="mb-row-line">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <strong>${esc(a.agent)}</strong>
                <span class="mb-badge ${a.isMainSession ? 'live' : ''}">${esc(
                  a.isMainSession
                    ? pickText(locale, '主会话', 'Main')
                    : pickText(locale, '子任务', 'Worker')
                )}</span>
                <span class="mb-badge ${a.state === 'working' ? 'live' : a.state === 'waiting' || a.state === 'blocked' ? 'wait' : ''}">${esc(stateLabel)}</span>
                <span class="mb-muted">· ${esc(a.repoName)}</span>
              </div>
              <button class="mb-btn sm ${a.terminalHandle || a.terminalId ? 'primary' : ''}" data-focus-agent="${esc(a.sessionId)}" data-agent-wt="${esc(a.worktreeId)}" data-agent-kind="${esc(a.agent)}" data-term-id="${esc(a.terminalId || '')}" data-term-handle="${esc(a.terminalHandle || '')}">${esc(
                a.terminalHandle || a.terminalId
                  ? t(locale, 'drawer.focusTerminal')
                  : t(locale, 'drawer.resumeSession')
              )}</button>
            </div>
            <div class="mb-mono mb-muted" style="font-size:11px;">${esc(
              pickText(
                locale,
                `最近活跃：${formatTimeLabel(a.updatedAt, locale)}`,
                `Last active: ${formatTimeLabel(a.updatedAt, locale)}`
              )
            )}</div>
            <div style="font-weight:500;">${esc(a.title)}</div>
            ${a.lastMessage ? `<div class="mb-muted">${esc(cleanMarkdownPreview(a.lastMessage, locale, 180))}</div>` : ''}
          </div>`
            })
            .join('')

    const runRows =
      card.runs.length === 0
        ? ''
        : `
      <div>
        <div class="mb-section-title">${esc(
          pickText(locale, `关联 Orchestration Runs (${card.runs.length})`, `Orchestration Runs (${card.runs.length})`)
        )}</div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          ${card.runs
            .map(
              (r) =>
                `<div class="mb-row-card"><span class="mb-mono">${esc(r.id)}</span><div>${esc(r.objective)}</div></div>`
            )
            .join('')}
        </div>
      </div>`

    const totalMainCount = Math.max(card.mainSessionCount, mainList.length)
    const sessionHeading =
      mainList.length < totalMainCount
        ? pickText(
            locale,
            `主会话（按时间倒序，展示最近 ${mainList.length} / 共 ${totalMainCount} 条）`,
            `Main Sessions (newest first, showing ${mainList.length} of ${totalMainCount})`
          )
        : pickText(
            locale,
            `主会话（按时间倒序，共 ${totalMainCount} 条）`,
            `Main Sessions (newest first, ${totalMainCount} total)`
          )
    const hasWorktrees = card.worktrees.length > 0
    const showNewSessionForm =
      hasWorktrees && (state.newSessionFormKey === card.key || totalMainCount === 0)
    const wtSelect = card.worktrees
      .map(
        (w) =>
          `<option value="${esc(w.workspaceListId || w.id)}" data-repo="${esc(w.repoName)}">${esc(w.repoName)} · ${esc(w.branch)}</option>`
      )
      .join('')
    const defaultNewSessionPrompt = buildNewSessionContextPrompt(card, locale)
    const newSessionFormHtml = showNewSessionForm
      ? `
      <form class="mb-form" id="mb-new-session-form" style="margin-bottom:10px;">
        <div class="mb-section-title">${esc(
          pickText(
            locale,
            '新开独立 Agent 会话（不改动任务列与断点）',
            'Start Independent Agent Session (keeps column & handoff intact)'
          )
        )}</div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>${esc(t(locale, 'form.newSession.worktree'))}</label>
            <select id="mb-ns-wt">${wtSelect}</select>
          </div>
          <div class="mb-field">
            <label>${esc(t(locale, 'form.newSession.agent'))}</label>
            <select id="mb-ns-agent">${agentOpts}</select>
          </div>
        </div>
        <div class="mb-field">
          <div class="mb-row-line">
            <label for="mb-ns-prompt">${esc(t(locale, 'form.newSession.prompt'))}</label>
            <button type="button" class="mb-btn sm" id="mb-ns-fill-ctx" title="${esc(
              pickText(locale, '填入当前任务标题与关联工作区', 'Fill current mission title & linked worktrees')
            )}">${esc(t(locale, 'form.newSession.fillContext'))}</button>
          </div>
          <textarea id="mb-ns-prompt" placeholder="${esc(
            pickText(
              locale,
              '留空直接打开干净的新会话；或补充本次任务指令',
              'Leave blank for a clean session, or add instructions for this run'
            )
          )}">${esc(defaultNewSessionPrompt)}</textarea>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          ${
            totalMainCount > 0
              ? `<button type="button" class="mb-btn sm" id="mb-ns-cancel">${esc(pickText(locale, '收起', 'Hide'))}</button>`
              : ''
          }
          <button type="submit" class="mb-btn sm primary" id="mb-ns-submit">${esc(t(locale, 'drawer.startNewSession'))}</button>
        </div>
      </form>`
      : !hasWorktrees
        ? `
      <div class="mb-row-card" style="margin-bottom:10px;">
        <div class="mb-row-line">
          <span class="mb-muted">${esc(
            pickText(
              locale,
              '当前任务尚无关联工作区，建仓后即可直接启动 Agent 会话。',
              'No worktree linked yet. Create a worktree to launch an agent session.'
            )
          )}</span>
          <button type="button" class="mb-btn sm primary" id="mb-go-create-wt-agent">${esc(
            pickText(locale, '去建仓并启 Agent', 'Create Worktree & Agent')
          )}</button>
        </div>
      </div>`
        : ''

    tabContent = `
      <div>
        <div class="mb-row-line" style="margin-bottom:8px;">
          <div class="mb-section-title" style="margin:0;">${esc(sessionHeading)}</div>
          <div style="display:flex;gap:6px;align-items:center;">
            ${
              hasWorktrees && !showNewSessionForm
                ? `<button class="mb-btn sm primary" id="mb-toggle-new-session">+ ${esc(t(locale, 'drawer.newSession'))}</button>`
                : ''
            }
            ${
              subList.length > 0
                ? `<button class="mb-btn sm" id="mb-toggle-subworkers">${esc(
                    state.showSubWorkers
                      ? t(locale, 'drawer.hideSubWorkers')
                      : t(locale, 'drawer.showSubWorkers', { count: subList.length })
                  )}</button>`
                : ''
            }
          </div>
        </div>
        ${newSessionFormHtml}
        <div style="display:flex;flex-direction:column;gap:8px;">${agentRows}</div>
      </div>
      ${runRows}
    `
  }

  const promptCount =
    state.noteDraft && state.noteDraft.missionKey === card.key
      ? state.noteDraft.promptBlocks.length
      : card.promptBlocks.length

  return `
    <aside class="mb-drawer">
      <div class="mb-drawer-head">
        <div class="mb-drawer-top">
          <div class="mb-drawer-top-left">
            <span class="mb-key" style="font-size:13px;">${esc(card.key)}</span>
            <select id="mb-move-col" aria-label="${esc(t(locale, 'drawer.moveColumn'))}" style="padding:2px 6px;border-radius:5px;border:1px solid var(--orca-border);background:var(--orca-background);font-size:12px;">
              ${columnOptions}
            </select>
            <button class="mb-btn sm ${card.shippedMarked ? 'primary' : ''}" id="mb-toggle-shipped" title="${esc(
              pickText(
                locale,
                '显式标记上线状态，与 Git 合入校验共同决定是否可安全清理',
                'Mark shipped status; combined with Git merge checks to decide safe cleanup'
              )
            )}">
              ${esc(card.shippedMarked ? t(locale, 'drawer.unmarkShipped') : t(locale, 'drawer.markShipped'))}
            </button>
          </div>
          <button class="mb-btn sm" id="mb-close-drawer" title="${esc(t(locale, 'drawer.close'))}" aria-label="${esc(t(locale, 'drawer.close'))}" style="flex-shrink:0;">×</button>
        </div>
        <div style="font-weight:600;font-size:14px;">${esc(card.title)}</div>
        <div class="mb-drawer-actions">
          <div class="mb-drawer-links">
            ${card.jiraUrl ? `<button class="mb-btn sm" data-open-ext="${esc(card.jiraUrl)}">${esc(t(locale, 'drawer.openJira'))}</button>` : ''}
            ${card.docUrl ? `<button class="mb-btn sm" data-open-ext="${esc(card.docUrl)}">${esc(t(locale, 'drawer.openPrd'))}</button>` : ''}
            ${card.hasLocalNote ? `<button class="mb-btn sm" id="mb-header-open-note" title="${esc(
              pickText(locale, '打开本地 Markdown 笔记文件', 'Open local Markdown note file')
            )}">${esc(t(locale, 'drawer.openNoteFile'))}</button>` : ''}
          </div>
          <button class="mb-btn sm danger" id="mb-delete-mission" title="${esc(
            pickText(
              locale,
              '只删除本地笔记与关联工作区，不影响远端 Jira',
              'Delete local notes and linked worktrees only; remote Jira is never modified'
            )
          )}" style="margin-left:auto;">${esc(t(locale, 'drawer.deleteLocal'))}</button>
        </div>
        ${
          card.isZombie
            ? `<div class="mb-badge ${card.allWorktreesMerged && !card.hasDirtyWorktree ? 'live' : 'zombie'}" style="align-self:flex-start;">${esc(card.zombieReason)}</div>`
            : card.jiraClosedWorkPending
              ? `<div class="mb-badge wait" style="align-self:flex-start;">${esc(
                  card.worktrees.length === 0
                    ? pickText(
                        locale,
                        `Jira 已标记「${card.issueStatus}」，本地尚未创建工作区，已保留在看板中`,
                        `Jira is "${card.issueStatus}" with no local worktree yet; kept active on the board.`
                      )
                    : card.allWorktreesMerged
                      ? pickText(
                          locale,
                          `Jira 已标记「${card.issueStatus}」，分支已合主干但仍有未提交/未推送改动，暂保留在当前列`,
                          `Jira is "${card.issueStatus}". Branches are merged to main, but uncommitted or unpushed changes remain.`
                        )
                      : pickText(
                          locale,
                          `Jira 已标记「${card.issueStatus}」，本地分支尚未全部合入主干，已保留在当前列；若已上线可点「标已上线」移入待清理`,
                          `Jira is "${card.issueStatus}", but local branches are not yet merged to main. Click "Mark Shipped" once ready for cleanup.`
                        )
                )}</div>`
              : card.allWorktreesMerged && !card.hasDirtyWorktree && card.worktrees.length > 0
                ? `<div class="mb-badge live" style="align-self:flex-start;">${esc(
                    pickText(
                      locale,
                      '所有关联分支已合入主干且工作区干净，可点击「标已上线」进入清理',
                      'All linked branches are merged to main and clean. Mark Shipped to move into Cleanup.'
                    )
                  )}</div>`
                : ''
        }
      </div>
      <div class="mb-drawer-tabs">
        <button class="mb-tab ${state.drawerTab === 'sessions' ? 'active' : ''}" data-tab="sessions">${esc(t(locale, 'drawer.tab.sessions', { count: card.mainSessionCount }))}</button>
        <button class="mb-tab ${state.drawerTab === 'worktrees' ? 'active' : ''}" data-tab="worktrees">${esc(t(locale, 'drawer.tab.worktrees', { count: card.worktrees.length }))}</button>
        <button class="mb-tab ${state.drawerTab === 'handoff' ? 'active' : ''}" data-tab="handoff">${esc(t(locale, 'drawer.tab.handoff'))}</button>
        <button class="mb-tab ${state.drawerTab === 'notes' ? 'active' : ''}" data-tab="notes">${esc(t(locale, 'drawer.tab.notes', { count: promptCount }))}<span id="mb-notes-tab-dirty" class="${state.noteDraft && state.noteDraft.missionKey === card.key && state.noteDraft.dirty ? '' : 'mb-hidden'}"> •</span></button>
      </div>
      <div class="mb-drawer-body">${tabContent}</div>
    </aside>
  `
}

function renderOnboardingBanner(locale: UiLocale): string {
  return `
    <section class="mb-onboarding" id="mb-onboarding-banner">
      <div class="mb-onboarding-head">
        <span class="mb-onboarding-title">${esc(t(locale, 'onboarding.title'))}</span>
        <button type="button" class="mb-btn sm" id="mb-dismiss-onboarding">${esc(t(locale, 'onboarding.dismiss'))}</button>
      </div>
      <div class="mb-onboarding-steps">
        <div class="mb-onboarding-step">
          <div class="mb-onboarding-step-title">${esc(t(locale, 'onboarding.step1.title'))}</div>
          <div class="mb-onboarding-step-desc">${esc(t(locale, 'onboarding.step1.desc'))}</div>
          <div class="mb-onboarding-step-act">
            <button type="button" class="mb-btn sm primary" id="mb-onboard-new-mission">${esc(t(locale, 'onboarding.action.newMission'))}</button>
          </div>
        </div>
        <div class="mb-onboarding-step">
          <div class="mb-onboarding-step-title">${esc(t(locale, 'onboarding.step2.title'))}</div>
          <div class="mb-onboarding-step-desc">${esc(t(locale, 'onboarding.step2.desc'))}</div>
          <div class="mb-onboarding-step-act">
            <button type="button" class="mb-btn sm" id="mb-onboard-conventions">${esc(t(locale, 'onboarding.action.conventions'))}</button>
          </div>
        </div>
        <div class="mb-onboarding-step">
          <div class="mb-onboarding-step-title">${esc(t(locale, 'onboarding.step3.title'))}</div>
          <div class="mb-onboarding-step-desc">${esc(t(locale, 'onboarding.step3.desc'))}</div>
        </div>
      </div>
    </section>
  `
}

function renderConventionsModal(conventions: RepoConvention[], locale: UiLocale): string {
  const gitRepoCount = (state.snapshot?.repos ?? []).filter((r) => r.kind === 'git').length
  const rows =
    conventions.length === 0
      ? `<div class="mb-hint-box">${esc(t(locale, 'modal.conventions.empty'))}</div>`
      : `
      <div class="mb-grid2" style="grid-template-columns:1.2fr 0.8fr 1.2fr 36px;align-items:center;font-size:11px;color:var(--orca-muted-foreground);padding:0 2px;">
        <span>${esc(t(locale, 'modal.conventions.repoCol'))}</span>
        <span>${esc(t(locale, 'modal.conventions.baseCol'))}</span>
        <span>${esc(t(locale, 'modal.conventions.templateCol'))}</span>
        <span></span>
      </div>
      ${conventions
        .map(
          (c, i) => `
      <div class="mb-grid2" style="grid-template-columns:1.2fr 0.8fr 1.2fr 36px;align-items:center;" data-conv-row="${i}">
        <input class="mb-conv-repo" value="${esc(c.repoName)}" placeholder="web-app" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <input class="mb-conv-base" value="${esc(c.baseBranch)}" placeholder="main" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <input class="mb-conv-tpl" value="${esc(c.branchTemplate)}" placeholder="{KEY} / feat/{slug}" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <button type="button" class="mb-btn sm danger" data-del-conv="${i}" title="${esc(t(locale, 'drawer.removePromptBlock'))}">${esc(pickText(locale, '删', '×'))}</button>
      </div>`
        )
        .join('')}`

  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal">
        <div class="mb-modal-head">
          <span>${esc(t(locale, 'modal.conventions.title'))}</span>
          <button type="button" class="mb-btn sm" id="mb-close-modal">${esc(t(locale, 'drawer.close'))}</button>
        </div>
        <div class="mb-modal-body" id="mb-conv-list">
          <div class="mb-muted">${esc(t(locale, 'modal.conventions.desc'))}</div>
          <div class="mb-hint-box">${esc(t(locale, 'modal.conventions.varsHint'))}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="mb-btn sm primary" id="mb-autofill-conv" ${gitRepoCount === 0 ? 'disabled' : ''}>${esc(t(locale, 'modal.conventions.autofill'))}</button>
            <button type="button" class="mb-btn sm" id="mb-add-conv-row">${esc(t(locale, 'modal.conventions.addRow'))}</button>
          </div>
          ${rows}
        </div>
        <div class="mb-modal-foot">
          <button type="button" class="mb-btn" id="mb-cancel-modal">${esc(t(locale, 'modal.cancel'))}</button>
          <button type="button" class="mb-btn primary" id="mb-save-conv">${esc(t(locale, 'modal.save'))}</button>
        </div>
      </div>
    </div>
  `
}

function renderNewMissionModal(locale: UiLocale): string {
  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal" style="width:460px;">
        <div class="mb-modal-head">
          <span>${esc(t(locale, 'modal.newMission.title'))}</span>
          <button type="button" class="mb-btn sm" id="mb-close-modal">${esc(t(locale, 'drawer.close'))}</button>
        </div>
        <form id="mb-new-mission-form">
          <div class="mb-modal-body">
            <div class="mb-field">
              <label for="mb-nm-key">${esc(t(locale, 'modal.newMission.keyLabel'))}</label>
              <input id="mb-nm-key" required placeholder="${esc(t(locale, 'modal.newMission.keyPlaceholder'))}" />
            </div>
            <div class="mb-field">
              <label for="mb-nm-title">${esc(t(locale, 'modal.newMission.titleLabel'))}</label>
              <input id="mb-nm-title" required placeholder="${esc(t(locale, 'modal.newMission.titlePlaceholder'))}" />
            </div>
            <div class="mb-field">
              <label for="mb-nm-col">${esc(t(locale, 'modal.newMission.columnLabel'))}</label>
              <select id="mb-nm-col">
                <option value="doing" selected>${esc(getColumnLabel(locale, 'doing'))}</option>
                <option value="todo">${esc(getColumnLabel(locale, 'todo'))}</option>
                <option value="waiting">${esc(getColumnLabel(locale, 'waiting'))}</option>
              </select>
            </div>
          </div>
          <div class="mb-modal-foot">
            <button type="button" class="mb-btn" id="mb-cancel-modal">${esc(t(locale, 'modal.cancel'))}</button>
            <button type="submit" class="mb-btn primary">${esc(t(locale, 'modal.newMission.submit'))}</button>
          </div>
        </form>
      </div>
    </div>
  `
}

function renderHelpModal(locale: UiLocale): string {
  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal" style="width:560px;">
        <div class="mb-modal-head">
          <span>${esc(t(locale, 'help.title'))}</span>
          <button type="button" class="mb-btn sm" id="mb-close-modal">${esc(t(locale, 'drawer.close'))}</button>
        </div>
        <div class="mb-modal-body">
          <div class="mb-section-title" style="margin-bottom:2px;">${esc(t(locale, 'help.shortcuts.title'))}</div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div class="mb-kbd-row">
              <span>${esc(t(locale, 'help.shortcuts.openBoard'))}</span>
              <span class="mb-kbd">Mod+Shift+B</span>
            </div>
            <div class="mb-kbd-row">
              <span>${esc(t(locale, 'help.shortcuts.saveNote'))}</span>
              <span class="mb-kbd">Cmd/Ctrl+S</span>
            </div>
            <div class="mb-kbd-row">
              <span>${esc(pickText(locale, '聚焦搜索框 / 切换快捷筛选 / 刷新', 'Focus search / Quick filters / Refresh'))}</span>
              <span class="mb-kbd">/ · 1-4 · r</span>
            </div>
            <div class="mb-kbd-row">
              <span>${esc(t(locale, 'help.shortcuts.closeModal'))}</span>
              <span class="mb-kbd">Esc</span>
            </div>
          </div>
          <div class="mb-section-title" style="margin-top:6px;margin-bottom:2px;">${esc(t(locale, 'help.tips.title'))}</div>
          <ul class="mb-tip-list">
            <li>${esc(t(locale, 'help.tips.dragPin'))}</li>
            <li>${esc(t(locale, 'help.tips.gitBadges'))}</li>
            <li>${esc(t(locale, 'help.tips.cleanupGuard'))}</li>
            <li>${esc(t(locale, 'help.tips.localNotes'))}</li>
          </ul>
        </div>
        <div class="mb-modal-foot">
          <button type="button" class="mb-btn primary" id="mb-cancel-modal">${esc(t(locale, 'help.close'))}</button>
        </div>
      </div>
    </div>
  `
}

function renderDeleteMissionModal(card: MissionCard, locale: UiLocale): string {
  const featureWts = card.worktrees.filter((w) => !w.isMainWorktree)
  const mainWts = card.worktrees.filter((w) => w.isMainWorktree)
  const isDeleting = state.deletingMissionKey === card.key

  const riskyWts = featureWts.filter((w) => {
    const g = w.gitState
    if (!g || !g.checked) return true
    if (g.dirtyCount > 0 || g.unpushedCount > 0) return true
    return !g.mergedToMainRef && !g.noOwnCommitsBaseRef
  })

  const wtRows =
    featureWts.length > 0
      ? featureWts
          .map((w) => {
            const g = w.gitState
            const flags: string[] = []
            if (!g || !g.checked) {
              flags.push(pickText(locale, 'Git 状态未核验', 'Git state unverified'))
            } else {
              if (g.dirtyCount > 0) {
                flags.push(
                  pickText(
                    locale,
                    `未提交改动 ${g.dirtyCount} 项`,
                    `${g.dirtyCount} uncommitted`
                  )
                )
              }
              if (g.unpushedCount > 0) {
                flags.push(
                  pickText(
                    locale,
                    `未推送提交 ${g.unpushedCount} 个`,
                    `${g.unpushedCount} unpushed`
                  )
                )
              }
              if (!g.mergedToMainRef && !g.noOwnCommitsBaseRef) {
                flags.push(
                  g.mergedToDevelop
                    ? pickText(locale, '仅合入 develop，未合入主干', 'Merged to develop only')
                    : pickText(locale, '尚未合入主干', 'Not merged to main')
                )
              }
            }
            const flagHtml =
              flags.length > 0
                ? `<span class="mb-badge zombie">${esc(flags.join(' · '))}</span>`
                : `<span class="mb-badge live">${esc(pickText(locale, '工作区干净', 'Clean'))}</span>`
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--orca-border);border-radius:6px;background:var(--orca-background);">
                <div style="min-width:0;">
                  <div style="font-weight:600;font-size:12px;">${esc(w.repoName)}</div>
                  <div class="mb-muted" style="font-size:11px;word-break:break-all;">${esc(w.branch)}</div>
                </div>
                ${flagHtml}
              </div>`
          })
          .join('')
      : `<div class="mb-muted">${esc(
          pickText(locale, '无关联的非主仓工作区', 'No linked feature worktrees')
        )}</div>`

  const hasNote = Boolean(card.hasLocalNote || card.noteFilePath || card.noteFileName)

  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal" style="width:520px;">
        <div class="mb-modal-head">
          <span>${esc(t(locale, 'modal.delete.title'))}</span>
          <button type="button" class="mb-btn sm" id="mb-close-modal" title="${esc(t(locale, 'modal.cancel'))}" aria-label="${esc(t(locale, 'modal.cancel'))}">×</button>
        </div>
        <div class="mb-modal-body">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <span class="mb-key">${esc(card.key)}</span>
            <div style="font-weight:600;font-size:13px;">${esc(card.title)}</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:12px;font-weight:600;">${esc(
              pickText(
                locale,
                '将直接永久删除以下本地内容（不进系统回收站）：',
                'The following local items will be permanently removed (bypassing Trash):'
              )
            )}</div>
            ${
              hasNote
                ? `<div style="padding:8px 10px;border:1px solid var(--orca-border);border-radius:6px;background:var(--orca-background);font-size:12px;">
                    <div><strong>${esc(pickText(locale, '本地笔记文件', 'Local note file'))}</strong>: ${esc(card.noteFileName || `${card.key}.md`)}</div>
                    <div class="mb-muted" style="margin-top:2px;">${esc(
                      pickText(
                        locale,
                        '将永久删除该本地 Markdown 笔记及预设 Prompt 块，不会放入系统回收站。',
                        'Permanently deletes this local Markdown note and its saved prompt blocks.'
                      )
                    )}</div>
                  </div>`
                : `<div class="mb-muted">${esc(pickText(locale, '无关联的本地笔记文件。', 'No local note file found.'))}</div>`
            }
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div style="font-size:12px;font-weight:600;">${esc(
                t(locale, 'modal.delete.forceWorktrees', { count: featureWts.length })
              )}</div>
              ${wtRows}
            </div>
            ${
              riskyWts.length > 0
                ? `<div class="mb-badge zombie" style="white-space:normal;line-height:1.45;">${esc(
                    pickText(
                      locale,
                      `注意：有 ${riskyWts.length} 个工作区存在未提交改动、未推送提交或尚未合入主干。点击「确认删除本地数据」将强制移除这些本地工作区且无法恢复。`,
                      `Warning: ${riskyWts.length} worktree(s) have uncommitted changes, unpushed commits, or unmerged branches. Confirming will force-remove them permanently.`
                    )
                  )}</div>`
                : ''
            }
            ${
              mainWts.length > 0
                ? `<div class="mb-muted">${esc(
                    pickText(
                      locale,
                      `另有 ${mainWts.length} 个主仓工作区（仅解除关联，绝不会删除主仓）。`,
                      `${mainWts.length} main branch worktree(s) will only be unlinked and never deleted.`
                    )
                  )}</div>`
                : ''
            }
          </div>

          <div class="mb-muted" style="font-size:11px;line-height:1.5;border-top:1px solid var(--orca-border);padding-top:8px;">
            ${esc(t(locale, 'modal.delete.desc', { key: card.key }))}
            ${
              card.source === 'jira'
                ? ` ${esc(
                    pickText(
                      locale,
                      '如果该任务仍命中你的 Jira JQL 筛选条件，下次同步会重新拉回此卡片。',
                      'If this issue still matches your Jira JQL filter, it will reappear on the next sync.'
                    )
                  )}`
                : ''
            }
          </div>
        </div>
        <div class="mb-modal-foot">
          <button type="button" class="mb-btn" id="mb-cancel-modal" ${isDeleting ? 'disabled' : ''}>${esc(t(locale, 'modal.cancel'))}</button>
          <button type="button" class="mb-btn danger" id="mb-confirm-delete-mission" data-delete-key="${esc(card.key)}" ${isDeleting ? 'disabled' : ''}>
            ${esc(isDeleting ? t(locale, 'modal.delete.deleting') : t(locale, 'modal.delete.confirm'))}
          </button>
        </div>
      </div>
    </div>
  `
}

function mountShell(): void {
  const root = document.getElementById('app')
  if (!root) return
  const locale = getLocale()
  root.innerHTML = `
    <div class="mb-shell">
      <header class="mb-topbar">
        <div class="mb-brand">
          <span class="mb-brand-title">${esc(t(locale, 'app.title'))}</span>
          <span class="mb-brand-meta" id="mb-meta"></span>
        </div>
        <input
          id="mb-search"
          class="mb-search"
          type="search"
          placeholder="${esc(t(locale, 'topbar.searchPlaceholder'))}"
          value="${esc(state.search)}"
        />
        <div class="mb-filters" id="mb-filters">
          <button class="mb-filter-btn" data-filter="all" title="1">${esc(t(locale, 'filter.all'))}</button>
          <button class="mb-filter-btn" data-filter="with-wt" title="2">${esc(t(locale, 'filter.withWt'))}</button>
          <button class="mb-filter-btn" data-filter="live-agent" title="3">${esc(t(locale, 'filter.liveAgent'))}</button>
          <button class="mb-filter-btn" data-filter="waiting" title="4">${esc(t(locale, 'filter.waiting'))}</button>
        </div>
        <div class="mb-actions">
          <button class="mb-btn primary" id="mb-new-mission">${esc(t(locale, 'topbar.newMission'))}</button>
          <button class="mb-btn" id="mb-open-conv">${esc(t(locale, 'topbar.conventions'))}</button>
          <button class="mb-btn icon" id="mb-open-help" title="${esc(t(locale, 'topbar.help'))}" aria-label="${esc(t(locale, 'topbar.help'))}">?</button>
          <button class="mb-btn" id="mb-refresh" title="${esc(t(locale, 'topbar.refreshShortcutTooltip'))}">${esc(t(locale, 'topbar.refresh'))}</button>
        </div>
      </header>
      <div id="mb-warnbar-host"></div>
      <div id="mb-onboarding-host"></div>
      <div id="mb-closed-matches-host"></div>
      <main class="mb-main">
        <div class="mb-board" id="mb-board"></div>
        <div id="mb-drawer-host"></div>
      </main>
    </div>
    <div id="mb-modal-host"></div>
    <div id="mb-toast-host"></div>
  `
}

function renderTopbar(): void {
  const locale = getLocale()
  const snap = state.snapshot

  const searchEl = document.getElementById('mb-search') as HTMLInputElement | null
  if (searchEl) {
    searchEl.placeholder = `${t(locale, 'topbar.searchPlaceholder')} (/)`
  }

  const filterLabels: Record<QuickFilter, { label: string; key: string }> = {
    all: { label: t(locale, 'filter.all'), key: '1' },
    'with-wt': { label: t(locale, 'filter.withWt'), key: '2' },
    'live-agent': { label: t(locale, 'filter.liveAgent'), key: '3' },
    waiting: { label: t(locale, 'filter.waiting'), key: '4' }
  }
  document.querySelectorAll<HTMLElement>('#mb-filters [data-filter]').forEach((btn) => {
    const f = btn.dataset.filter as QuickFilter | undefined
    if (f && filterLabels[f]) {
      btn.textContent = filterLabels[f].label
      btn.title = pickText(locale, `快捷键 ${filterLabels[f].key}`, `Shortcut ${filterLabels[f].key}`)
      btn.classList.toggle('active', f === state.filter)
    }
  })

  const newMissionBtn = document.getElementById('mb-new-mission')
  if (newMissionBtn) newMissionBtn.textContent = t(locale, 'topbar.newMission')

  const convBtn = document.getElementById('mb-open-conv')
  if (convBtn) convBtn.textContent = t(locale, 'topbar.conventions')

  const helpBtn = document.getElementById('mb-open-help')
  if (helpBtn) {
    helpBtn.title = t(locale, 'topbar.help')
    helpBtn.setAttribute('aria-label', t(locale, 'topbar.help'))
  }

  const metaEl = document.getElementById('mb-meta')
  if (metaEl) {
    if (snap) {
      const diag = snap.diagnostics
      const coreStats = t(locale, 'topbar.stats', {
        missions: snap.stats.totalMissions,
        worktrees: snap.stats.totalWorktrees,
        agents: snap.stats.openAgents
      })
      const activeDetail =
        snap.stats.activeAgents > 0 || snap.stats.waitingAgents > 0
          ? pickText(
              locale,
              `（执行 ${snap.stats.activeAgents}${snap.stats.waitingAgents > 0 ? ` · 待回复 ${snap.stats.waitingAgents}` : ''}）`,
              ` (${snap.stats.activeAgents} working${snap.stats.waitingAgents > 0 ? ` · ${snap.stats.waitingAgents} waiting` : ''})`
            )
          : ''
      const noteText =
        diag.localNoteCount > 0
          ? pickText(
              locale,
              ` · 笔记 ${diag.localNoteCount} 篇`,
              ` · ${diag.localNoteCount} ${diag.localNoteCount === 1 ? 'note' : 'notes'}`
            )
          : ''

      let jiraHtml = ''
      if (diag.jiraEnabled) {
        if (diag.jiraConnected) {
          jiraHtml = `<span>· Jira ${diag.jiraIssueCount}</span>`
        } else {
          const hint = t(locale, 'topbar.jiraDisconnectedHint')
          jiraHtml = `<button type="button" class="mb-badge wait mb-badge-btn" id="mb-jira-status-hint" title="${esc(hint)}">${esc(t(locale, 'topbar.jiraDisconnected'))} ⓘ</button>`
        }
      } else {
        jiraHtml = `<span class="mb-badge">${esc(t(locale, 'topbar.localOnlyMode'))}</span>`
      }

      metaEl.innerHTML = `<span>${esc(`${coreStats}${activeDetail}${noteText}`)}</span>${jiraHtml}`
    } else {
      metaEl.textContent = state.loading ? t(locale, 'board.loading') : ''
    }
  }

  const refreshBtn = document.getElementById('mb-refresh') as HTMLButtonElement | null
  if (refreshBtn) {
    const isBusy = state.loading || state.refreshing
    refreshBtn.disabled = isBusy
    refreshBtn.classList.remove('primary', 'warn')
    refreshBtn.classList.toggle('has-update', state.hasPendingUpdate && !isBusy)

    if (isBusy) {
      refreshBtn.textContent = t(locale, 'topbar.refreshing')
      refreshBtn.title = t(locale, 'topbar.refreshing')
    } else if (state.hasPendingUpdate) {
      refreshBtn.innerHTML = `<span class="mb-update-dot" aria-hidden="true"></span><span>${esc(t(locale, 'topbar.refresh'))}</span>`
      refreshBtn.title = state.pendingUpdateSummary
        ? t(locale, 'topbar.pendingUpdateWithSummary', { summary: state.pendingUpdateSummary })
        : `${t(locale, 'topbar.pendingUpdate')} (${t(locale, 'topbar.refreshShortcutTooltip')})`
    } else {
      refreshBtn.textContent = t(locale, 'topbar.refresh')
      const clock = snap?.generatedAt ? formatClockTime(snap.generatedAt) : ''
      refreshBtn.title = clock
        ? t(locale, 'topbar.refreshTooltip', { time: clock })
        : t(locale, 'topbar.refreshShortcutTooltip')
    }
  }
}

function renderWarnbar(): void {
  const host = document.getElementById('mb-warnbar-host')
  if (!host) return
  const locale = getLocale()
  const warnings = state.snapshot?.diagnostics.warnings ?? []
  if (state.error) {
    host.innerHTML = `<div class="mb-warnbar">${esc(
      pickText(locale, `加载失败：${state.error}`, `Failed to load: ${state.error}`)
    )}</div>`
  } else if (warnings.length > 0) {
    host.innerHTML = `<div class="mb-warnbar">${esc(warnings.join(' | '))}</div>`
  } else {
    host.innerHTML = ''
  }
}

function renderOnboarding(): void {
  const host = document.getElementById('mb-onboarding-host')
  if (!host) return
  host.innerHTML = shouldShowOnboarding() ? renderOnboardingBanner(getLocale()) : ''
}

function renderClosedMatches(): void {
  const host = document.getElementById('mb-closed-matches-host')
  if (!host) return
  const locale = getLocale()
  const q = state.search.trim().toLowerCase()
  const closed = state.snapshot?.closedIssues ?? []
  if (!q || closed.length === 0) {
    host.innerHTML = ''
    return
  }
  const matches = closed
    .filter((n) => `${n.key} ${n.summary} ${n.status}`.toLowerCase().includes(q))
    .slice(0, 6)
  if (matches.length === 0) {
    host.innerHTML = ''
    return
  }
  host.innerHTML = `
    <div class="mb-closed-bar">
      <div class="mb-closed-head">${esc(t(locale, 'board.closedMatchesHeader', { count: matches.length }))}</div>
      <div class="mb-closed-list">
        ${matches
          .map(
            (n) => `
          <div class="mb-closed-item">
            <span class="mb-key">${esc(n.key)}</span>
            <span class="mb-badge wait">${esc(n.status)}</span>
            <span class="mb-closed-summary" title="${esc(n.summary)}">${esc(n.summary)}</span>
            <button class="mb-btn sm" data-reopen-key="${esc(n.key)}" data-reopen-col="todo">${esc(t(locale, 'board.reopenTodo'))}</button>
            <button class="mb-btn sm primary" data-reopen-key="${esc(n.key)}" data-reopen-col="doing">${esc(t(locale, 'board.reopenDoing'))}</button>
          </div>`
          )
          .join('')}
      </div>
    </div>
  `
}

function renderBoard(): void {
  const boardEl = document.getElementById('mb-board')
  if (!boardEl) return
  const locale = getLocale()
  const columns = getColumnsMeta(locale)
  const saved = captureBoardScroll()
  const snap = state.snapshot
  const filtered = snap ? snap.missions.filter(matchesFilters) : []

  boardEl.innerHTML = columns
    .map((col) => {
      const items = filtered.filter((m) => m.column === col.id)
      return `
      <section class="mb-col" data-col-id="${col.id}" style="--col-accent:${col.accent};">
        <div class="mb-col-head">
          <div class="mb-col-title">${esc(col.label)}</div>
          <span class="mb-col-count">${items.length}</span>
        </div>
        <div class="mb-col-hint">${esc(col.hint)}</div>
        <div class="mb-col-body" data-col-id="${col.id}">
          ${items.length > 0 ? items.map(renderCardHtml).join('') : `<div class="mb-empty">${esc(t(locale, 'board.emptyColumn'))}</div>`}
        </div>
      </section>
    `
    })
    .join('')

  restoreBoardScroll(saved)
}

function renderDrawer(): void {
  const host = document.getElementById('mb-drawer-host')
  if (!host) return
  const prevTop = host.querySelector<HTMLElement>('.mb-drawer-body')?.scrollTop ?? 0
  const selected = getSelectedCard()
  host.innerHTML = selected && state.snapshot ? renderDrawerHtml(selected, state.snapshot) : ''
  const nextBody = host.querySelector<HTMLElement>('.mb-drawer-body')
  if (nextBody) nextBody.scrollTop = prevTop
}

function renderModal(): void {
  const host = document.getElementById('mb-modal-host')
  if (!host) return
  const locale = getLocale()
  if (state.deleteModalKey && state.snapshot) {
    const card = state.snapshot.missions.find((m) => m.key === state.deleteModalKey)
    if (card) {
      host.innerHTML = renderDeleteMissionModal(card, locale)
      return
    }
    state.deleteModalKey = null
  }
  if (state.showConventionsModal && state.snapshot) {
    const draft = state.conventionsDraft ?? state.snapshot.conventions
    host.innerHTML = renderConventionsModal(draft, locale)
  } else if (state.showNewMissionModal) {
    host.innerHTML = renderNewMissionModal(locale)
  } else if (state.showHelpModal) {
    host.innerHTML = renderHelpModal(locale)
  } else {
    host.innerHTML = ''
  }
}

function renderToast(): void {
  const host = document.getElementById('mb-toast-host')
  if (!host) return
  host.innerHTML = state.toast
    ? `<div class="mb-toast ${state.toast.tone === 'err' ? 'err' : ''}">${esc(state.toast.text)}</div>`
    : ''
}

function launchNewSession(params: {
  missionKey?: string
  worktreeId: string
  repoName?: string
  agent?: string
  prompt?: string
}): void {
  const locale = getLocale()
  const guardKey = `${params.worktreeId}:${params.agent || ''}`
  if (state.launchingSessionKey === guardKey) return
  state.launchingSessionKey = guardKey
  const agentLabel = params.agent || getDefaultAgent()
  const repoLabel = params.repoName || t(locale, 'worker.targetWorkspaceFallback')
  showToast(
    pickText(
      locale,
      `正在 ${repoLabel} 新开 ${agentLabel} 会话…`,
      `Starting ${agentLabel} session in ${repoLabel}…`
    )
  )
  void orca.plugin
    .request('mission.newSession', {
      ...(params.missionKey ? { missionKey: params.missionKey } : {}),
      worktreeId: params.worktreeId,
      ...(params.agent ? { agent: params.agent } : {}),
      ...(params.prompt?.trim() ? { prompt: params.prompt.trim() } : {})
    })
    .then((res) => {
      if (!res?.ok) {
        showToast(res?.message || t(locale, 'worker.newSessionFailed'), 'err')
        return
      }
      if (params.missionKey && state.newSessionFormKey === params.missionKey) {
        state.newSessionFormKey = null
      }
      showToast(t(locale, 'worker.newSessionStarted', { repo: repoLabel, agent: res.agent }))
      return loadSnapshot(true, true)
    })
    .catch((err: Error) =>
      showToast(
        `${t(locale, 'worker.newSessionFailed')}: ${err.message || err}`,
        'err'
      )
    )
    .finally(() => {
      if (state.launchingSessionKey === guardKey) {
        state.launchingSessionKey = null
      }
    })
}

function focusAgentFromEl(el: HTMLElement): void {
  const locale = getLocale()
  const sessionId = el.dataset.focusAgent || el.dataset.jumpAgent || undefined
  const worktreeId = el.dataset.agentWt || ''
  const agent = el.dataset.agentKind || undefined
  const terminalId = el.dataset.termId || undefined
  const terminalHandle = el.dataset.termHandle || undefined
  if (!worktreeId && !terminalHandle && !terminalId) return
  void orca.plugin
    .request('agent.focus', {
      worktreeId,
      ...(sessionId ? { sessionId } : {}),
      ...(agent ? { agent } : {}),
      ...(terminalId ? { terminalId } : {}),
      ...(terminalHandle ? { terminalHandle } : {})
    })
    .then((res) => {
      const label =
        res?.action === 'switched-terminal' || res?.action === 'focused-terminal'
          ? pickText(locale, '已定位到运行中的会话终端', 'Focused running session terminal')
          : res?.action === 'resumed-session'
            ? pickText(locale, '已恢复历史会话', 'Resumed session history')
            : pickText(locale, '已切换到对应工作区', 'Switched to workspace')
      showToast(label)
    })
    .catch((err: Error) =>
      showToast(pickText(locale, `跳转失败：${err.message || err}`, `Focus failed: ${err.message || err}`), 'err')
    )
}

async function saveCurrentNoteDraft(): Promise<boolean> {
  const locale = getLocale()
  const card = getSelectedCard()
  if (!card || !state.noteDraft || state.noteDraft.missionKey !== card.key || state.savingNote) {
    return false
  }
  const draft = state.noteDraft
  const promptBlocks: PromptBlockInput[] = draft.promptBlocks
    .map((p) => ({
      ...(p.id ? { id: p.id } : {}),
      ...(p.title.trim() ? { title: p.title.trim() } : {}),
      content: p.content.trim()
    }))
    .filter((p) => p.content.length > 0)

  state.savingNote = true
  syncNoteDirtyIndicators()
  try {
    const res = await orca.plugin.request('mission.saveNote', {
      missionKey: card.key,
      docUrl: draft.docUrl.trim(),
      notes: draft.notes,
      promptBlocks
    })
    if (!res?.ok) {
      showToast(
        res?.message || pickText(locale, '保存笔记失败', 'Failed to save note'),
        'err'
      )
      return false
    }
    state.savingNote = false
    state.noteDraft = {
      missionKey: card.key,
      docUrl: res.note?.docUrl ?? draft.docUrl.trim(),
      notes: res.note?.notes ?? draft.notes,
      promptBlocks: (res.note?.promptBlocks ?? []).map((p) => ({
        id: p.id,
        title: p.title || '',
        content: p.content
      })),
      dirty: false
    }
    showToast(res.deleted ? t(locale, 'note.clearedDeleted') : t(locale, 'note.saved'))
    await loadSnapshot(false, false)
    return true
  } catch (err) {
    showToast(
      pickText(
        locale,
        `保存失败：${err instanceof Error ? err.message : String(err)}`,
        `Save failed: ${err instanceof Error ? err.message : String(err)}`
      ),
      'err'
    )
    return false
  } finally {
    state.savingNote = false
    syncNoteDirtyIndicators()
  }
}

async function openMissionNoteFile(missionKey: string, createIfMissing = true): Promise<void> {
  const locale = getLocale()
  if (state.noteDraft && state.noteDraft.missionKey === missionKey && state.noteDraft.dirty) {
    const saved = await saveCurrentNoteDraft()
    if (!saved) return
  }
  try {
    const res = await orca.plugin.request('mission.openNoteFile', {
      missionKey,
      createIfMissing
    })
    if (!res?.ok) {
      showToast(res?.message || t(locale, 'worker.openNoteFailed'), 'err')
      return
    }
    showToast(res.message || t(locale, 'worker.openedNoteFile'))
    if (createIfMissing) {
      await loadSnapshot(false, false)
    }
  } catch (err) {
    showToast(
      pickText(
        locale,
        `打开失败：${err instanceof Error ? err.message : String(err)}`,
        `Open failed: ${err instanceof Error ? err.message : String(err)}`
      ),
      'err'
    )
  }
}

function moveCardToColumn(missionKey: string, column: MissionColumnId): void {
  const locale = getLocale()
  const card = state.snapshot?.missions.find((m) => m.key === missionKey)
  if (!card || card.column === column) return
  const prevColumn = card.column
  // Optimistic local move for instant drag-and-drop feel
  card.column = column
  renderBoard()
  if (state.selectedKey === missionKey) renderDrawer()

  void orca.plugin
    .request('mission.moveColumn', { missionKey, column })
    .then(() => {
      const colLabel = getColumnLabel(locale, column)
      showToast(
        pickText(locale, `已移动 ${missionKey} 到「${colLabel}」`, `Moved ${missionKey} to "${colLabel}"`)
      )
      return loadSnapshot(false, true)
    })
    .catch((err: Error) => {
      card.column = prevColumn
      renderBoard()
      if (state.selectedKey === missionKey) renderDrawer()
      showToast(
        pickText(locale, `移动失败：${err.message || err}`, `Move failed: ${err.message || err}`),
        'err'
      )
    })
}

function bindDelegatedEvents(): void {
  const root = document.getElementById('app')
  if (!root) return

  const searchEl = document.getElementById('mb-search') as HTMLInputElement | null
  if (searchEl) {
    searchEl.addEventListener('compositionstart', () => {
      isComposingSearch = true
    })
    searchEl.addEventListener('compositionend', () => {
      isComposingSearch = false
      state.search = searchEl.value
      renderClosedMatches()
      renderBoard()
    })
    searchEl.addEventListener('input', () => {
      if (isComposingSearch) return
      state.search = searchEl.value
      renderClosedMatches()
      renderBoard()
    })
  }

  // Drag & Drop column moves
  root.addEventListener('dragstart', (e) => {
    const cardEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('.mb-card[data-card-key]')
    if (!cardEl || !e.dataTransfer) return
    const key = cardEl.dataset.cardKey
    if (!key) return
    state.draggingCardKey = key
    cardEl.classList.add('dragging')
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', key)
  })

  root.addEventListener('dragend', () => {
    state.draggingCardKey = null
    document.querySelectorAll('.mb-card.dragging').forEach((el) => el.classList.remove('dragging'))
    document.querySelectorAll('.mb-col.drag-over').forEach((el) => el.classList.remove('drag-over'))
    flushPendingUpdateIfReady()
  })

  root.addEventListener('dragover', (e) => {
    const colEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('.mb-col[data-col-id]')
    if (!colEl || !state.draggingCardKey) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    document.querySelectorAll('.mb-col.drag-over').forEach((el) => {
      if (el !== colEl) el.classList.remove('drag-over')
    })
    colEl.classList.add('drag-over')
  })

  root.addEventListener('dragleave', (e) => {
    const colEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('.mb-col[data-col-id]')
    if (!colEl) return
    const related = e.relatedTarget as Node | null
    if (!related || !colEl.contains(related)) {
      colEl.classList.remove('drag-over')
    }
  })

  root.addEventListener('drop', (e) => {
    const colEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('.mb-col[data-col-id]')
    if (!colEl) return
    e.preventDefault()
    colEl.classList.remove('drag-over')
    const targetCol = colEl.dataset.colId as MissionColumnId | undefined
    const missionKey = state.draggingCardKey || e.dataTransfer?.getData('text/plain') || ''
    state.draggingCardKey = null
    if (missionKey && targetCol) {
      const card = state.snapshot?.missions.find((m) => m.key === missionKey)
      if (card && card.column !== targetCol) {
        state.hasPendingUpdate = false
        state.pendingUpdateSummary = null
        moveCardToColumn(missionKey, targetCol)
      } else {
        flushPendingUpdateIfReady()
      }
    } else {
      flushPendingUpdateIfReady()
    }
  })

  // Delegated click handlers
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    if (!target) return
    const locale = getLocale()

    const filterBtn = target.closest<HTMLElement>('[data-filter]')
    if (filterBtn?.dataset.filter) {
      state.filter = filterBtn.dataset.filter as QuickFilter
      savePrefs()
      renderTopbar()
      renderBoard()
      return
    }

    if (target.closest('#mb-jira-status-hint')) {
      showToast(t(locale, 'topbar.jiraDisconnectedHint'), 'ok', 6000)
      return
    }

    if (target.closest('#mb-dismiss-onboarding')) {
      state.onboardingDismissed = true
      saveOnboardingDismissed()
      renderOnboarding()
      return
    }

    if (target.closest('#mb-onboard-new-mission') || target.closest('#mb-new-mission')) {
      openNewMissionModal()
      return
    }

    if (target.closest('#mb-onboard-conventions') || target.closest('#mb-open-conv')) {
      openConventionsModal()
      return
    }

    if (target.closest('#mb-open-help')) {
      openHelpModal()
      return
    }

    if (target.closest('#mb-refresh')) {
      triggerManualRefresh()
      return
    }

    const reopenEl = target.closest<HTMLElement>('[data-reopen-key]')
    if (reopenEl?.dataset.reopenKey && reopenEl.dataset.reopenCol) {
      const missionKey = reopenEl.dataset.reopenKey
      const column = reopenEl.dataset.reopenCol as MissionColumnId
      const colLabel = getColumnLabel(locale, column)
      void orca.plugin
        .request('mission.moveColumn', { missionKey, column })
        .then(() => {
          state.selectedKey = missionKey
          state.noteDraft = null
          showToast(t(locale, 'worker.reopenedToast', { key: missionKey, column: colLabel }))
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `拉回失败：${err.message || err}`, `Move failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const openWtEl = target.closest<HTMLElement>('[data-open-wt]')
    if (openWtEl?.dataset.openWt) {
      e.stopPropagation()
      const workspaceId = openWtEl.dataset.openWt
      void orca.plugin
        .request('worktree.open', { workspaceId })
        .then(() => showToast(pickText(locale, '已切换到目标工作区', 'Switched to workspace')))
        .catch((err: Error) =>
          showToast(
            pickText(locale, `切换失败：${err.message || err}`, `Switch failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const cardNewSessionEl = target.closest<HTMLElement>('[data-card-new-session]')
    if (cardNewSessionEl?.dataset.cardNewSession) {
      e.stopPropagation()
      const missionKey = cardNewSessionEl.dataset.cardNewSession
      const card = state.snapshot?.missions.find((m) => m.key === missionKey)
      if (!card) return
      if (card.worktrees.length === 1) {
        const wt = card.worktrees[0]
        launchNewSession({
          missionKey: card.key,
          worktreeId: wt.workspaceListId || wt.id,
          repoName: wt.repoName
        })
      } else if (card.worktrees.length > 1) {
        if (state.selectedKey !== card.key) state.noteDraft = null
        state.selectedKey = card.key
        state.drawerTab = 'sessions'
        state.newSessionFormKey = card.key
        renderBoard()
        renderDrawer()
        const wtSel = document.getElementById('mb-ns-wt') as HTMLSelectElement | null
        wtSel?.focus()
      }
      return
    }

    const wtNewSessionEl = target.closest<HTMLElement>('[data-new-session-wt]')
    if (wtNewSessionEl?.dataset.newSessionWt) {
      e.stopPropagation()
      launchNewSession({
        missionKey: wtNewSessionEl.dataset.missionKey || state.selectedKey || undefined,
        worktreeId: wtNewSessionEl.dataset.newSessionWt,
        repoName: wtNewSessionEl.dataset.wtRepo || undefined
      })
      return
    }

    const jumpAgentEl = target.closest<HTMLElement>('[data-jump-agent]')
    if (jumpAgentEl) {
      e.stopPropagation()
      focusAgentFromEl(jumpAgentEl)
      return
    }

    const focusAgentEl = target.closest<HTMLElement>('[data-focus-agent]')
    if (focusAgentEl) {
      focusAgentFromEl(focusAgentEl)
      return
    }

    const openExtEl = target.closest<HTMLElement>('[data-open-ext]')
    if (openExtEl?.dataset.openExt) {
      if (orca.shell) void orca.shell.openExternal(openExtEl.dataset.openExt)
      return
    }

    const gitDetailEl = target.closest<HTMLElement>('[data-git-detail]')
    if (gitDetailEl?.dataset.gitDetail) {
      e.stopPropagation()
      const wtId = gitDetailEl.dataset.gitDetail
      if (state.expandedGitWtId === wtId) {
        state.expandedGitWtId = null
        renderDrawer()
        return
      }
      state.expandedGitWtId = wtId
      state.gitDetailLoadingWtId = wtId
      renderDrawer()
      void orca.plugin
        .request('worktree.gitDetail', { worktreeId: wtId })
        .then((detail) => {
          state.gitDetailByWt[wtId] = detail
        })
        .catch((err: Error) =>
          showToast(
            pickText(
              locale,
              `读取提交失败：${err.message || err}`,
              `Failed to load Git detail: ${err.message || err}`
            ),
            'err'
          )
        )
        .finally(() => {
          state.gitDetailLoadingWtId = null
          renderDrawer()
        })
      return
    }

    const openChangesEl = target.closest<HTMLElement>('[data-open-changes]')
    if (openChangesEl?.dataset.openChanges) {
      e.stopPropagation()
      const wtId = openChangesEl.dataset.openChanges
      void orca.plugin
        .request('worktree.openChanges', { worktreeId: wtId })
        .then((res) =>
          showToast(res?.message || pickText(locale, '已打开变更 Diff', 'Opened changes diff'))
        )
        .catch((err: Error) =>
          showToast(
            pickText(locale, `打开失败：${err.message || err}`, `Open failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const openFileDiffEl = target.closest<HTMLElement>('[data-open-file-diff]')
    if (openFileDiffEl?.dataset.openFileDiff && openFileDiffEl.dataset.filePath) {
      e.stopPropagation()
      const wtId = openFileDiffEl.dataset.openFileDiff
      const filePath = openFileDiffEl.dataset.filePath
      void orca.plugin
        .request('worktree.openChanges', { worktreeId: wtId, filePath })
        .then((res) =>
          showToast(res?.message || t(locale, 'worker.openedFileDiff', { filePath }))
        )
        .catch((err: Error) =>
          showToast(
            pickText(locale, `打开失败：${err.message || err}`, `Open failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const cleanWtEl = target.closest<HTMLElement>('[data-clean-wt]')
    if (cleanWtEl?.dataset.cleanWt) {
      const worktreeId = cleanWtEl.dataset.cleanWt
      if (state.confirmCleanWtId !== worktreeId) {
        state.confirmCleanWtId = worktreeId
        renderDrawer()
        if (confirmCleanTimer) window.clearTimeout(confirmCleanTimer)
        confirmCleanTimer = window.setTimeout(() => {
          confirmCleanTimer = null
          if (state.confirmCleanWtId === worktreeId) {
            state.confirmCleanWtId = null
            renderDrawer()
          }
        }, 4500)
        showToast(
          pickText(
            locale,
            '请再次点击「确认清理？」执行安全清理（4 秒后自动取消）',
            'Click "Confirm Cleanup?" again to remove this worktree (auto-cancels in 4s)'
          )
        )
        return
      }
      state.confirmCleanWtId = null
      if (confirmCleanTimer) {
        window.clearTimeout(confirmCleanTimer)
        confirmCleanTimer = null
      }
      showToast(
        pickText(
          locale,
          '正在核验 Git 状态并安全清理工作区…',
          'Verifying Git state and cleaning worktree…'
        )
      )
      void orca.plugin
        .request('mission.cleanupWorktree', { worktreeId })
        .then((res) => {
          if (!res?.ok) {
            if (res?.detail) {
              state.gitDetailByWt[worktreeId] = res.detail
              state.expandedGitWtId = worktreeId
            } else {
              state.expandedGitWtId = worktreeId
              state.gitDetailLoadingWtId = worktreeId
              void orca.plugin
                .request('worktree.gitDetail', { worktreeId })
                .then((detail) => {
                  state.gitDetailByWt[worktreeId] = detail
                })
                .catch(() => {})
                .finally(() => {
                  state.gitDetailLoadingWtId = null
                  renderDrawer()
                })
            }
            showToast(res?.message || pickText(locale, '已拦截清理', 'Cleanup blocked'), 'err')
            return loadSnapshot(true)
          }
          showToast(res?.message || t(locale, 'cleanup.removedOk'), 'ok')
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `清理失败：${err.message || err}`, `Cleanup failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const tabBtn = target.closest<HTMLElement>('[data-tab]')
    if (tabBtn?.dataset.tab) {
      state.drawerTab = tabBtn.dataset.tab as UiState['drawerTab']
      renderDrawer()
      return
    }

    if (target.closest('#mb-close-drawer')) {
      state.selectedKey = null
      state.noteDraft = null
      renderBoard()
      renderDrawer()
      return
    }

    if (target.closest('#mb-open-note-file') || target.closest('#mb-header-open-note')) {
      const card = getSelectedCard()
      if (!card) return
      const btn = target.closest<HTMLElement>('#mb-open-note-file')
      const createIfMissing = btn ? btn.dataset.createMissing === '1' : false
      void openMissionNoteFile(card.key, createIfMissing)
      return
    }

    if (target.closest('#mb-open-draft-doc')) {
      const url = state.noteDraft?.docUrl.trim() || getSelectedCard()?.docUrl.trim() || ''
      if (url && orca.shell) void orca.shell.openExternal(url)
      return
    }

    if (target.closest('#mb-add-prompt-block')) {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      const newIdx = draft.promptBlocks.length
      draft.promptBlocks.push({
        id: `prompt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: '',
        content: ''
      })
      draft.dirty = true
      renderDrawer()
      const nextTextarea = document.querySelector<HTMLTextAreaElement>(
        `textarea[data-prompt-content="${newIdx}"]`
      )
      nextTextarea?.focus()
      return
    }

    const delPromptEl = target.closest<HTMLElement>('[data-del-prompt-idx]')
    if (delPromptEl?.dataset.delPromptIdx !== undefined) {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      const idx = Number(delPromptEl.dataset.delPromptIdx)
      if (Number.isInteger(idx) && idx >= 0 && idx < draft.promptBlocks.length) {
        draft.promptBlocks.splice(idx, 1)
        draft.dirty = true
        renderDrawer()
      }
      return
    }

    if (target.closest('#mb-delete-mission')) {
      const card = getSelectedCard()
      if (!card || state.deletingMissionKey) return
      state.deleteModalKey = card.key
      renderModal()
      return
    }

    if (target.closest('#mb-confirm-delete-mission')) {
      const btn = target.closest<HTMLElement>('#mb-confirm-delete-mission')
      const key = btn?.dataset.deleteKey || state.deleteModalKey
      if (!key || state.deletingMissionKey) return
      state.deletingMissionKey = key
      renderModal()
      void orca.plugin
        .request('mission.deleteLocal', { missionKey: key, forceWorktrees: true })
        .then((res) => {
          state.deletingMissionKey = null
          state.deleteModalKey = null
          if (res?.ok && state.selectedKey === key) {
            state.selectedKey = null
            state.noteDraft = null
          }
          renderModal()
          renderDrawer()
          showToast(
            res?.message || pickText(locale, '已删除本地任务', 'Deleted local mission data'),
            res?.ok ? 'ok' : 'err'
          )
          return loadSnapshot(true, true)
        })
        .catch((err: Error) => {
          state.deletingMissionKey = null
          renderModal()
          showToast(
            pickText(locale, `删除失败：${err.message || err}`, `Delete failed: ${err.message || err}`),
            'err'
          )
        })
      return
    }

    if (target.closest('#mb-toggle-subworkers')) {
      state.showSubWorkers = !state.showSubWorkers
      savePrefs()
      renderDrawer()
      return
    }

    if (target.closest('#mb-toggle-new-session')) {
      const card = getSelectedCard()
      if (!card) return
      state.newSessionFormKey = card.key
      renderDrawer()
      const wtSel = document.getElementById('mb-ns-wt') as HTMLSelectElement | null
      wtSel?.focus()
      return
    }

    if (target.closest('#mb-ns-cancel')) {
      state.newSessionFormKey = null
      renderDrawer()
      return
    }

    if (target.closest('#mb-ns-fill-ctx')) {
      const card = getSelectedCard()
      const promptEl = document.getElementById('mb-ns-prompt') as HTMLTextAreaElement | null
      if (!card || !promptEl) return
      promptEl.value = buildNewSessionContextPrompt(card, locale)
      promptEl.focus()
      return
    }

    if (target.closest('#mb-go-create-wt-agent')) {
      state.drawerTab = 'worktrees'
      renderDrawer()
      const checkbox = document.getElementById('mb-wt-launch-agent') as HTMLInputElement | null
      const box = document.getElementById('mb-wt-agent-opts')
      if (checkbox) checkbox.checked = true
      if (box) box.classList.remove('mb-hidden')
      const repoSel = document.getElementById('mb-wt-repo') as HTMLSelectElement | null
      repoSel?.focus()
      return
    }

    if (target.closest('#mb-toggle-shipped')) {
      const card = getSelectedCard()
      if (!card) return
      const nextShipped = !card.shippedMarked
      void orca.plugin
        .request('mission.toggleShipped', { missionKey: card.key, shipped: nextShipped })
        .then(() => {
          showToast(
            nextShipped
              ? t(locale, 'worker.markedShippedToast')
              : t(locale, 'worker.unmarkedShippedToast')
          )
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `操作失败：${err.message || err}`, `Action failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    if (target.closest('#mb-link-submit')) {
      const btn = target.closest<HTMLElement>('#mb-link-submit')
      const wtId = btn?.dataset.wt
      const keyInput = document.getElementById('mb-link-key') as HTMLInputElement | null
      const targetKey = keyInput?.value.trim()
      if (!wtId || !targetKey) return
      void orca.plugin
        .request('mission.linkWorktree', { worktreeId: wtId, missionKey: targetKey })
        .then(() => {
          state.selectedKey = targetKey.toUpperCase()
          state.noteDraft = null
          showToast(t(locale, 'worker.linkedToast', { key: targetKey.toUpperCase() }))
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `绑定失败：${err.message || err}`, `Link failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    if (target.closest('#mb-resume-only-open')) {
      const card = getSelectedCard()
      if (!card) return
      const wtSel = document.getElementById('mb-resume-wt') as HTMLSelectElement | null
      const worktreeId = wtSel?.value || undefined
      void orca.plugin
        .request('mission.resume', {
          missionKey: card.key,
          ...(worktreeId ? { worktreeId } : {}),
          launchAgent: false
        })
        .then(() => {
          showToast(t(locale, 'worker.resumedToast'))
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `唤醒失败：${err.message || err}`, `Resume failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const sendPromptEl = target.closest<HTMLElement>('[data-send-prompt-idx]')
    if (sendPromptEl?.dataset.sendPromptIdx !== undefined) {
      const card = getSelectedCard()
      const idx = Number(sendPromptEl.dataset.sendPromptIdx)
      const draft = card ? ensureNoteDraft(card) : null
      const block = draft?.promptBlocks[idx]
      const wtSel = document.getElementById('mb-prompt-wt') as HTMLSelectElement | null
      const agentSel = document.getElementById('mb-prompt-agent') as HTMLSelectElement | null
      if (!card || !block || !wtSel?.value) return
      const promptText = block.content.trim()
      if (!promptText) {
        showToast(
          pickText(locale, 'Prompt 内容为空，请先输入内容', 'Prompt content is empty'),
          'err'
        )
        return
      }
      const agent = agentSel?.value || getDefaultAgent()
      void orca.plugin
        .request('mission.sendPrompt', {
          missionKey: card.key,
          worktreeId: wtSel.value,
          agent,
          prompt: promptText
        })
        .then(() =>
          showToast(
            pickText(
              locale,
              `已将 ${block.title.trim() || `Prompt #${idx + 1}`} 发送到 ${agent}`,
              `Sent ${block.title.trim() || `Prompt #${idx + 1}`} to ${agent}`
            )
          )
        )
        .catch((err: Error) =>
          showToast(
            pickText(locale, `发送失败：${err.message || err}`, `Send failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    // Modal actions
    if (
      target.closest('#mb-close-modal') ||
      target.closest('#mb-cancel-modal') ||
      target.id === 'mb-modal-bg'
    ) {
      if (state.deletingMissionKey) return
      closeAllModals()
      return
    }

    if (target.closest('#mb-autofill-conv')) {
      if (!state.snapshot) return
      const currentRows = readConventionsFromDom()
      const existingNames = new Set(
        currentRows
          .map((c) => c.repoName.trim().toLowerCase())
          .filter(Boolean)
      )
      const gitRepos = state.snapshot.repos.filter((r) => r.kind === 'git')
      const added: RepoConvention[] = []
      for (const repo of gitRepos) {
        const key = repo.name.trim().toLowerCase()
        if (!key || existingNames.has(key)) continue
        existingNames.add(key)
        added.push({
          repoName: repo.name.trim(),
          baseBranch: repo.defaultBaseBranch?.trim() || 'main',
          branchTemplate: repo.branchTemplate?.trim() || '{KEY}'
        })
      }
      if (added.length === 0) {
        showToast(t(locale, 'modal.conventions.autofillNone'))
        return
      }
      state.conventionsDraft = [...currentRows, ...added]
      renderModal()
      showToast(t(locale, 'modal.conventions.autofillAdded', { count: added.length }))
      return
    }

    if (target.closest('#mb-add-conv-row')) {
      if (!state.snapshot) return
      const currentRows = readConventionsFromDom()
      state.conventionsDraft = [
        ...currentRows,
        {
          repoName: '',
          baseBranch: 'main',
          branchTemplate: '{KEY}'
        }
      ]
      renderModal()
      return
    }

    const delConvEl = target.closest<HTMLElement>('[data-del-conv]')
    if (delConvEl?.dataset.delConv && state.snapshot) {
      const idx = Number(delConvEl.dataset.delConv)
      const currentRows = readConventionsFromDom()
      if (Number.isInteger(idx) && idx >= 0 && idx < currentRows.length) {
        currentRows.splice(idx, 1)
      }
      state.conventionsDraft = currentRows
      renderModal()
      return
    }

    if (target.closest('#mb-save-conv')) {
      const currentRows = readConventionsFromDom()
      const conventions: RepoConvention[] = currentRows
        .map((r) => ({
          repoName: r.repoName.trim(),
          baseBranch: r.baseBranch.trim() || 'main',
          branchTemplate: r.branchTemplate.trim() || '{KEY}'
        }))
        .filter((r) => r.repoName.length > 0)
      void orca.plugin
        .request('conventions.save', { conventions })
        .then(() => {
          state.showConventionsModal = false
          state.conventionsDraft = null
          renderModal()
          showToast(t(locale, 'modal.conventions.saved'))
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `保存失败：${err.message || err}`, `Save failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    const cardEl = target.closest<HTMLElement>('[data-select-card]')
    if (cardEl?.dataset.selectCard) {
      if (state.selectedKey !== cardEl.dataset.selectCard) {
        state.noteDraft = null
      }
      state.selectedKey = cardEl.dataset.selectCard
      renderBoard()
      renderDrawer()
    }
  })

  // Delegated live input handlers for inline note & prompt editing (preserves focus/cursor/IME)
  root.addEventListener('input', (e) => {
    const target = e.target as HTMLElement | null
    if (!target) return

    if (target.id === 'mb-note-doc-url') {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      draft.docUrl = (target as HTMLInputElement).value
      draft.dirty = true
      syncNoteDirtyIndicators()
      return
    }

    if (target.id === 'mb-note-body') {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      draft.notes = (target as HTMLTextAreaElement).value
      draft.dirty = true
      syncNoteDirtyIndicators()
      return
    }

    if (target instanceof HTMLInputElement && target.dataset.promptTitle !== undefined) {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      const idx = Number(target.dataset.promptTitle)
      if (draft.promptBlocks[idx]) {
        draft.promptBlocks[idx].title = target.value
        draft.dirty = true
        syncNoteDirtyIndicators()
      }
      return
    }

    if (target instanceof HTMLTextAreaElement && target.dataset.promptContent !== undefined) {
      const card = getSelectedCard()
      if (!card) return
      const draft = ensureNoteDraft(card)
      const idx = Number(target.dataset.promptContent)
      if (draft.promptBlocks[idx]) {
        draft.promptBlocks[idx].content = target.value
        draft.dirty = true
        syncNoteDirtyIndicators()
      }
    }
  })

  // Delegated change handlers
  root.addEventListener('change', (e) => {
    const target = e.target as HTMLElement | null
    if (!target) return

    if (target.id === 'mb-move-col' && state.selectedKey) {
      const col = (target as HTMLSelectElement).value as MissionColumnId
      moveCardToColumn(state.selectedKey, col)
      return
    }

    if (target.id === 'mb-wt-repo' && state.selectedKey) {
      const sel = target as HTMLSelectElement
      const opt = sel.selectedOptions[0]
      if (!opt) return
      const baseInput = document.getElementById('mb-wt-base') as HTMLInputElement | null
      const branchInput = document.getElementById('mb-wt-branch') as HTMLInputElement | null
      if (baseInput && opt.dataset.base) baseInput.value = opt.dataset.base
      if (branchInput && opt.dataset.tpl) {
        branchInput.value = renderTemplatePreview(opt.dataset.tpl, state.selectedKey)
      }
      return
    }

    if (target.id === 'mb-wt-launch-agent') {
      const checked = (target as HTMLInputElement).checked
      const box = document.getElementById('mb-wt-agent-opts')
      if (box) box.classList.toggle('mb-hidden', !checked)
    }
  })

  // Delegated form submit handlers
  root.addEventListener('submit', (e) => {
    const form = e.target as HTMLFormElement | null
    if (!form) return
    const locale = getLocale()

    if (form.id === 'mb-note-form') {
      e.preventDefault()
      void saveCurrentNoteDraft()
      return
    }

    if (form.id === 'mb-new-session-form') {
      e.preventDefault()
      const card = getSelectedCard()
      const wtSel = document.getElementById('mb-ns-wt') as HTMLSelectElement | null
      const agentSel = document.getElementById('mb-ns-agent') as HTMLSelectElement | null
      const promptEl = document.getElementById('mb-ns-prompt') as HTMLTextAreaElement | null
      if (!card || !wtSel?.value) return
      const repoName = wtSel.selectedOptions[0]?.dataset.repo || undefined
      launchNewSession({
        missionKey: card.key,
        worktreeId: wtSel.value,
        repoName,
        agent: agentSel?.value || getDefaultAgent(),
        prompt: promptEl?.value || ''
      })
      return
    }

    if (form.id === 'mb-add-wt-form') {
      e.preventDefault()
      if (state.creatingWorktree) return
      const card = getSelectedCard()
      const wtRepoEl = document.getElementById('mb-wt-repo') as HTMLSelectElement | null
      if (!card || !wtRepoEl) return
      const opt = wtRepoEl.selectedOptions[0]
      if (!opt) return
      const baseBranch = (document.getElementById('mb-wt-base') as HTMLInputElement).value.trim()
      const branch = (document.getElementById('mb-wt-branch') as HTMLInputElement).value.trim()
      const name = (document.getElementById('mb-wt-name') as HTMLInputElement).value.trim()
      const launchAgent = Boolean(
        (document.getElementById('mb-wt-launch-agent') as HTMLInputElement | null)?.checked
      )
      const agent =
        (document.getElementById('mb-wt-agent') as HTMLSelectElement | null)?.value ||
        getDefaultAgent()
      const prompt =
        (document.getElementById('mb-wt-prompt') as HTMLTextAreaElement | null)?.value.trim() || ''

      state.creatingWorktree = true
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')
      if (submitBtn) submitBtn.disabled = true

      const repoLabel = opt.dataset.name || opt.value
      showToast(
        launchAgent
          ? pickText(
              locale,
              `正在创建 ${repoLabel} / ${branch} 并启动 ${agent}…`,
              `Creating ${repoLabel} / ${branch} and starting ${agent}…`
            )
          : pickText(
              locale,
              `正在按规范创建 ${repoLabel} / ${branch}…`,
              `Creating ${repoLabel} / ${branch}…`
            )
      )
      void orca.plugin
        .request('mission.addWorktree', {
          missionKey: card.key,
          repoId: opt.value,
          repoName: repoLabel,
          baseBranch: baseBranch || 'main',
          branch: branch || card.key,
          name: name || card.key,
          ...(launchAgent ? { launchAgent: true, agent } : {}),
          ...(launchAgent && prompt ? { prompt } : {})
        })
        .then((res) => {
          showToast(res?.message || pickText(locale, '工作区创建成功', 'Worktree created'))
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `创建失败：${err.message || err}`, `Create failed: ${err.message || err}`),
            'err'
          )
        )
        .finally(() => {
          state.creatingWorktree = false
          if (submitBtn && submitBtn.isConnected) {
            submitBtn.disabled = (state.snapshot?.repos.length ?? 0) === 0
          }
        })
      return
    }

    if (form.id === 'mb-park-form') {
      e.preventDefault()
      const card = getSelectedCard()
      if (!card) return
      const blockedBy = (document.getElementById('mb-park-blocked') as HTMLInputElement).value
      const summary = (document.getElementById('mb-park-summary') as HTMLTextAreaElement).value
      const mocked = (document.getElementById('mb-park-mocked') as HTMLInputElement).value
      const nextStep = (document.getElementById('mb-park-next') as HTMLInputElement).value
      const writeHandoffFile = (
        document.getElementById('mb-park-handoff-file') as HTMLInputElement
      ).checked

      void orca.plugin
        .request('mission.park', {
          missionKey: card.key,
          blockedBy,
          summary,
          mocked,
          nextStep,
          writeHandoffFile
        })
        .then((res) => {
          const count = res?.updatedCount ?? 0
          showToast(
            pickText(
              locale,
              `已挂起并更新 ${count} 个工作区断点`,
              `Parked mission and updated ${count} worktree(s)`
            )
          )
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `挂起失败：${err.message || err}`, `Park failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    if (form.id === 'mb-resume-form') {
      e.preventDefault()
      const card = getSelectedCard()
      if (!card) return
      const wtSel = document.getElementById('mb-resume-wt') as HTMLSelectElement | null
      const agentSel = document.getElementById('mb-resume-agent') as HTMLSelectElement | null
      const extra = (document.getElementById('mb-resume-extra') as HTMLInputElement | null)?.value
      const worktreeId = wtSel?.value || undefined
      void orca.plugin
        .request('mission.resume', {
          missionKey: card.key,
          ...(worktreeId ? { worktreeId } : {}),
          launchAgent: true,
          agent: agentSel?.value || getDefaultAgent(),
          extraNote: extra || ''
        })
        .then(() => {
          showToast(
            pickText(
              locale,
              '已唤醒工作区并注入断点上下文启动 Agent',
              'Resumed workspace and launched agent with handoff context'
            )
          )
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `唤醒失败：${err.message || err}`, `Resume failed: ${err.message || err}`),
            'err'
          )
        )
      return
    }

    if (form.id === 'mb-new-mission-form') {
      e.preventDefault()
      const key = (document.getElementById('mb-nm-key') as HTMLInputElement).value.trim()
      const title = (document.getElementById('mb-nm-title') as HTMLInputElement).value.trim()
      const column = (document.getElementById('mb-nm-col') as HTMLSelectElement)
        .value as MissionColumnId
      if (!key) return
      void orca.plugin
        .request('mission.createCampaign', { key, title, column })
        .then((res) => {
          state.showNewMissionModal = false
          state.selectedKey = res?.key || key.toUpperCase()
          state.noteDraft = null
          renderModal()
          showToast(
            pickText(
              locale,
              `已创建任务 ${state.selectedKey}`,
              `Created mission ${state.selectedKey}`
            )
          )
          return loadSnapshot(false)
        })
        .catch((err: Error) =>
          showToast(
            pickText(locale, `创建失败：${err.message || err}`, `Create failed: ${err.message || err}`),
            'err'
          )
        )
    }
  })
}

async function boot(): Promise<void> {
  injectStyles()
  document.body.innerHTML = '<div id="app"></div>'
  mountShell()
  bindDelegatedEvents()

  // Settle custom editor document session cleanly without mutating the marker file
  const docSession = orca.document ? await orca.document.session().catch(() => null) : null

  const disposables = [
    orca.plugin.on('board.updated', (payload) => {
      const currentTs = state.snapshot?.generatedAt ?? 0
      if (payload?.generatedAt && payload.generatedAt <= currentTs) {
        return
      }
      // Only defer sync during active drag-and-drop or while a modal dialog is open;
      // topbar search focus & open drawer stay intact while #mb-board updates silently.
      if (state.draggingCardKey || isAnyModalOpen()) {
        const incomingSummary = payload?.changeSummary?.trim() || null
        const nextSummary = incomingSummary ?? state.pendingUpdateSummary
        const changed = !state.hasPendingUpdate || state.pendingUpdateSummary !== nextSummary
        state.hasPendingUpdate = true
        state.pendingUpdateSummary = nextSummary
        if (changed) {
          renderTopbar()
        }
        return
      }
      void loadSnapshot(false, true)
    }),
    orca.plugin.on('board.focusMission', (payload) => {
      if (payload?.key) {
        focusMissionCard(payload.key, { openNewSession: Boolean(payload.openNewSession) })
      }
    }),
    orca.on('theme', () => {
      // Orca updates --orca-* variables and html.light/dark automatically; no full rerender needed
    })
  ]

  window.addEventListener('pagehide', () => {
    docSession?.dispose()
    for (const d of disposables) d.dispose()
  })

  window.addEventListener('keydown', (e) => {
    const active = document.activeElement
    const typing =
      active?.tagName === 'INPUT' ||
      active?.tagName === 'TEXTAREA' ||
      active?.tagName === 'SELECT'

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      if (state.drawerTab === 'notes' && state.noteDraft?.dirty) {
        e.preventDefault()
        void saveCurrentNoteDraft()
        return
      }
    }

    if (e.key === '/' && !typing && !isAnyModalOpen() && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      document.getElementById('mb-search')?.focus()
      return
    }

    if (e.key === '?' && !typing && !isAnyModalOpen() && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      openHelpModal()
      return
    }

    if (e.key === 'Escape') {
      if (state.deletingMissionKey) return
      if (isAnyModalOpen()) {
        closeAllModals()
      } else if (active?.id === 'mb-search' && state.search) {
        state.search = ''
        ;(active as HTMLInputElement).value = ''
        renderClosedMatches()
        renderBoard()
      } else if (state.selectedKey) {
        state.selectedKey = null
        state.noteDraft = null
        renderBoard()
        renderDrawer()
      }
      return
    }

    if (typing || isAnyModalOpen() || e.metaKey || e.ctrlKey || e.altKey) {
      return
    }

    if (e.key === 'r') {
      e.preventDefault()
      triggerManualRefresh()
    } else if (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4') {
      const map: Record<string, QuickFilter> = {
        '1': 'all',
        '2': 'with-wt',
        '3': 'live-agent',
        '4': 'waiting'
      }
      state.filter = map[e.key]
      savePrefs()
      renderTopbar()
      renderBoard()
    }
  })

  renderTopbar()
  renderBoard()
  // Reuse worker's primed snapshot for instant initial render; user clicks Refresh for forced full scan
  await loadSnapshot(false)
}

void boot()
