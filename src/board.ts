import { buildNewSessionContextPrompt } from './prompts'
import type {
  BoardSnapshot,
  MissionCard,
  MissionColumnId,
  PromptBlockInput,
  RepoConvention,
  WorktreeGitDetail
} from './protocol'

const COLUMNS: { id: MissionColumnId; label: string; hint: string; accent: string }[] = [
  { id: 'todo', label: '待开发', hint: 'Jira 待办 / 未开仓任务', accent: '#788296' },
  { id: 'doing', label: '开发中', hint: '活跃工作区与多仓战役', accent: '#3b82f6' },
  { id: 'waiting', label: '等后端 / 挂起', hint: '仅显示看板内手动挂起的任务', accent: '#d97706' },
  { id: 'testing', label: '联调 / 测试中', hint: '联调、待测与 Review', accent: '#0891b2' },
  { id: 'cleanup', label: '待清理', hint: '已合主干 / 标已上线 / 已废弃', accent: '#dc2626' }
]

const FALLBACK_AGENTS = ['claude', 'codex', 'antigravity']
const PREFS_STORAGE_KEY = 'mission-board.ui-prefs.v1'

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
  showCampaignModal: boolean
  deleteModalKey: string | null
  deletingMissionKey: string | null
  hasPendingUpdate: boolean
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

const initialPrefs = loadSavedPrefs()

const state: UiState = {
  snapshot: null,
  loading: true,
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
  showCampaignModal: false,
  deleteModalKey: null,
  deletingMissionKey: null,
  hasPendingUpdate: false,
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

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatRelative(ts: number): string {
  if (!ts) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  const day = Math.floor(hr / 24)
  if (day < 30) return `${day} 天前`
  return new Date(ts).toLocaleDateString('zh-CN')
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

function formatTimeLabel(ts: number): string {
  if (!ts) return '—'
  return `${formatClockTime(ts)} · ${formatRelative(ts)}`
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

function cleanMarkdownPreview(raw: string, maxLen = 180): string {
  const cleaned = (raw || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1)}…`
}

function showToast(text: string, tone: 'ok' | 'err' = 'ok'): void {
  state.toast = { text, tone }
  renderToast()
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastTimer = null
    state.toast = null
    renderToast()
  }, 3200)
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
  const dirty = Boolean(state.noteDraft?.dirty)
  const badge = document.getElementById('mb-note-dirty-badge')
  if (badge) badge.classList.toggle('mb-hidden', !dirty)
  const tabDot = document.getElementById('mb-notes-tab-dirty')
  if (tabDot) tabDot.classList.toggle('mb-hidden', !dirty)
  const saveBtn = document.getElementById('mb-save-note') as HTMLButtonElement | null
  if (saveBtn) {
    saveBtn.disabled = state.savingNote || !dirty
    saveBtn.textContent = state.savingNote ? '保存中…' : '保存笔记'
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

function isUserEditingOrModalOpen(): boolean {
  if (state.showConventionsModal || state.showCampaignModal || state.deleteModalKey) return true
  const active = document.activeElement
  if (!active) return false
  const tag = active.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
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

async function loadSnapshot(force = false, silent = false): Promise<void> {
  if (!silent) {
    state.loading = !state.snapshot
    state.error = null
    renderTopbar()
    renderWarnbar()
  }
  try {
    const snap = await orca.plugin.request('board.getSnapshot', { force })
    state.snapshot = snap
    state.hasPendingUpdate = false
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
    }
  } finally {
    state.loading = false
    renderTopbar()
    renderWarnbar()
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
      align-items: baseline;
      gap: 8px;
      margin-right: 4px;
    }
    .mb-brand-title {
      font-weight: 600;
      font-size: 14px;
      letter-spacing: -0.01em;
    }
    .mb-brand-meta {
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
    .mb-btn.danger {
      border-color: var(--mb-danger-border);
      color: var(--mb-danger-fg);
    }
    .mb-btn.sm { padding: 3px 8px; font-size: 11px; }
    .mb-btn:disabled { opacity: 0.5; cursor: not-allowed; }

    .mb-warnbar {
      padding: 6px 16px;
      background: var(--mb-wait-bg);
      border-bottom: 1px solid var(--mb-wait-border);
      font-size: 12px;
      color: var(--mb-wait-fg);
      flex-shrink: 0;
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
      width: 620px;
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
    .mb-toast {
      position: fixed;
      right: 18px;
      bottom: 18px;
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
  const isSelected = state.selectedKey === card.key
  const wtChips = card.worktrees
    .map((w) => {
      const chipText = w.branch ? `${w.repoName} · ${w.branch}` : w.repoName
      return `
      <button class="mb-wt-chip" data-open-wt="${esc(w.workspaceListId || w.id)}" title="点击切到 ${esc(chipText)}">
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
      badges.push(
        `<button class="mb-badge wait mb-badge-btn" data-jump-agent="${esc(waiting.sessionId)}" data-agent-wt="${esc(waiting.worktreeId)}" data-agent-kind="${esc(waiting.agent)}" data-term-id="${esc(waiting.terminalId || '')}" data-term-handle="${esc(waiting.terminalHandle || '')}" title="点击直接跳转到待回复会话：${esc(waiting.title)} (${esc(waiting.repoName)})">待回复 ${card.waitingAgentCount} ↗</button>`
      )
    }
  }
  if (card.openDoneAgentCount > 0) {
    const openDone = pickOpenAgent('done')
    if (openDone) {
      const hasUnread = card.unreadDoneAgentCount > 0
      badges.push(
        `<button class="mb-badge ${hasUnread ? 'open' : ''} mb-badge-btn" data-jump-agent="${esc(openDone.sessionId)}" data-agent-wt="${esc(openDone.worktreeId)}" data-agent-kind="${esc(openDone.agent)}" data-term-id="${esc(openDone.terminalId || '')}" data-term-handle="${esc(openDone.terminalHandle || '')}" title="点击直接跳转到已打开的会话：${esc(openDone.title)} (${esc(openDone.repoName)})">${hasUnread ? `未读 ${card.unreadDoneAgentCount}` : `空闲 ${card.openDoneAgentCount}`} ↗</button>`
      )
    }
  }
  if (card.activeAgentCount > 0) {
    const live = pickOpenAgent('working')
    if (live) {
      badges.push(
        `<button class="mb-badge live mb-badge-btn" data-jump-agent="${esc(live.sessionId)}" data-agent-wt="${esc(live.worktreeId)}" data-agent-kind="${esc(live.agent)}" data-term-id="${esc(live.terminalId || '')}" data-term-handle="${esc(live.terminalHandle || '')}" title="点击直接跳转到执行中的会话：${esc(live.title)} (${esc(live.repoName)})">● 执行 ${card.activeAgentCount} ↗</button>`
      )
    }
  }
  const anyDevelopOnly = card.worktrees.some(
    (w) => !w.isMainWorktree && w.gitState?.mergedToDevelop && !w.gitState?.mergedToMainRef
  )
  if (card.isZombie) {
    if (card.allWorktreesMerged && !card.hasDirtyWorktree) {
      badges.push(`<span class="mb-badge live">已合主分支 · 可清理</span>`)
    } else if (card.hasDirtyWorktree) {
      badges.push(`<span class="mb-badge zombie">有未提交 · 勿删</span>`)
    } else if (anyDevelopOnly) {
      badges.push(`<span class="mb-badge wait">仅合 develop · 勿删</span>`)
    } else {
      badges.push(`<span class="mb-badge wait">未合主分支 · 勿删</span>`)
    }
  } else {
    if (card.shippedMarked) {
      badges.push(`<span class="mb-badge live">已标记上线</span>`)
    } else if (card.jiraClosedWorkPending) {
      const pendingLabel =
        card.worktrees.length === 0
          ? `Jira ${card.issueStatus} · 待开仓`
          : card.allWorktreesMerged && card.hasDirtyWorktree
            ? `Jira ${card.issueStatus} · 有未提交`
            : card.allWorktreesMerged
              ? `Jira ${card.issueStatus} · 有未推送`
              : anyDevelopOnly
                ? `Jira ${card.issueStatus} · 仅合 develop`
                : `Jira ${card.issueStatus} · 未合主干`
      badges.push(
        `<span class="mb-badge wait" title="Jira 已标记为「${esc(card.issueStatus)}」，但本地仍有未完成/未合入主干的工作区">${esc(pendingLabel)}</span>`
      )
    } else if (card.allWorktreesMerged && !card.hasDirtyWorktree && card.worktrees.length > 0) {
      badges.push(`<span class="mb-badge live">已合主分支</span>`)
    } else if (anyDevelopOnly) {
      badges.push(`<span class="mb-badge wait">已合 develop</span>`)
    } else if (card.issueStatus) {
      badges.push(`<span class="mb-badge">${esc(card.issueStatus)}</span>`)
    }
  }
  if (card.promptBlocks.length > 0) {
    badges.push(`<span class="mb-badge">Prompt ×${card.promptBlocks.length}</span>`)
  }

  const progressText = card.isZombie ? card.zombieReason : cleanMarkdownPreview(card.latestProgress, 140)
  const footTime = card.latestMainSessionAt
    ? `主会话 ${formatClockTime(card.latestMainSessionAt)}`
    : formatRelative(card.updatedAt)
  const defaultAgent = getDefaultAgent()
  const newSessionBtn =
    card.worktrees.length > 0
      ? `<button class="mb-badge open mb-badge-btn" data-card-new-session="${esc(card.key)}" title="${esc(
          card.worktrees.length === 1
            ? `用默认 Agent (${defaultAgent}) 在 ${card.worktrees[0].repoName} 新开干净会话`
            : `此任务关联 ${card.worktrees.length} 个工作区，点击选择仓库与 Agent 新开会话`
        )}">+ 新会话</button>`
      : ''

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
        <span>${card.worktrees.length} 仓 · 主会话 ${card.mainSessionCount}${card.agents.length > card.mainSessionCount ? ` (+${card.agents.length - card.mainSessionCount}子)` : ''}</span>
        <span class="mb-card-foot-right">
          <span class="mb-mono" style="font-size:10.5px;">${esc(footTime)}</span>
          ${newSessionBtn}
        </span>
      </div>
    </div>
  `
}

function renderDrawerHtml(card: MissionCard, snap: BoardSnapshot): string {
  const defaultAgent = getDefaultAgent()
  const agentOptions = getAgentOptions()
  const columnOptions = COLUMNS.map(
    (c) =>
      `<option value="${c.id}" ${card.column === c.id ? 'selected' : ''}>${esc(c.label)}</option>`
  ).join('')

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
        ? `<div class="mb-muted">当前尚未关联任何 worktree，可在下方按仓库规范一键创建。</div>`
        : card.worktrees
            .map((w) => {
              const gs = w.gitState
              const gitBadges: string[] = []
              let cleanBtnLabel = '未合主分支'
              let canSafeClean = false
              if (gs?.checked) {
                if (gs.mergedToMainRef) {
                  gitBadges.push(
                    `<button class="mb-badge live mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看提交与合入详情">已合入主分支 ${esc(gs.mergedToMainRef)}</button>`
                  )
                  if (gs.dirtyCount === 0 && gs.unpushedCount === 0) {
                    canSafeClean = true
                    cleanBtnLabel = '安全清理'
                  } else {
                    cleanBtnLabel = gs.dirtyCount > 0 ? '有未提交' : '有未推送'
                  }
                } else if (gs.noOwnCommitsBaseRef) {
                  const behindText =
                    gs.behindMainCount > 0 ? `，落后 ${gs.behindMainCount} 提交` : ''
                  gitBadges.push(
                    `<button class="mb-badge mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看详情">尚无新提交（基于 ${esc(gs.noOwnCommitsBaseRef)}${behindText}）</button>`
                  )
                  if (gs.dirtyCount === 0) {
                    canSafeClean = true
                    cleanBtnLabel = '清理空工作区'
                  } else {
                    cleanBtnLabel = '有未提交'
                  }
                } else {
                  gitBadges.push(
                    `<button class="mb-badge wait mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看尚未合入主分支的 commit 列表">未合入主分支 ▾</button>`
                  )
                  cleanBtnLabel = gs.dirtyCount > 0 ? '有未提交' : '未合主分支'
                }
                if (gs.mergedToDevelop) {
                  gitBadges.push(
                    `<button class="mb-badge ${gs.mergedToMainRef ? '' : 'wait'} mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看 develop 合入记录">已合入 develop</button>`
                  )
                }
                if (gs.dirtyCount > 0) {
                  gitBadges.push(
                    `<button class="mb-badge zombie mb-badge-btn" data-open-changes="${esc(w.id)}" title="点击在 Orca 打开未提交文件的 Diff">未提交 ${gs.dirtyCount} 项 ↗</button>`
                  )
                } else {
                  gitBadges.push(
                    `<button class="mb-badge mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看当前 Git 改动与提交详情">工作区干净</button>`
                  )
                }
                if (gs.unpushedCount > 0) {
                  gitBadges.push(
                    `<button class="mb-badge wait mb-badge-btn" data-git-detail="${esc(w.id)}" title="点击查看未推送的 commit">未推送 ${gs.unpushedCount}</button>`
                  )
                }
              } else {
                cleanBtnLabel = '检查 Git'
              }
              const detail = state.expandedGitWtId === w.id ? state.gitDetailByWt[w.id] : null
              const isLoadingDetail =
                state.expandedGitWtId === w.id && state.gitDetailLoadingWtId === w.id
              const gitDetailHtml =
                state.expandedGitWtId === w.id
                  ? isLoadingDetail
                    ? `<div class="mb-muted" style="padding-top:4px;">正在读取 Git 改动与提交详情…</div>`
                    : detail
                      ? `<div style="border-top:1px solid var(--orca-border);padding-top:8px;margin-top:4px;display:flex;flex-direction:column;gap:6px;">
                          ${
                            detail.dirtyFiles.length > 0
                              ? `<div style="display:flex;flex-direction:column;gap:4px;">
                                  <div class="mb-row-line">
                                    <span style="font-size:11.5px;font-weight:600;color:var(--mb-danger-fg);">未提交文件 (${detail.dirtyFiles.length})</span>
                                    <button class="mb-btn sm primary" data-open-changes="${esc(w.id)}">打开全部 Diff</button>
                                  </div>
                                  ${detail.dirtyFiles
                                    .slice(0, 15)
                                    .map(
                                      (f) =>
                                        `<button class="mb-wt-chip" data-open-file-diff="${esc(w.id)}" data-file-path="${esc(f.path)}" title="点击在 Orca 打开该文件 Diff"><span>[${esc(f.status)}] ${esc(f.path)}</span></button>`
                                    )
                                    .join('')}
                                </div>`
                              : `<div class="mb-muted">工作区无未提交改动。</div>`
                          }
                          ${
                            detail.unpushedCommits.length > 0
                              ? `<div style="display:flex;flex-direction:column;gap:3px;padding-top:4px;">
                                  <span style="font-size:11.5px;font-weight:600;">未推送提交 (${detail.unpushedCommits.length})</span>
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
                            <span style="font-size:11.5px;font-weight:600;">未合入 ${esc(detail.mainRef)} 的提交 (${detail.unmergedCommits.length})</span>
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
                              : `<div class="mb-muted">相对 ${esc(detail.mainRef)} 无未合入独立提交。</div>`
                          }
                          ${
                            detail.developMergeLine
                              ? `<div class="mb-mono mb-muted" style="font-size:11px;">develop 合入：${esc(detail.developMergeLine)}</div>`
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
                <button class="mb-btn sm primary" data-open-wt="${esc(w.workspaceListId || w.id)}">打开工作区</button>
                <button class="mb-btn sm" data-new-session-wt="${esc(w.workspaceListId || w.id)}" data-mission-key="${esc(card.key)}" data-wt-repo="${esc(w.repoName)}" title="用默认 Agent (${esc(defaultAgent)}) 在 ${esc(w.repoName)} 新开干净会话">+ 新会话</button>
                <button class="mb-btn sm" data-git-detail="${esc(w.id)}" title="展开实时 Git 改动文件与提交详情">${
                  gs?.checked && gs.dirtyCount > 0 ? `查看改动 (${gs.dirtyCount})` : '查看改动'
                }</button>
                ${
                  !w.isMainWorktree && canSafeClean
                    ? `<button class="mb-btn sm danger" data-clean-wt="${esc(w.id)}" title="${isConfirmingClean ? '再次点击将真正移除此工作区' : '点击后需再次确认才会移除'}">${isConfirmingClean ? '确认移除？' : cleanBtnLabel}</button>`
                    : ''
                }
              </div>
            </div>
            <div class="mb-mono mb-muted">分支：${esc(w.branch)} · 状态：${esc(w.workspaceStatus)}</div>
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
                  return `<button class="mb-badge ${cls} mb-badge-btn" data-jump-agent="${esc(a.sessionId)}" data-agent-wt="${esc(a.worktreeId)}" data-agent-kind="${esc(a.agent)}" data-term-id="${esc(a.terminalId || '')}" data-term-handle="${esc(a.terminalHandle || '')}" title="定位 Agent 会话：${esc(a.title)}">Agent: ${esc(a.agent)} ↗</button>`
                })
                .join('')
              const termBtns = terms
                .map(
                  (t) =>
                    `<button class="mb-badge mb-badge-btn" data-jump-agent="" data-agent-wt="${esc(w.workspaceListId || w.id)}" data-term-id="${esc(t.terminalId || '')}" data-term-handle="${esc(t.handle)}" title="点击切到该工作区里开着的普通终端：${esc(t.title)}">终端: ${esc(t.title)} ↗</button>`
                )
                .join('')
              return `<div class="mb-badges">${agentBtns}${termBtns}</div>`
            })()}
            <div class="mb-muted" style="word-break:break-all;">${esc(w.path)}</div>
            ${w.comment ? `<div class="mb-muted">备注：${esc(w.comment)}</div>` : ''}
            ${gitDetailHtml}
          </div>`
            })
            .join('')

    const orphanLinkBox =
      card.source === 'orphan' && card.worktrees[0]
        ? `
        <div class="mb-form">
          <div class="mb-section-title">归并到 Jira / 战役</div>
          <div style="display:flex;gap:6px;">
            <input id="mb-link-key" placeholder="输入 Jira Key（如 PROJ-123）或战役名" />
            <button class="mb-btn primary" id="mb-link-submit" data-wt="${esc(card.worktrees[0].id)}">绑定</button>
          </div>
        </div>`
        : ''

    const firstPrompt = card.promptBlocks[0]?.content ?? ''

    tabContent = `
      <div>
        <div class="mb-section-title">关联工作区 (${card.worktrees.length})</div>
        <div style="display:flex;flex-direction:column;gap:8px;">${wtRows}</div>
      </div>
      ${orphanLinkBox}
      <form class="mb-form" id="mb-add-wt-form">
        <div class="mb-section-title">按仓库规范新增 Worktree</div>
        <div class="mb-field">
          <label>选择目标仓库</label>
          <select id="mb-wt-repo">${repoOptions}</select>
        </div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>Base 分支（按规范预填）</label>
            <input id="mb-wt-base" value="${esc(firstRepo?.defaultBaseBranch || 'main')}" />
          </div>
          <div class="mb-field">
            <label>新建分支名（按规范生成）</label>
            <input id="mb-wt-branch" value="${esc(defaultBranchPreview)}" />
          </div>
        </div>
        <div class="mb-field">
          <label>Worktree 显示名</label>
          <input id="mb-wt-name" value="${esc(card.key)}" />
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
          <input type="checkbox" id="mb-wt-launch-agent" />
          创建后立即启动 Agent
        </label>
        <div id="mb-wt-agent-opts" class="mb-hidden" style="display:flex;flex-direction:column;gap:8px;">
          <div class="mb-field">
            <label>启动 Agent</label>
            <select id="mb-wt-agent">${agentOpts}</select>
          </div>
          <div class="mb-field">
            <label>首条 Prompt（可选，已预填首个 Prompt 块）</label>
            <textarea id="mb-wt-prompt" placeholder="留空则仅打开 Agent 会话">${esc(firstPrompt)}</textarea>
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="mb-btn primary" ${snap.repos.length === 0 ? 'disabled' : ''}>创建并绑定到 ${esc(card.key)}</button>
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
        <div class="mb-section-title">挂起等后端 / 留存断点快照</div>
        <div class="mb-field">
          <label>卡在谁 / 等什么接口</label>
          <input id="mb-park-blocked" placeholder="例如：等待后端接口 /api/items 联调" value="${esc(h?.blockedBy || '')}" />
        </div>
        <div class="mb-field">
          <label>当前做到哪</label>
          <textarea id="mb-park-summary" placeholder="页面与交互逻辑已完成，等待真实接口联调">${esc(h?.summary || '')}</textarea>
        </div>
        <div class="mb-field">
          <label>当时 Mock 了什么（唤醒时强制先核对）</label>
          <input id="mb-park-mocked" placeholder="例如：先 mock 了列表数据与空态/错误态" value="${esc(h?.mocked || '')}" />
        </div>
        <div class="mb-field">
          <label>下次唤醒第一步</label>
          <input id="mb-park-next" placeholder="核对真实接口字段，移除 mock 并执行回归验证" value="${esc(h?.nextStep || '')}" />
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;">
          <input type="checkbox" id="mb-park-handoff-file" checked />
          同步写入各功能工作区根目录的 HANDOFF.md
        </label>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="submit" class="mb-btn warn">挂起到「等后端」</button>
        </div>
      </form>

      <form class="mb-form" id="mb-resume-form">
        <div class="mb-section-title">一键唤醒续做（自动注入断点 + 核对铁律）</div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>打开目标工作区</label>
            <select id="mb-resume-wt">${wtSelect || '<option value="">无关联工作区</option>'}</select>
          </div>
          <div class="mb-field">
            <label>启动 Agent</label>
            <select id="mb-resume-agent">${agentOpts}</select>
          </div>
        </div>
        <div class="mb-field">
          <label>本次唤醒补充说明（可选）</label>
          <input id="mb-resume-extra" placeholder="例如：测试环境接口已就绪，请替换 mock 开始联调" />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" class="mb-btn" id="mb-resume-only-open" ${card.worktrees.length === 0 ? 'disabled' : ''}>仅恢复状态并打开</button>
          <button type="submit" class="mb-btn primary" ${card.worktrees.length === 0 ? 'disabled' : ''}>唤醒并带断点启 Agent</button>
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
        <summary class="mb-details-summary">Jira 需求描述预览</summary>
        <div class="mb-details-body">
          <pre class="mb-pre" style="max-height:220px;">${esc(card.issueDescription.trim())}</pre>
        </div>
      </details>`
      : ''

    const promptCards =
      draft.promptBlocks.length === 0
        ? `<div class="mb-muted">暂无预设 Prompt 块，点击右上角「+ 新增 Prompt」即可添加可复用的 Agent 指令。</div>`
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
                placeholder="Prompt #${idx + 1} 标题（可选）"
                aria-label="Prompt ${idx + 1} 标题"
              />
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button type="button" class="mb-btn sm primary" data-send-prompt-idx="${idx}" ${card.worktrees.length === 0 ? 'disabled' : ''} title="${card.worktrees.length === 0 ? '请先添加关联工作区' : '将此 Prompt 发送到选定工作区的 Agent'}">发送到 Agent</button>
                <button type="button" class="mb-btn sm danger" data-del-prompt-idx="${idx}" title="删除此 Prompt 块">删</button>
              </div>
            </div>
            <textarea
              class="mb-autosize-sm"
              data-prompt-content="${idx}"
              placeholder="输入可复用的 Agent Prompt 内容…"
              aria-label="Prompt ${idx + 1} 内容"
              style="padding:6px 8px;border-radius:5px;border:1px solid var(--orca-input, var(--orca-border));background:var(--orca-card);font-family:var(--orca-font-mono, monospace);font-size:11.5px;outline:none;resize:vertical;"
            >${esc(p.content)}</textarea>
          </div>`
            )
            .join('')

    const fileHint = card.hasLocalNote
      ? `本地文件：${card.noteFileName || `${card.key}.md`}`
      : `按需保存：首次保存时写入 ${card.key}.md`

    tabContent = `
      ${jiraDescBlock}
      <form class="mb-form" id="mb-note-form">
        <div class="mb-row-line">
          <div style="display:flex;align-items:center;gap:6px;">
            <strong style="font-size:12.5px;">本地笔记 & 文档</strong>
            <span id="mb-note-dirty-badge" class="mb-badge wait ${draft.dirty ? '' : 'mb-hidden'}">未保存</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="mb-btn sm" id="mb-open-note-file" data-create-missing="1" title="在编辑器或系统默认应用中打开本地 Markdown 笔记">${card.hasLocalNote ? '打开 .md' : '新建并打开 .md'}</button>
            <button type="submit" class="mb-btn sm primary" id="mb-save-note" ${state.savingNote || !draft.dirty ? 'disabled' : ''}>${state.savingNote ? '保存中…' : '保存笔记'}</button>
          </div>
        </div>
        <div class="mb-field">
          <label for="mb-note-doc-url">PRD / 文档链接（可选）</label>
          <div style="display:flex;gap:6px;align-items:center;">
            <input id="mb-note-doc-url" type="url" placeholder="https://docs.example.com/prd" value="${esc(draft.docUrl)}" />
            ${
              draft.docUrl.trim()
                ? `<button type="button" class="mb-btn sm" id="mb-open-draft-doc" title="在浏览器中打开此文档链接">打开</button>`
                : ''
            }
          </div>
        </div>
        <div class="mb-field">
          <label for="mb-note-body">任务笔记（Markdown，Cmd/Ctrl+S 快捷保存）</label>
          <textarea
            id="mb-note-body"
            class="mb-autosize"
            placeholder="记录需求要点、接口约定、排查结论…（仅保存在本地 Markdown 文件）"
          >${esc(draft.notes)}</textarea>
        </div>
        <div class="mb-muted" style="font-size:11px;">${esc(fileHint)}</div>
      </form>
      <div>
        <div class="mb-row-line" style="margin-bottom:8px;">
          <div class="mb-section-title" style="margin:0;">结构化 Prompt 块 (${draft.promptBlocks.length})</div>
          <button type="button" class="mb-btn sm" id="mb-add-prompt-block">+ 新增 Prompt</button>
        </div>
        ${
          card.worktrees.length > 0
            ? `<div class="mb-grid2" style="margin-bottom:8px;">
                 <div class="mb-field">
                   <label for="mb-prompt-wt">目标工作区</label>
                   <select id="mb-prompt-wt">${wtSelect}</select>
                 </div>
                 <div class="mb-field">
                   <label for="mb-prompt-agent">目标 Agent</label>
                   <select id="mb-prompt-agent">${agentOpts}</select>
                 </div>
               </div>`
            : `<div class="mb-muted" style="margin-bottom:8px;">请先在「工作区」页签为该任务添加至少一个 worktree，即可一键发送 Prompt。</div>`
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
        ? `<div class="mb-muted">${
            subList.length > 0
              ? `当前没有主会话（已隐藏 ${subList.length} 个子 Worker 会话，可点击上方开关展开）。`
              : '当前无关联活跃或近期历史会话。'
          }</div>`
        : visibleAgents
            .map((a) => {
              const stateLabel =
                a.state === 'working'
                  ? '运行中'
                  : a.state === 'waiting' || a.state === 'blocked'
                    ? '待回复'
                    : a.state === 'done'
                      ? a.terminalHandle || a.terminalId
                        ? '已打开 · 空闲'
                        : '已完成'
                      : '历史'
              return `
          <div class="mb-row-card">
            <div class="mb-row-line">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <strong>${esc(a.agent)}</strong>
                <span class="mb-badge ${a.isMainSession ? 'live' : ''}">${a.isMainSession ? '主会话' : '子Worker'}</span>
                <span class="mb-badge ${a.state === 'working' ? 'live' : a.state === 'waiting' || a.state === 'blocked' ? 'wait' : ''}">${esc(stateLabel)}</span>
                <span class="mb-muted">· ${esc(a.repoName)}</span>
              </div>
              <button class="mb-btn sm ${a.terminalHandle || a.terminalId ? 'primary' : ''}" data-focus-agent="${esc(a.sessionId)}" data-agent-wt="${esc(a.worktreeId)}" data-agent-kind="${esc(a.agent)}" data-term-id="${esc(a.terminalId || '')}" data-term-handle="${esc(a.terminalHandle || '')}">${a.terminalHandle || a.terminalId ? '定位终端' : '恢复会话'}</button>
            </div>
            <div class="mb-mono mb-muted" style="font-size:11px;">最近活跃：${esc(formatTimeLabel(a.updatedAt))}</div>
            <div style="font-weight:500;">${esc(a.title)}</div>
            ${a.lastMessage ? `<div class="mb-muted">${esc(cleanMarkdownPreview(a.lastMessage, 180))}</div>` : ''}
          </div>`
            })
            .join('')

    const runRows =
      card.runs.length === 0
        ? ''
        : `
      <div>
        <div class="mb-section-title">关联 Orchestration Runs (${card.runs.length})</div>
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
        ? `主会话（按时间倒序，展示最近 ${mainList.length} / 共 ${totalMainCount} 条）`
        : `主会话（按时间倒序，共 ${totalMainCount} 条）`
    const hasWorktrees = card.worktrees.length > 0
    const showNewSessionForm =
      hasWorktrees && (state.newSessionFormKey === card.key || totalMainCount === 0)
    const wtSelect = card.worktrees
      .map(
        (w) =>
          `<option value="${esc(w.workspaceListId || w.id)}" data-repo="${esc(w.repoName)}">${esc(w.repoName)} · ${esc(w.branch)}</option>`
      )
      .join('')
    const defaultNewSessionPrompt = buildNewSessionContextPrompt(card)
    const newSessionFormHtml = showNewSessionForm
      ? `
      <form class="mb-form" id="mb-new-session-form" style="margin-bottom:10px;">
        <div class="mb-section-title">新开独立 Agent 会话（不改动任务列与断点）</div>
        <div class="mb-grid2">
          <div class="mb-field">
            <label>目标工作区</label>
            <select id="mb-ns-wt">${wtSelect}</select>
          </div>
          <div class="mb-field">
            <label>Agent</label>
            <select id="mb-ns-agent">${agentOpts}</select>
          </div>
        </div>
        <div class="mb-field">
          <div class="mb-row-line">
            <label for="mb-ns-prompt">首条 Prompt（默认带入任务背景，清空可开干净会话）</label>
            <button type="button" class="mb-btn sm" id="mb-ns-fill-ctx" title="填入当前任务标题与关联工作区">重填任务背景</button>
          </div>
          <textarea id="mb-ns-prompt" placeholder="留空直接打开干净的新会话；或补充本次任务指令">${esc(defaultNewSessionPrompt)}</textarea>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          ${
            totalMainCount > 0
              ? `<button type="button" class="mb-btn sm" id="mb-ns-cancel">收起</button>`
              : ''
          }
          <button type="submit" class="mb-btn sm primary" id="mb-ns-submit">新开会话并跳转</button>
        </div>
      </form>`
      : !hasWorktrees
        ? `
      <div class="mb-row-card" style="margin-bottom:10px;">
        <div class="mb-row-line">
          <span class="mb-muted">当前任务尚无关联工作区，建仓后即可直接启动 Agent 会话。</span>
          <button type="button" class="mb-btn sm primary" id="mb-go-create-wt-agent">去建仓并启 Agent</button>
        </div>
      </div>`
        : ''

    tabContent = `
      <div>
        <div class="mb-row-line" style="margin-bottom:8px;">
          <div class="mb-section-title" style="margin:0;">${sessionHeading}</div>
          <div style="display:flex;gap:6px;align-items:center;">
            ${
              hasWorktrees && !showNewSessionForm
                ? `<button class="mb-btn sm primary" id="mb-toggle-new-session">+ 新开会话</button>`
                : ''
            }
            ${
              subList.length > 0
                ? `<button class="mb-btn sm" id="mb-toggle-subworkers">${
                    state.showSubWorkers
                      ? `隐藏子 Worker (${subList.length})`
                      : `展开子 Worker (+${subList.length})`
                  }</button>`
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

  return `
    <aside class="mb-drawer">
      <div class="mb-drawer-head">
        <div class="mb-drawer-top">
          <div class="mb-drawer-top-left">
            <span class="mb-key" style="font-size:13px;">${esc(card.key)}</span>
            <select id="mb-move-col" style="padding:2px 6px;border-radius:5px;border:1px solid var(--orca-border);background:var(--orca-background);font-size:12px;">
              ${columnOptions}
            </select>
            <button class="mb-btn sm ${card.shippedMarked ? 'primary' : ''}" id="mb-toggle-shipped" title="显式标记上线状态，与 Git 合入校验共同决定是否可安全清理">
              ${card.shippedMarked ? '已上线 ✓' : '标记已上线'}
            </button>
          </div>
          <button class="mb-btn sm" id="mb-close-drawer" title="收起详情面板" aria-label="收起详情面板" style="flex-shrink:0;">×</button>
        </div>
        <div style="font-weight:600;font-size:14px;">${esc(card.title)}</div>
        <div class="mb-drawer-actions">
          <div class="mb-drawer-links">
            ${card.jiraUrl ? `<button class="mb-btn sm" data-open-ext="${esc(card.jiraUrl)}">Jira</button>` : ''}
            ${card.docUrl ? `<button class="mb-btn sm" data-open-ext="${esc(card.docUrl)}">PRD</button>` : ''}
            ${card.hasLocalNote ? `<button class="mb-btn sm" id="mb-header-open-note" title="打开本地 Markdown 笔记文件">笔记 .md</button>` : ''}
          </div>
          <button class="mb-btn sm danger" id="mb-delete-mission" title="只删除本地笔记与关联工作区，不影响远端 Jira" style="margin-left:auto;">删除</button>
        </div>
        ${
          card.isZombie
            ? `<div class="mb-badge ${card.allWorktreesMerged && !card.hasDirtyWorktree ? 'live' : 'zombie'}" style="align-self:flex-start;">${esc(card.zombieReason)}</div>`
            : card.jiraClosedWorkPending
              ? `<div class="mb-badge wait" style="align-self:flex-start;">${esc(
                  card.worktrees.length === 0
                    ? `Jira 已标记「${card.issueStatus}」，本地尚未创建工作区，已保留在看板中`
                    : card.allWorktreesMerged
                      ? `Jira 已标记「${card.issueStatus}」，分支已合主干但仍有未提交/未推送改动，暂保留在当前列`
                      : `Jira 已标记「${card.issueStatus}」，本地分支尚未全部合入主干，已保留在当前列；若已上线可点「标记已上线」移入待清理`
                )}</div>`
              : card.allWorktreesMerged && !card.hasDirtyWorktree && card.worktrees.length > 0
                ? `<div class="mb-badge live" style="align-self:flex-start;">所有关联分支已合入主干且工作区干净，可点击「标记已上线」进入清理</div>`
                : ''
        }
      </div>
      <div class="mb-drawer-tabs">
        <button class="mb-tab ${state.drawerTab === 'sessions' ? 'active' : ''}" data-tab="sessions">主会话 (${card.mainSessionCount})</button>
        <button class="mb-tab ${state.drawerTab === 'worktrees' ? 'active' : ''}" data-tab="worktrees">工作区 (${card.worktrees.length})</button>
        <button class="mb-tab ${state.drawerTab === 'handoff' ? 'active' : ''}" data-tab="handoff">挂起 / 唤醒</button>
        <button class="mb-tab ${state.drawerTab === 'notes' ? 'active' : ''}" data-tab="notes">笔记 & Prompt (${state.noteDraft && state.noteDraft.missionKey === card.key ? state.noteDraft.promptBlocks.length : card.promptBlocks.length})<span id="mb-notes-tab-dirty" class="${state.noteDraft && state.noteDraft.missionKey === card.key && state.noteDraft.dirty ? '' : 'mb-hidden'}"> •</span></button>
      </div>
      <div class="mb-drawer-body">${tabContent}</div>
    </aside>
  `
}

function renderConventionsModal(conventions: RepoConvention[]): string {
  const rows = conventions
    .map(
      (c, i) => `
      <div class="mb-grid2" style="grid-template-columns:1.2fr 0.8fr 1.2fr auto;align-items:center;" data-conv-row="${i}">
        <input class="mb-conv-repo" value="${esc(c.repoName)}" placeholder="仓库名（如 web-app）" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <input class="mb-conv-base" value="${esc(c.baseBranch)}" placeholder="base（如 main）" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <input class="mb-conv-tpl" value="${esc(c.branchTemplate)}" placeholder="{KEY} 或 feat/{slug}" style="padding:5px 8px;border:1px solid var(--orca-border);border-radius:5px;background:var(--orca-background);" />
        <button class="mb-btn sm danger" data-del-conv="${i}">删</button>
      </div>`
    )
    .join('')

  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal">
        <div class="mb-modal-head">
          <span>仓库分支规范表（支持 {KEY} / {key} / {slug}）</span>
          <button class="mb-btn sm" id="mb-close-modal">关闭</button>
        </div>
        <div class="mb-modal-body" id="mb-conv-list">
          <div class="mb-muted">在卡片里点击「新增 Worktree」时，会自动按这里的仓库规则预填 base 分支与合规分支名。</div>
          ${rows}
          <button class="mb-btn sm" id="mb-add-conv-row" style="align-self:flex-start;">+ 新增一条仓库规范</button>
        </div>
        <div class="mb-modal-foot">
          <button class="mb-btn" id="mb-cancel-modal">取消</button>
          <button class="mb-btn primary" id="mb-save-conv">保存规范</button>
        </div>
      </div>
    </div>
  `
}

function renderCampaignModal(): string {
  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal" style="width:460px;">
        <div class="mb-modal-head">
          <span>新建无 Jira 战役卡片</span>
          <button class="mb-btn sm" id="mb-close-modal">关闭</button>
        </div>
        <form id="mb-campaign-form">
          <div class="mb-modal-body">
            <div class="mb-field">
              <label>战役 Key（短英文/数字，例如 Q4-PERF / RELEASE-OPS）</label>
              <input id="mb-camp-key" required placeholder="Q4-PERF" />
            </div>
            <div class="mb-field">
              <label>战役标题</label>
              <input id="mb-camp-title" required placeholder="跨仓性能优化与回归检查" />
            </div>
            <div class="mb-field">
              <label>初始列</label>
              <select id="mb-camp-col">
                <option value="doing" selected>开发中</option>
                <option value="todo">待开发</option>
                <option value="waiting">等后端 / 挂起</option>
              </select>
            </div>
          </div>
          <div class="mb-modal-foot">
            <button type="button" class="mb-btn" id="mb-cancel-modal">取消</button>
            <button type="submit" class="mb-btn primary">创建战役</button>
          </div>
        </form>
      </div>
    </div>
  `
}

function renderDeleteMissionModal(card: MissionCard): string {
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
            if (!g || !g.checked) flags.push('Git 状态未核验')
            else {
              if (g.dirtyCount > 0) flags.push(`未提交改动 ${g.dirtyCount} 项`)
              if (g.unpushedCount > 0) flags.push(`未推送提交 ${g.unpushedCount} 个`)
              if (!g.mergedToMainRef && !g.noOwnCommitsBaseRef) {
                flags.push(g.mergedToDevelop ? '仅合入 develop，未合入主干' : '尚未合入主干')
              }
            }
            const flagHtml =
              flags.length > 0
                ? `<span class="mb-badge zombie">${esc(flags.join(' · '))}</span>`
                : `<span class="mb-badge live">工作区干净</span>`
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border:1px solid var(--orca-border);border-radius:6px;background:var(--orca-surface);">
                <div style="min-width:0;">
                  <div style="font-weight:600;font-size:12px;">${esc(w.repoName)}</div>
                  <div class="mb-muted" style="font-size:11px;word-break:break-all;">${esc(w.branch)}</div>
                </div>
                ${flagHtml}
              </div>`
          })
          .join('')
      : `<div class="mb-muted">无关联的非主仓工作区</div>`

  const hasNote = Boolean(card.hasLocalNote || card.noteFilePath || card.noteFileName)

  return `
    <div class="mb-modal-backdrop" id="mb-modal-bg">
      <div class="mb-modal" style="width:520px;">
        <div class="mb-modal-head">
          <span>确认删除本地任务？</span>
          <button class="mb-btn sm" id="mb-close-modal" title="取消" aria-label="取消">×</button>
        </div>
        <div class="mb-modal-body">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <span class="mb-key">${esc(card.key)}</span>
            <div style="font-weight:600;font-size:13px;">${esc(card.title)}</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:12px;font-weight:600;">将直接永久删除以下本地内容（不进系统回收站）：</div>
            ${
              hasNote
                ? `<div style="padding:8px 10px;border:1px solid var(--orca-border);border-radius:6px;background:var(--orca-surface);font-size:12px;">
                    <div><strong>本地笔记文件</strong>：${esc(card.noteFileName || `${card.key}.md`)}</div>
                    <div class="mb-muted" style="margin-top:2px;">将永久删除该本地 Markdown 笔记及预设 Prompt 块，不会放入系统回收站。</div>
                  </div>`
                : `<div class="mb-muted">无关联的本地笔记文件。</div>`
            }
            <div style="display:flex;flex-direction:column;gap:6px;">
              <div style="font-size:12px;font-weight:600;">关联工作区（${featureWts.length} 个将被移除）</div>
              ${wtRows}
            </div>
            ${
              riskyWts.length > 0
                ? `<div class="mb-badge zombie" style="white-space:normal;line-height:1.45;">注意：有 ${riskyWts.length} 个工作区存在未提交改动、未推送提交或尚未合入主干。点击「确认删除」将强制移除这些本地工作区且无法恢复。</div>`
                : ''
            }
            ${
              mainWts.length > 0
                ? `<div class="mb-muted">另有 ${mainWts.length} 个主仓工作区（仅解除关联，绝不会删除主仓）。</div>`
                : ''
            }
          </div>

          <div class="mb-muted" style="font-size:11px;line-height:1.5;border-top:1px solid var(--orca-border);padding-top:8px;">
            仅删除本地工作区与本地笔记文件，绝不会修改远端 Jira。${card.source === 'jira' ? '如果该任务仍命中你的 Jira JQL 筛选条件，下次同步会重新拉回此卡片。' : ''}
          </div>
        </div>
        <div class="mb-modal-foot">
          <button type="button" class="mb-btn" id="mb-cancel-modal" ${isDeleting ? 'disabled' : ''}>取消</button>
          <button type="button" class="mb-btn danger" id="mb-confirm-delete-mission" data-delete-key="${esc(card.key)}" ${isDeleting ? 'disabled' : ''}>
            ${isDeleting ? '删除中…' : '确认删除'}
          </button>
        </div>
      </div>
    </div>
  `
}

function mountShell(): void {
  const root = document.getElementById('app')
  if (!root) return
  root.innerHTML = `
    <div class="mb-shell">
      <header class="mb-topbar">
        <div class="mb-brand">
          <span class="mb-brand-title">Mission Board</span>
          <span class="mb-brand-meta" id="mb-meta"></span>
        </div>
        <input
          id="mb-search"
          class="mb-search"
          type="search"
          placeholder="搜索 Jira Key、标题、仓库、分支… (/)"
          value="${esc(state.search)}"
        />
        <div class="mb-filters" id="mb-filters">
          <button class="mb-filter-btn" data-filter="all" title="快捷键 1">全部</button>
          <button class="mb-filter-btn" data-filter="with-wt" title="快捷键 2">有工作区</button>
          <button class="mb-filter-btn" data-filter="live-agent" title="快捷键 3">开着会话</button>
          <button class="mb-filter-btn" data-filter="waiting" title="快捷键 4">仅等后端</button>
        </div>
        <div class="mb-actions">
          <button class="mb-btn" id="mb-new-campaign">+ 新建战役</button>
          <button class="mb-btn" id="mb-open-conv">仓库规范</button>
          <button class="mb-btn primary" id="mb-refresh" title="快捷键 r">刷新</button>
        </div>
      </header>
      <div id="mb-warnbar-host"></div>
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
  const snap = state.snapshot
  const metaEl = document.getElementById('mb-meta')
  if (metaEl) {
    if (snap) {
      const diag = snap.diagnostics
      const jiraText = diag.jiraEnabled
        ? diag.jiraConnected
          ? `Jira ${diag.jiraIssueCount} 单`
          : 'Jira 未连接'
        : '本地模式'
      const noteText = diag.localNoteCount > 0 ? ` · 笔记 ${diag.localNoteCount} 篇` : ''
      metaEl.textContent = `${snap.stats.totalMissions} 任务 · ${snap.stats.totalWorktrees} 工作区 · 开着会话 ${snap.stats.openAgents}（执行 ${snap.stats.activeAgents}${
        snap.stats.waitingAgents > 0 ? ` · 待回复 ${snap.stats.waitingAgents}` : ''
      }） · ${jiraText}${noteText}`
    } else {
      metaEl.textContent = state.loading ? '正在聚合 Orca 与 Jira 数据...' : ''
    }
  }

  document.querySelectorAll<HTMLElement>('#mb-filters [data-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filter)
  })

  const refreshBtn = document.getElementById('mb-refresh') as HTMLButtonElement | null
  if (refreshBtn) {
    refreshBtn.disabled = state.loading
    refreshBtn.textContent = state.hasPendingUpdate ? '有更新 · 刷新' : '刷新'
    refreshBtn.classList.toggle('warn', state.hasPendingUpdate)
    refreshBtn.classList.toggle('primary', !state.hasPendingUpdate)
  }
}

function renderWarnbar(): void {
  const host = document.getElementById('mb-warnbar-host')
  if (!host) return
  const warnings = state.snapshot?.diagnostics.warnings ?? []
  if (state.error) {
    host.innerHTML = `<div class="mb-warnbar">加载失败：${esc(state.error)}</div>`
  } else if (warnings.length > 0) {
    host.innerHTML = `<div class="mb-warnbar">${esc(warnings.join(' ｜ '))}</div>`
  } else {
    host.innerHTML = ''
  }
}

function renderClosedMatches(): void {
  const host = document.getElementById('mb-closed-matches-host')
  if (!host) return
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
      <div class="mb-closed-head">命中 ${matches.length} 条已关闭 Jira 任务（若仍有未完成的本地收尾工作，可一键拉回看板继续跟进）：</div>
      <div class="mb-closed-list">
        ${matches
          .map(
            (n) => `
          <div class="mb-closed-item">
            <span class="mb-key">${esc(n.key)}</span>
            <span class="mb-badge wait">${esc(n.status)}</span>
            <span class="mb-closed-summary" title="${esc(n.summary)}">${esc(n.summary)}</span>
            <button class="mb-btn sm" data-reopen-key="${esc(n.key)}" data-reopen-col="todo">拉回待开发</button>
            <button class="mb-btn sm primary" data-reopen-key="${esc(n.key)}" data-reopen-col="doing">拉回开发中</button>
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
  const saved = captureBoardScroll()
  const snap = state.snapshot
  const filtered = snap ? snap.missions.filter(matchesFilters) : []

  boardEl.innerHTML = COLUMNS.map((col) => {
    const items = filtered.filter((m) => m.column === col.id)
    return `
      <section class="mb-col" data-col-id="${col.id}" style="--col-accent:${col.accent};">
        <div class="mb-col-head">
          <div class="mb-col-title">${esc(col.label)}</div>
          <span class="mb-col-count">${items.length}</span>
        </div>
        <div class="mb-col-hint">${esc(col.hint)}</div>
        <div class="mb-col-body" data-col-id="${col.id}">
          ${items.length > 0 ? items.map(renderCardHtml).join('') : `<div class="mb-empty">暂无任务（可拖拽卡片至此列）</div>`}
        </div>
      </section>
    `
  }).join('')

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
  if (state.deleteModalKey && state.snapshot) {
    const card = state.snapshot.missions.find((m) => m.key === state.deleteModalKey)
    if (card) {
      host.innerHTML = renderDeleteMissionModal(card)
      return
    }
    state.deleteModalKey = null
  }
  if (state.showConventionsModal && state.snapshot) {
    host.innerHTML = renderConventionsModal(state.snapshot.conventions)
  } else if (state.showCampaignModal) {
    host.innerHTML = renderCampaignModal()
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
  const guardKey = `${params.worktreeId}:${params.agent || ''}`
  if (state.launchingSessionKey === guardKey) return
  state.launchingSessionKey = guardKey
  const agentLabel = params.agent || getDefaultAgent()
  const repoLabel = params.repoName || '目标工作区'
  showToast(`正在 ${repoLabel} 新开 ${agentLabel} 会话…`)
  void orca.plugin
    .request('mission.newSession', {
      ...(params.missionKey ? { missionKey: params.missionKey } : {}),
      worktreeId: params.worktreeId,
      ...(params.agent ? { agent: params.agent } : {}),
      ...(params.prompt?.trim() ? { prompt: params.prompt.trim() } : {})
    })
    .then((res) => {
      if (!res?.ok) {
        showToast(res?.message || '新开会话失败', 'err')
        return
      }
      if (params.missionKey && state.newSessionFormKey === params.missionKey) {
        state.newSessionFormKey = null
      }
      showToast(`已在 ${repoLabel} 新开 ${res.agent} 会话`)
      return loadSnapshot(true, true)
    })
    .catch((err: Error) => showToast(`新开会话失败：${err.message || err}`, 'err'))
    .finally(() => {
      if (state.launchingSessionKey === guardKey) {
        state.launchingSessionKey = null
      }
    })
}

function focusAgentFromEl(el: HTMLElement): void {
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
          ? '已定位到运行中的会话终端'
          : res?.action === 'resumed-session'
            ? '已恢复历史会话'
            : '已切换到对应工作区'
      showToast(label)
    })
    .catch((err: Error) => showToast(`跳转失败：${err.message || err}`, 'err'))
}

async function saveCurrentNoteDraft(): Promise<boolean> {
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
      showToast(res?.message || '保存笔记失败', 'err')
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
    showToast(res.deleted ? '已清空并移除空笔记文件' : '已保存本地 Markdown 笔记')
    await loadSnapshot(false, false)
    return true
  } catch (err) {
    showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`, 'err')
    return false
  } finally {
    state.savingNote = false
    syncNoteDirtyIndicators()
  }
}

async function openMissionNoteFile(missionKey: string, createIfMissing = true): Promise<void> {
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
      showToast(res?.message || '打开笔记文件失败', 'err')
      return
    }
    showToast(res.message || '已打开本地笔记文件')
    if (createIfMissing) {
      await loadSnapshot(false, false)
    }
  } catch (err) {
    showToast(`打开失败：${err instanceof Error ? err.message : String(err)}`, 'err')
  }
}

function moveCardToColumn(missionKey: string, column: MissionColumnId): void {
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
      const colLabel = COLUMNS.find((c) => c.id === column)?.label ?? column
      showToast(`已移动 ${missionKey} 到「${colLabel}」`)
      return loadSnapshot(false, true)
    })
    .catch((err: Error) => {
      card.column = prevColumn
      renderBoard()
      if (state.selectedKey === missionKey) renderDrawer()
      showToast(`移动失败：${err.message || err}`, 'err')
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
      moveCardToColumn(missionKey, targetCol)
    }
  })

  // Delegated click handlers
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    if (!target) return

    const filterBtn = target.closest<HTMLElement>('[data-filter]')
    if (filterBtn?.dataset.filter) {
      state.filter = filterBtn.dataset.filter as QuickFilter
      savePrefs()
      renderTopbar()
      renderBoard()
      return
    }

    if (target.closest('#mb-refresh')) {
      void loadSnapshot(true)
      return
    }

    if (target.closest('#mb-open-conv')) {
      state.showConventionsModal = true
      renderModal()
      return
    }

    if (target.closest('#mb-new-campaign')) {
      state.showCampaignModal = true
      renderModal()
      const keyInput = document.getElementById('mb-camp-key') as HTMLInputElement | null
      keyInput?.focus()
      return
    }

    const reopenEl = target.closest<HTMLElement>('[data-reopen-key]')
    if (reopenEl?.dataset.reopenKey && reopenEl.dataset.reopenCol) {
      const missionKey = reopenEl.dataset.reopenKey
      const column = reopenEl.dataset.reopenCol as MissionColumnId
      const colLabel = COLUMNS.find((c) => c.id === column)?.label ?? column
      void orca.plugin
        .request('mission.moveColumn', { missionKey, column })
        .then(() => {
          state.selectedKey = missionKey
          state.noteDraft = null
          showToast(`已将 ${missionKey} 拉回「${colLabel}」`)
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`拉回失败：${err.message || err}`, 'err'))
      return
    }

    const openWtEl = target.closest<HTMLElement>('[data-open-wt]')
    if (openWtEl?.dataset.openWt) {
      e.stopPropagation()
      const workspaceId = openWtEl.dataset.openWt
      void orca.plugin
        .request('worktree.open', { workspaceId })
        .then(() => showToast('已切换到目标工作区'))
        .catch((err: Error) => showToast(`切换失败：${err.message || err}`, 'err'))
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
        .catch((err: Error) => showToast(`读取提交失败：${err.message || err}`, 'err'))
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
        .then((res) => showToast(res?.message || '已打开变更 Diff'))
        .catch((err: Error) => showToast(`打开失败：${err.message || err}`, 'err'))
      return
    }

    const openFileDiffEl = target.closest<HTMLElement>('[data-open-file-diff]')
    if (openFileDiffEl?.dataset.openFileDiff && openFileDiffEl.dataset.filePath) {
      e.stopPropagation()
      const wtId = openFileDiffEl.dataset.openFileDiff
      const filePath = openFileDiffEl.dataset.filePath
      void orca.plugin
        .request('worktree.openChanges', { worktreeId: wtId, filePath })
        .then((res) => showToast(res?.message || `已打开 ${filePath}`))
        .catch((err: Error) => showToast(`打开失败：${err.message || err}`, 'err'))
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
        showToast('请再次点击「确认移除？」执行安全清理（4 秒后自动取消）')
        return
      }
      state.confirmCleanWtId = null
      if (confirmCleanTimer) {
        window.clearTimeout(confirmCleanTimer)
        confirmCleanTimer = null
      }
      showToast('正在核验 Git 状态并安全清理工作区…')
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
            showToast(res?.message || '已拦截清理', 'err')
            return loadSnapshot(true)
          }
          showToast(res?.message || '工作区已安全移除', 'ok')
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`清理失败：${err.message || err}`, 'err'))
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
          showToast(res?.message || '已删除本地任务', res?.ok ? 'ok' : 'err')
          return loadSnapshot(true, true)
        })
        .catch((err: Error) => {
          state.deletingMissionKey = null
          renderModal()
          showToast(`删除失败：${err.message || err}`, 'err')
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
      promptEl.value = buildNewSessionContextPrompt(card)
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
          showToast(nextShipped ? '已标记上线（有残留工作区时自动归入待清理）' : '已取消上线标记')
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`操作失败：${err.message || err}`, 'err'))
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
          showToast(`已绑定到 ${targetKey.toUpperCase()}`)
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`绑定失败：${err.message || err}`, 'err'))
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
          showToast('已恢复为开发中并打开工作区')
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`唤醒失败：${err.message || err}`, 'err'))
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
        showToast('Prompt 内容为空，请先输入内容', 'err')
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
        .then(() => showToast(`已将 ${block.title.trim() || `Prompt #${idx + 1}`} 发送到 ${agent}`))
        .catch((err: Error) => showToast(`发送失败：${err.message || err}`, 'err'))
      return
    }

    // Modal actions
    if (
      target.closest('#mb-close-modal') ||
      target.closest('#mb-cancel-modal') ||
      target.id === 'mb-modal-bg'
    ) {
      if (state.deletingMissionKey) return
      state.showConventionsModal = false
      state.showCampaignModal = false
      state.deleteModalKey = null
      renderModal()
      return
    }

    if (target.closest('#mb-add-conv-row')) {
      if (!state.snapshot) return
      state.snapshot.conventions.push({
        repoName: '',
        baseBranch: 'main',
        branchTemplate: '{KEY}'
      })
      renderModal()
      return
    }

    const delConvEl = target.closest<HTMLElement>('[data-del-conv]')
    if (delConvEl?.dataset.delConv && state.snapshot) {
      const idx = Number(delConvEl.dataset.delConv)
      state.snapshot.conventions.splice(idx, 1)
      renderModal()
      return
    }

    if (target.closest('#mb-save-conv')) {
      const rows = document.querySelectorAll<HTMLElement>('[data-conv-row]')
      const conventions: RepoConvention[] = []
      rows.forEach((row) => {
        const repoName = (row.querySelector('.mb-conv-repo') as HTMLInputElement)?.value.trim()
        const baseBranch =
          (row.querySelector('.mb-conv-base') as HTMLInputElement)?.value.trim() || 'main'
        const branchTemplate =
          (row.querySelector('.mb-conv-tpl') as HTMLInputElement)?.value.trim() || '{KEY}'
        if (repoName) conventions.push({ repoName, baseBranch, branchTemplate })
      })
      void orca.plugin
        .request('conventions.save', { conventions })
        .then(() => {
          state.showConventionsModal = false
          renderModal()
          showToast(`已保存 ${conventions.length} 条仓库规范`)
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`保存失败：${err.message || err}`, 'err'))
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

      showToast(
        launchAgent
          ? `正在创建 ${opt.dataset.name} / ${branch} 并启动 ${agent}…`
          : `正在按规范创建 ${opt.dataset.name} / ${branch}…`
      )
      void orca.plugin
        .request('mission.addWorktree', {
          missionKey: card.key,
          repoId: opt.value,
          repoName: opt.dataset.name || opt.value,
          baseBranch: baseBranch || 'main',
          branch: branch || card.key,
          name: name || card.key,
          ...(launchAgent ? { launchAgent: true, agent } : {}),
          ...(launchAgent && prompt ? { prompt } : {})
        })
        .then((res) => {
          showToast(res?.message || '工作区创建成功')
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`创建失败：${err.message || err}`, 'err'))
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
          showToast(`已挂起并更新 ${res?.updatedCount ?? 0} 个工作区断点`)
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`挂起失败：${err.message || err}`, 'err'))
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
          showToast('已唤醒工作区并注入断点上下文启动 Agent')
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`唤醒失败：${err.message || err}`, 'err'))
      return
    }

    if (form.id === 'mb-campaign-form') {
      e.preventDefault()
      const key = (document.getElementById('mb-camp-key') as HTMLInputElement).value.trim()
      const title = (document.getElementById('mb-camp-title') as HTMLInputElement).value.trim()
      const column = (document.getElementById('mb-camp-col') as HTMLSelectElement)
        .value as MissionColumnId
      if (!key) return
      void orca.plugin
        .request('mission.createCampaign', { key, title, column })
        .then((res) => {
          state.showCampaignModal = false
          state.selectedKey = res?.key || key.toUpperCase()
          state.noteDraft = null
          renderModal()
          showToast(`已创建战役 ${state.selectedKey}`)
          return loadSnapshot(false)
        })
        .catch((err: Error) => showToast(`创建失败：${err.message || err}`, 'err'))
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
      // Never interrupt active form typing/modal or dirty drawer draft during background updates
      if (isUserEditingOrModalOpen() || isDrawerFormActive()) {
        if (!state.hasPendingUpdate) {
          state.hasPendingUpdate = true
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

    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault()
      document.getElementById('mb-search')?.focus()
      return
    }

    if (e.key === 'Escape') {
      if (state.deletingMissionKey) return
      if (state.showConventionsModal || state.showCampaignModal || state.deleteModalKey) {
        state.showConventionsModal = false
        state.showCampaignModal = false
        state.deleteModalKey = null
        renderModal()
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

    if (
      typing ||
      state.showConventionsModal ||
      state.showCampaignModal ||
      state.deleteModalKey ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey
    ) {
      return
    }

    if (e.key === 'r') {
      e.preventDefault()
      void loadSnapshot(true)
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
  // Reuse worker's primed snapshot for instant initial render; user presses 刷新 for forced full scan
  await loadSnapshot(false)
}

void boot()
