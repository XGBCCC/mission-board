import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  Collapsible,
  EmptyState,
  host,
  IconButton,
  Input,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  shell,
  Spinner,
  Stack,
  Tabs,
  Tab,
  Text,
  type PanelContext,
  type ReadonlyAtom
} from 'orca'
import { getColumnLabel, pickText, resolveLocale, t, type UiLocale } from './i18n'
import type {
  BoardSnapshot,
  MissionAgent,
  MissionCard,
  MissionWorktree,
  WorktreeGitDetail
} from './protocol'

interface FocusContext {
  workspaceId?: string
  branch: string
  displayName: string
}

const snapshot = atom<BoardSnapshot | null>(null)
const loading = atom<boolean>(true)
const focusCtx = atom<FocusContext | null>(null)
const viewMode = atom<'current' | 'all'>('sidebar.viewMode', 'current', {
  persist: 'plugin',
  version: 1
})
const currentSubTab = atom<'worktrees' | 'sessions' | 'notes'>('sidebar.currentTab', 'worktrees', {
  persist: 'plugin',
  version: 1
})
const search = atom('sidebar.search', '')
const allTab = atom<'live' | 'focus' | 'waiting' | 'cleanup' | 'all'>('sidebar.tab', 'focus', {
  persist: 'plugin',
  version: 1
})
const notice = atom<{ text: string; tone: 'success' | 'danger' } | null>(null)
const expandedGitWtId = atom<string | null>(null)
const gitDetailCache = atom<Record<string, WorktreeGitDetail>>({})
const gitDetailLoadingId = atom<string | null>(null)
const quickLinkInput = atom('sidebar.quickLink', '')

let noticeTimer: ReturnType<typeof setTimeout> | null = null
let refreshSeq = 0
let disposed = false
let panelSignal: AbortSignal | undefined
let panelVisibleAtom: ReadonlyAtom<boolean> | null = null
let staleWhileHidden = false

function getLocale(snap?: BoardSnapshot | null): UiLocale {
  const activeSnap = snap !== undefined ? snap : read(snapshot)
  const navLang = typeof navigator !== 'undefined' ? navigator.language : undefined
  return activeSnap?.locale ?? resolveLocale('auto', navLang)
}

function showNotice(text: string, tone: 'success' | 'danger' = 'success'): void {
  if (disposed) return
  set(notice, { text, tone })
  if (noticeTimer) clearTimeout(noticeTimer)
  if (tone === 'success') {
    noticeTimer = setTimeout(() => {
      noticeTimer = null
      if (!disposed) set(notice, null)
    }, 3000)
  }
}

const JIRA_RE = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/i

function extractKey(text: string): string | null {
  const m = (text || '').match(JIRA_RE)
  return m ? m[1].toUpperCase() : null
}

function formatSessionJumpLabel(cardKey: string, agent: MissionAgent): string {
  const timeStr = formatShortTime(agent.updatedAt)
  const suffix = timeStr ? ` (${timeStr})` : ''
  if (cardKey.startsWith('WT:')) {
    return `${cardKey.slice(3)}${suffix}`
  }
  return `${cardKey} · ${agent.repoName}${suffix}`
}

function formatPreviewText(raw: string, locale: UiLocale, maxLen = 140): string {
  const cleaned = (raw || '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/```[\s\S]*?```/g, t(locale, 'drawer.codePlaceholder'))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, maxLen - 1)}…`
}

async function refresh(force = false, silent = false): Promise<void> {
  const seq = ++refreshSeq
  staleWhileHidden = false
  if (!silent) set(loading, true)
  try {
    const snap = await plugin.request(
      'board.getSnapshot',
      { force },
      panelSignal ? { signal: panelSignal } : undefined
    )
    if (disposed || seq !== refreshSeq) return
    const current = read(snapshot)
    if (!current || snap.generatedAt >= current.generatedAt) {
      set(snapshot, snap)
    }
    if (!silent) set(notice, null)
  } catch (err) {
    if (!disposed && !silent) {
      showNotice(err instanceof Error ? err.message : String(err), 'danger')
    }
  } finally {
    if (!disposed && seq === refreshSeq) {
      set(loading, false)
    }
  }
}

async function openFullBoard(focusKey?: string, openNewSession?: boolean): Promise<void> {
  const payload = focusKey
    ? { focusKey, ...(openNewSession ? { openNewSession: true } : {}) }
    : undefined
  const res = await plugin.request('board.openFullView', payload)
  if (!res.opened && res.message) {
    showNotice(res.message, 'danger')
  }
}

async function startNewSession(
  missionKey: string,
  worktreeId: string,
  repoName?: string
): Promise<void> {
  const locale = getLocale()
  try {
    const res = await plugin.request('mission.newSession', { missionKey, worktreeId })
    if (!res?.ok) {
      showNotice(res?.message || t(locale, 'worker.newSessionFailed'), 'danger')
      return
    }
    showNotice(
      t(locale, 'worker.newSessionStarted', {
        repo: repoName || t(locale, 'worker.targetWorkspaceFallback'),
        agent: res.agent
      }),
      'success'
    )
    void refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function toggleShippedFromSidebar(missionKey: string, shipped: boolean): Promise<void> {
  const locale = getLocale()
  try {
    await plugin.request('mission.toggleShipped', { missionKey, shipped })
    showNotice(
      shipped ? t(locale, 'worker.markedShippedToast') : t(locale, 'worker.unmarkedShippedToast'),
      'success'
    )
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function reopenClosedFromSidebar(missionKey: string, column: 'todo' | 'doing'): Promise<void> {
  const locale = getLocale()
  try {
    await plugin.request('mission.moveColumn', { missionKey, column })
    showNotice(
      t(locale, 'worker.reopenedToast', {
        key: missionKey,
        column: getColumnLabel(locale, column)
      }),
      'success'
    )
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function quickResumeMission(missionKey: string, worktreeId?: string): Promise<void> {
  const locale = getLocale()
  try {
    await plugin.request('mission.resume', {
      missionKey,
      ...(worktreeId ? { worktreeId } : {}),
      launchAgent: false
    })
    showNotice(t(locale, 'worker.resumedToast'), 'success')
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function quickLinkWorktree(worktreeId: string): Promise<void> {
  const locale = getLocale()
  const targetKey = read(quickLinkInput).trim()
  if (!targetKey) return
  try {
    await plugin.request('mission.linkWorktree', { worktreeId, missionKey: targetKey })
    set(quickLinkInput, '')
    showNotice(t(locale, 'worker.linkedToast', { key: targetKey.toUpperCase() }), 'success')
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function openWorktree(workspaceId: string): Promise<void> {
  await plugin.request('worktree.open', { workspaceId })
}

async function focusAgent(agent: MissionAgent): Promise<void> {
  await plugin.request('agent.focus', {
    worktreeId: agent.worktreeId,
    ...(agent.sessionId ? { sessionId: agent.sessionId } : {}),
    ...(agent.agent ? { agent: agent.agent } : {}),
    ...(agent.terminalId ? { terminalId: agent.terminalId } : {}),
    ...(agent.terminalHandle ? { terminalHandle: agent.terminalHandle } : {})
  })
}

async function focusPlainTerminal(
  worktreeId: string,
  handle: string,
  terminalId?: string
): Promise<void> {
  await plugin.request('agent.focus', {
    worktreeId,
    ...(terminalId ? { terminalId } : {}),
    terminalHandle: handle
  })
}

async function sendPromptToWorktree(
  missionKey: string,
  worktreeId: string,
  prompt: string,
  agent?: string
): Promise<void> {
  const locale = getLocale()
  try {
    await plugin.request('mission.sendPrompt', {
      missionKey,
      worktreeId,
      ...(agent ? { agent } : {}),
      prompt
    })
    showNotice(t(locale, 'worker.promptSentToast'), 'success')
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function openNoteFile(missionKey: string, createIfMissing = false): Promise<void> {
  const locale = getLocale()
  try {
    const res = await plugin.request('mission.openNoteFile', {
      missionKey,
      createIfMissing
    })
    if (!res?.ok) {
      showNotice(res?.message || t(locale, 'worker.openNoteFailed'), 'danger')
      return
    }
    showNotice(res.message || t(locale, 'worker.openedNoteFile'), 'success')
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function toggleGitDetail(worktreeId: string): Promise<void> {
  if (read(expandedGitWtId) === worktreeId) {
    set(expandedGitWtId, null)
    return
  }
  set(expandedGitWtId, worktreeId)
  set(gitDetailLoadingId, worktreeId)
  try {
    const detail = await plugin.request('worktree.gitDetail', { worktreeId })
    set(gitDetailCache, { ...read(gitDetailCache), [worktreeId]: detail })
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  } finally {
    set(gitDetailLoadingId, null)
  }
}

async function openWorktreeChanges(worktreeId: string, filePath?: string): Promise<void> {
  try {
    const res = await plugin.request('worktree.openChanges', {
      worktreeId,
      ...(filePath ? { filePath } : {})
    })
    if (res?.message) showNotice(res.message, res.ok ? 'success' : 'danger')
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

function isCurrentWorktree(wt: MissionWorktree, ctx: FocusContext | null): boolean {
  if (!ctx) return false
  if (ctx.workspaceId) {
    return wt.workspaceListId === ctx.workspaceId || wt.id === ctx.workspaceId
  }
  const cleanBranch = (ctx.branch || '').replace(/^refs\/heads\//, '')
  return Boolean(cleanBranch && wt.branch === cleanBranch && wt.displayName === ctx.displayName)
}

function findCurrentMission(
  snap: BoardSnapshot | null,
  ctx: FocusContext | null
): { card: MissionCard; activeWorktree: MissionWorktree | null } | null {
  if (!snap || !ctx) return null

  // 1) Exact workspaceId match
  if (ctx.workspaceId) {
    for (const card of snap.missions) {
      const wt = card.worktrees.find(
        (w) => w.workspaceListId === ctx.workspaceId || w.id === ctx.workspaceId
      )
      if (wt) return { card, activeWorktree: wt }
    }
  }

  // 2) Branch + displayName match
  const cleanBranch = (ctx.branch || '').replace(/^refs\/heads\//, '')
  if (cleanBranch) {
    for (const card of snap.missions) {
      const wt = card.worktrees.find(
        (w) => w.branch === cleanBranch && (!ctx.displayName || w.displayName === ctx.displayName)
      )
      if (wt) return { card, activeWorktree: wt }
    }
  }

  // 3) Jira key extracted from branch or displayName
  const key = extractKey(cleanBranch) || extractKey(ctx.displayName)
  if (key) {
    const card = snap.missions.find((m) => m.key === key)
    if (card) return { card, activeWorktree: card.worktrees[0] ?? null }
  }

  return null
}

function getOpenSessions(
  cards: MissionCard[]
): { cardKey: string; cardTitle: string; agent: MissionAgent }[] {
  const rows: { cardKey: string; cardTitle: string; agent: MissionAgent }[] = []
  for (const card of cards) {
    for (const agent of card.agents) {
      if (agent.isMainSession && agent.kind !== 'history') {
        rows.push({ cardKey: card.key, cardTitle: card.title, agent })
      }
    }
  }
  rows.sort((a, b) => {
    const waitA = a.agent.state === 'waiting' || a.agent.state === 'blocked' ? 1 : 0
    const waitB = b.agent.state === 'waiting' || b.agent.state === 'blocked' ? 1 : 0
    if (waitA !== waitB) return waitB - waitA
    return b.agent.updatedAt - a.agent.updatedAt
  })
  return rows
}

function pickPrimaryOpenAgent(card: MissionCard): MissionAgent | null {
  return (
    card.agents.find(
      (a) => a.isMainSession && (a.state === 'waiting' || a.state === 'blocked')
    ) ??
    card.agents.find((a) => a.isMainSession && a.kind !== 'history' && a.state === 'done') ??
    card.agents.find((a) => a.isMainSession && a.state === 'working') ??
    card.agents.find((a) => a.kind !== 'history') ??
    null
  )
}

function formatShortTime(ts: number): string {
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
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`
}

function filterCards(cards: MissionCard[], activeTab: string, q: string): MissionCard[] {
  const query = q.trim().toLowerCase()
  return cards.filter((c) => {
    if (activeTab === 'live' && c.openAgentCount === 0) return false
    if (activeTab === 'waiting' && c.column !== 'waiting') return false
    if (activeTab === 'cleanup' && c.column !== 'cleanup') return false
    if (
      activeTab === 'focus' &&
      c.worktrees.length === 0 &&
      c.column !== 'waiting' &&
      c.column !== 'doing'
    ) {
      return false
    }
    if (!query) return true
    const hay = [
      c.key,
      c.title,
      c.latestProgress,
      ...c.worktrees.map((w) => `${w.repoName} ${w.branch}`),
      ...c.agents.map((a) => a.title)
    ]
      .join(' ')
      .toLowerCase()
    return hay.includes(query)
  })
}

export function setup(ctx: PanelContext): () => void {
  disposed = false
  refreshSeq = 0
  staleWhileHidden = false
  panelSignal = ctx.signal
  panelVisibleAtom = ctx.visible

  ctx.subscriptions.push(
    plugin.on('board.updated', (payload) => {
      const currentTs = read(snapshot)?.generatedAt ?? 0
      if (payload?.generatedAt && payload.generatedAt <= currentTs) {
        return
      }
      // Skip background IPC while sidebar is hidden; catch up as soon as it becomes visible
      if (panelVisibleAtom && !read(panelVisibleAtom)) {
        staleWhileHidden = true
        return
      }
      // Pull the worker's already-refreshed snapshot cache silently (zero extra CLI/git work)
      void refresh(false, true)
    }),
    on('workspace.changed', (payload) => {
      if (payload.context) {
        const wsId = payload.context.workspaceId
        const prevWsId = read(focusCtx)?.workspaceId
        if (wsId !== prevWsId) {
          set(notice, null)
          set(expandedGitWtId, null)
          set(quickLinkInput, '')
        }
        set(focusCtx, {
          workspaceId: wsId,
          branch: payload.context.branch,
          displayName: payload.context.displayName
        })
      } else {
        set(focusCtx, null)
      }
    })
  )

  void host
    .call('workspace.readContext')
    .then((c) => {
      if (!disposed && c) {
        set(focusCtx, {
          workspaceId: c.workspaceId,
          branch: c.branch,
          displayName: c.displayName
        })
      }
    })
    .catch(() => {})

  // Reuse worker's primed cache for instant sidebar open; user clicks refresh icon for forced full scan
  void refresh(false)

  return () => {
    disposed = true
    panelSignal = undefined
    panelVisibleAtom = null
    staleWhileHidden = false
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
  }
}

function renderCurrentMissionView(
  snap: BoardSnapshot,
  locale: UiLocale,
  ctx: FocusContext | null,
  subTab: 'worktrees' | 'sessions' | 'notes',
  expandedWtId: string | null,
  detailMap: Record<string, WorktreeGitDetail>,
  loadingGitId: string | null
) {
  const matched = findCurrentMission(snap, ctx)

  if (!matched) {
    const openSessions = getOpenSessions(snap.missions)
    return (
      <Stack gap="sm">
        <Callout
          tone="neutral"
          icon="info"
          title={
            ctx
              ? t(locale, 'panel.currentWorkspace', {
                  name: ctx.displayName || ctx.branch || t(locale, 'panel.unnamedWorkspace')
                })
              : t(locale, 'panel.noLinkedMission.title')
          }
        >
          {t(locale, 'panel.noLinkedMission.desc')}
        </Callout>
        <Row gap="xs" wrap>
          <Button
            variant="solid"
            tone="accent"
            size="xs"
            icon="layers"
            onPress={() => void openFullBoard()}
          >
            {t(locale, 'panel.openFullBoard')}
          </Button>
          <Button
            variant="outline"
            size="xs"
            onPress={() => set(viewMode, 'all')}
          >
            {t(locale, 'panel.view.all')}
          </Button>
        </Row>
        {openSessions.length > 0 ? (
          <Card title={t(locale, 'panel.openMainSessions', { count: openSessions.length })}>
            <Stack gap="xs">
              {openSessions.slice(0, 8).map(({ cardKey, agent }) => {
                const c = snap.missions.find((m) => m.key === cardKey)
                const wtUnread = Boolean(
                  c?.worktrees.find((w) => w.id === agent.worktreeId)?.isUnread
                )
                const isWait = agent.state === 'waiting' || agent.state === 'blocked'
                const isWorking = agent.state === 'working'
                const prefix = isWait
                  ? t(locale, 'badge.waitingReply')
                  : isWorking
                    ? t(locale, 'badge.liveWorking')
                    : wtUnread
                      ? t(locale, 'badge.unreadDone')
                      : pickText(locale, '空闲', 'Idle')
                const tone = isWait
                  ? 'warning'
                  : isWorking
                    ? 'success'
                    : wtUnread
                      ? 'accent'
                      : 'neutral'
                return (
                  <Button
                    variant="outline"
                    tone={tone}
                    size="xs"
                    icon="terminal"
                    tooltip={`${agent.title} (${agent.agent})`}
                    onPress={() => void focusAgent(agent)}
                  >
                    {`[${prefix}] ${formatSessionJumpLabel(cardKey, agent)}`}
                  </Button>
                )
              })}
            </Stack>
          </Card>
        ) : null}
      </Stack>
    )
  }

  const { card, activeWorktree } = matched
  const mainSessions = card.agents.filter((a) => a.isMainSession)
  const shownSessions = mainSessions.slice(0, 15)
  const sessionTotal = Math.max(card.mainSessionCount, mainSessions.length)
  const targetWtId =
    activeWorktree?.workspaceListId ||
    activeWorktree?.id ||
    card.worktrees[0]?.workspaceListId ||
    card.worktrees[0]?.id ||
    ''

  const primaryWt = activeWorktree ?? card.worktrees[0]
  const headerTitle =
    card.source === 'orphan' ? primaryWt?.repoName || card.key.replace(/^WT:/, '') : card.key
  const rawSubtitle =
    card.source === 'orphan'
      ? primaryWt?.branch || (card.title !== card.key ? card.title : '')
      : card.title !== card.key
        ? card.title
        : ''
  const headerSubtitle = rawSubtitle && rawSubtitle !== headerTitle ? rawSubtitle : ''
  const hasStatusBadges = Boolean(
    card.issueStatus ||
      card.handoff?.blockedBy ||
      card.shippedMarked ||
      card.jiraClosedWorkPending
  )
  const hasExternalLinks = Boolean(card.jiraUrl || card.docUrl || card.hasLocalNote)
  const linkDraft = read(quickLinkInput)

  const actionRow = (
    <Row gap="xs" wrap>
      <Button
        variant="outline"
        tone="accent"
        size="xs"
        icon="layers"
        tooltip={t(locale, 'panel.locateOnBoardTooltip')}
        onPress={() => void openFullBoard(card.key)}
      >
        {t(locale, 'panel.locateOnBoard')}
      </Button>
      {targetWtId ? (
        <Button
          variant="outline"
          tone="accent"
          size="xs"
          icon="add"
          tooltip={t(locale, 'panel.newSessionTooltip', {
            repo: primaryWt?.repoName || t(locale, 'worker.currentWorkspaceFallback')
          })}
          onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
        >
          {t(locale, 'drawer.newSession')}
        </Button>
      ) : null}
      {card.column === 'waiting' ? (
        <Button
          variant="solid"
          tone="warning"
          size="xs"
          icon="play"
          tooltip={t(locale, 'panel.resumeTooltip')}
          onPress={() => void quickResumeMission(card.key, targetWtId || undefined)}
        >
          {t(locale, 'panel.resumeAction')}
        </Button>
      ) : null}
      {card.source !== 'orphan' ? (
        <Button
          variant={card.shippedMarked ? 'solid' : 'outline'}
          tone={card.shippedMarked ? 'success' : 'neutral'}
          size="xs"
          icon="check"
          onPress={() => void toggleShippedFromSidebar(card.key, !card.shippedMarked)}
        >
          {card.shippedMarked ? t(locale, 'drawer.unmarkShipped') : t(locale, 'drawer.markShipped')}
        </Button>
      ) : null}
      {card.jiraUrl ? (
        <Button
          variant="outline"
          size="xs"
          icon="link"
          onPress={() => void shell.openExternal(card.jiraUrl)}
        >
          {t(locale, 'drawer.openJira')}
        </Button>
      ) : null}
      {card.docUrl ? (
        <Button
          variant="outline"
          size="xs"
          icon="file-text"
          onPress={() => void shell.openExternal(card.docUrl)}
        >
          {t(locale, 'drawer.openPrd')}
        </Button>
      ) : null}
      {card.hasLocalNote ? (
        <Button
          variant="outline"
          size="xs"
          icon="file"
          tooltip={pickText(locale, '打开本地 Markdown 笔记文件', 'Open local Markdown note file')}
          onPress={() => void openNoteFile(card.key, false)}
        >
          {pickText(locale, '笔记 .md', 'Note .md')}
        </Button>
      ) : null}
    </Row>
  )

  return (
    <Stack gap="sm">
      {hasStatusBadges || hasExternalLinks || card.source !== 'orphan' ? (
        <Card title={headerTitle} description={headerSubtitle || undefined}>
          <Stack gap="xs">
            {hasStatusBadges ? (
              <Row gap="xs" wrap>
                {card.jiraClosedWorkPending ? (
                  <Badge tone="warning">
                    {t(locale, 'badge.jiraClosedPending', { status: card.issueStatus })}
                  </Badge>
                ) : card.issueStatus ? (
                  <Badge>{card.issueStatus}</Badge>
                ) : null}
                {card.shippedMarked ? (
                  <Badge tone="success">{t(locale, 'badge.shipped')}</Badge>
                ) : null}
                {card.handoff?.blockedBy ? (
                  <Badge tone="warning">
                    {t(locale, 'badge.blockedBy', { reason: card.handoff.blockedBy })}
                  </Badge>
                ) : null}
              </Row>
            ) : null}
            {actionRow}
          </Stack>
        </Card>
      ) : (
        <Stack gap="xs">
          <Row gap="xs" justify="between" align="center">
            <Stack gap="none">
              <Text weight="semibold" truncate>
                {headerTitle}
              </Text>
              {headerSubtitle ? (
                <Text size="xs" muted truncate>
                  {headerSubtitle}
                </Text>
              ) : null}
            </Stack>
            <Row gap="xs" align="center">
              {targetWtId ? (
                <Button
                  variant="outline"
                  tone="accent"
                  size="xs"
                  icon="add"
                  tooltip={t(locale, 'panel.newSessionTooltip', {
                    repo: primaryWt?.repoName || t(locale, 'worker.currentWorkspaceFallback')
                  })}
                  onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
                >
                  {t(locale, 'drawer.newSession')}
                </Button>
              ) : null}
              <Button
                variant="outline"
                tone="accent"
                size="xs"
                icon="layers"
                tooltip={t(locale, 'panel.locateOnBoardTooltip')}
                onPress={() => void openFullBoard(card.key)}
              >
                {t(locale, 'panel.locateOnBoard')}
              </Button>
            </Row>
          </Row>
          {primaryWt ? (
            <Row gap="xs" align="center">
              <Input
                label={t(locale, 'panel.quickLinkLabel')}
                labelHidden
                placeholder={t(locale, 'panel.quickLinkPlaceholder')}
                value={linkDraft}
                onChange={(v) => set(quickLinkInput, v)}
                onSubmit={() => void quickLinkWorktree(primaryWt.id)}
              />
              <Button
                variant="solid"
                tone="accent"
                size="xs"
                disabled={!linkDraft.trim()}
                onPress={() => void quickLinkWorktree(primaryWt.id)}
              >
                {t(locale, 'panel.quickLinkAction')}
              </Button>
            </Row>
          ) : null}
        </Stack>
      )}

      <Tabs
        label={t(locale, 'panel.detailTabsLabel')}
        value={subTab}
        onChange={(v) => set(currentSubTab, v as 'worktrees' | 'sessions' | 'notes')}
      >
        <Tab value="worktrees" label={t(locale, 'panel.subtab.worktrees', { count: card.worktrees.length })} />
        <Tab value="sessions" label={t(locale, 'panel.subtab.sessions', { count: sessionTotal })} />
        <Tab value="notes" label={t(locale, 'panel.subtab.notes', { count: card.promptBlocks.length })} />
      </Tabs>

      {subTab === 'worktrees' ? (
        <Stack gap="xs">
          {card.worktrees.length === 0 ? (
            <EmptyState
              icon="branch"
              title={t(locale, 'panel.emptyWorktrees.title')}
              description={t(locale, 'panel.emptyWorktrees.desc')}
            />
          ) : (
            card.worktrees.map((wt) => {
              const isCur = isCurrentWorktree(wt, ctx)
              const gs = wt.gitState
              const label = wt.branch ? `${wt.repoName} · ${wt.branch}` : wt.repoName
              const wtOpenAgents = card.agents.filter(
                (a) => a.worktreeId === wt.id && a.kind !== 'history' && a.isMainSession
              )
              const plainTerms = wt.plainTerminals ?? []
              return (
                <Card
                  title={isCur ? t(locale, 'panel.currentRepoTitle', { repo: wt.repoName }) : wt.repoName}
                  description={wt.branch || wt.path}
                >
                  <Stack gap="xs">
                    <Row gap="xs" wrap>
                      {!isCur ? (
                        <Button
                          variant="solid"
                          tone="accent"
                          size="xs"
                          icon="branch"
                          onPress={() => void openWorktree(wt.workspaceListId || wt.id)}
                        >
                          {t(locale, 'drawer.switchWorktree')}
                        </Button>
                      ) : (
                        <Badge tone="success">{t(locale, 'badge.currentWorktree')}</Badge>
                      )}
                      <Button
                        variant="outline"
                        size="xs"
                        icon="add"
                        tooltip={t(locale, 'panel.newSessionTooltip', { repo: wt.repoName })}
                        onPress={() =>
                          void startNewSession(card.key, wt.workspaceListId || wt.id, wt.repoName)
                        }
                      >
                        {t(locale, 'drawer.newSession')}
                      </Button>
                      {gs?.checked ? (
                        <>
                          {gs.mergedToMainRef ? (
                            <Button
                              variant="outline"
                              tone="success"
                              size="xs"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              {t(locale, 'badge.mergedMain')}
                            </Button>
                          ) : gs.noOwnCommitsBaseRef ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              {t(locale, 'badge.noOwnCommits')}
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              tone="warning"
                              size="xs"
                              tooltip={pickText(
                                locale,
                                '点击查看尚未合入主分支的 commit 列表',
                                'Click to inspect commits not yet merged into main'
                              )}
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              {t(locale, 'badge.unmergedMain')}
                            </Button>
                          )}
                          {gs.mergedToDevelop ? (
                            <Button
                              variant="outline"
                              tone={gs.mergedToMainRef ? 'neutral' : 'warning'}
                              size="xs"
                              tooltip={pickText(
                                locale,
                                '点击查看 develop 合入与提交详情',
                                'Click to inspect develop merge & commit details'
                              )}
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              {t(locale, 'badge.mergedDevelop')}
                            </Button>
                          ) : null}
                          {gs.dirtyCount > 0 ? (
                            <Button
                              variant="solid"
                              tone="danger"
                              size="xs"
                              tooltip={pickText(
                                locale,
                                '点击直接在 Orca 打开未提交文件的 Diff',
                                'Open uncommitted file diffs directly in Orca'
                              )}
                              onPress={() => void openWorktreeChanges(wt.id)}
                            >
                              {t(locale, 'badge.dirtyCount', { count: gs.dirtyCount })}
                            </Button>
                          ) : null}
                          {gs.unpushedCount > 0 ? (
                            <Button
                              variant="outline"
                              tone="warning"
                              size="xs"
                              tooltip={pickText(
                                locale,
                                '点击查看未推送的 commit',
                                'Click to inspect unpushed commits'
                              )}
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              {t(locale, 'badge.unpushedCount', { count: gs.unpushedCount })}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                    </Row>
                    {expandedWtId === wt.id ? (
                      loadingGitId === wt.id ? (
                        <Spinner label={t(locale, 'panel.gitLoading')} />
                      ) : detailMap[wt.id] ? (
                        <Stack gap="xs">
                          <Separator />
                          {detailMap[wt.id].unmergedCommits.length > 0 ? (
                            <Stack gap="xs">
                              <Text size="xs" weight="semibold">
                                {t(locale, 'panel.gitUnmergedCommits', {
                                  mainRef: detailMap[wt.id].mainRef,
                                  count: detailMap[wt.id].unmergedCommits.length
                                })}
                              </Text>
                              {detailMap[wt.id].unmergedCommits.slice(0, 8).map((c) => (
                                <Text size="xs" muted>
                                  {c.sha} ({c.date}) {c.subject}
                                </Text>
                              ))}
                            </Stack>
                          ) : (
                            <Text size="xs" muted>
                              {t(locale, 'panel.gitNoUnmergedCommits', {
                                mainRef: detailMap[wt.id].mainRef
                              })}
                            </Text>
                          )}
                          {detailMap[wt.id].unpushedCommits.length > 0 ? (
                            <Stack gap="xs">
                              <Text size="xs" weight="semibold">
                                {t(locale, 'panel.gitUnpushedCommits', {
                                  count: detailMap[wt.id].unpushedCommits.length
                                })}
                              </Text>
                              {detailMap[wt.id].unpushedCommits.slice(0, 8).map((c) => (
                                <Text size="xs" muted>
                                  {c.sha} {c.subject}
                                </Text>
                              ))}
                            </Stack>
                          ) : null}
                          {detailMap[wt.id].developMergeLine ? (
                            <Text size="xs" muted>
                              {t(locale, 'panel.gitDevelopMerge', {
                                line: detailMap[wt.id].developMergeLine
                              })}
                            </Text>
                          ) : null}
                          {detailMap[wt.id].dirtyFiles.length > 0 ? (
                            <Stack gap="xs">
                              <Row justify="between">
                                <Text size="xs" weight="semibold">
                                  {t(locale, 'panel.gitDirtyFiles', {
                                    count: detailMap[wt.id].dirtyFiles.length
                                  })}
                                </Text>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onPress={() => void openWorktreeChanges(wt.id)}
                                >
                                  {t(locale, 'drawer.openAllDiffs')}
                                </Button>
                              </Row>
                              {detailMap[wt.id].dirtyFiles.slice(0, 8).map((f) => (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  icon="file"
                                  onPress={() => void openWorktreeChanges(wt.id, f.path)}
                                >
                                  {`[${f.status}] ${f.path}`}
                                </Button>
                              ))}
                            </Stack>
                          ) : null}
                        </Stack>
                      ) : null
                    ) : null}
                    {wtOpenAgents.length > 0 || plainTerms.length > 0 ? (
                      <Row gap="xs" wrap>
                        {wtOpenAgents.map((a) => {
                          const isWorking = a.state === 'working'
                          const isWait = a.state === 'waiting' || a.state === 'blocked'
                          const prefix = isWait
                            ? t(locale, 'badge.waitingReply')
                            : isWorking
                              ? t(locale, 'badge.liveWorking')
                              : 'Agent'
                          return (
                            <Button
                              variant="outline"
                              tone={isWait ? 'warning' : isWorking ? 'success' : 'accent'}
                              size="xs"
                              icon="agent"
                              tooltip={`${a.title} (${a.agent})`}
                              onPress={() => void focusAgent(a)}
                            >
                              {`${prefix}: ${a.agent}`}
                            </Button>
                          )
                        })}
                        {plainTerms.map((term) => (
                          <Button
                            variant="outline"
                            tone="neutral"
                            size="xs"
                            icon="terminal"
                            tooltip={`${label} · ${term.title}`}
                            onPress={() =>
                              void focusPlainTerminal(
                                wt.workspaceListId || wt.id,
                                term.handle,
                                term.terminalId
                              )
                            }
                          >
                            {t(locale, 'drawer.plainTerminal', { title: term.title })}
                          </Button>
                        ))}
                      </Row>
                    ) : null}
                  </Stack>
                </Card>
              )
            })
          )}
        </Stack>
      ) : subTab === 'sessions' ? (
        <Stack gap="xs">
          {targetWtId ? (
            <Button
              variant="solid"
              tone="accent"
              size="xs"
              icon="add"
              tooltip={t(locale, 'panel.newSessionTooltip', {
                repo: primaryWt?.repoName || t(locale, 'worker.targetWorkspaceFallback')
              })}
              onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
            >
              {primaryWt
                ? t(locale, 'panel.newSessionInRepo', { repo: primaryWt.repoName })
                : t(locale, 'drawer.startNewSession')}
            </Button>
          ) : null}
          {shownSessions.length === 0 ? (
            <EmptyState
              icon="agent"
              title={t(locale, 'panel.emptySessions.title')}
              description={t(locale, 'panel.emptySessions.desc')}
            />
          ) : (
            <>
              {shownSessions.map((a) => {
                const isOpen = a.kind !== 'history'
                const isWorking = a.state === 'working'
                const isWait = a.state === 'waiting' || a.state === 'blocked'
                const stateText = isWorking
                  ? t(locale, 'badge.liveWorking')
                  : isWait
                    ? t(locale, 'badge.waitingReply')
                    : isOpen
                      ? t(locale, 'badge.openIdle')
                      : t(locale, 'badge.history')
                const preview = formatPreviewText(a.lastMessage, locale, 140)
                return (
                  <Card
                    title={`${a.agent} · ${a.repoName} (${formatShortTime(a.updatedAt)})`}
                    description={a.title}
                  >
                    <Stack gap="xs">
                      <Row gap="xs" justify="between" align="center">
                        <Row gap="xs" align="center">
                          <Badge tone={isWorking ? 'success' : isWait ? 'warning' : 'neutral'}>
                            {stateText}
                          </Badge>
                          {a.updatedAt ? <RelativeTime at={a.updatedAt} muted /> : null}
                        </Row>
                        <Button
                          variant={a.terminalHandle || a.terminalId ? 'solid' : 'outline'}
                          tone={a.terminalHandle || a.terminalId ? 'accent' : 'neutral'}
                          size="xs"
                          icon="terminal"
                          onPress={() => void focusAgent(a)}
                        >
                          {a.terminalHandle || a.terminalId
                            ? t(locale, 'drawer.focusTerminal')
                            : t(locale, 'drawer.resumeSession')}
                        </Button>
                      </Row>
                      {preview ? (
                        <Text muted size="xs">
                          {preview}
                        </Text>
                      ) : null}
                    </Stack>
                  </Card>
                )
              })}
              {sessionTotal > shownSessions.length ? (
                <Text muted size="xs">
                  {t(locale, 'panel.sessionsTruncated', {
                    shown: shownSessions.length,
                    total: sessionTotal
                  })}
                </Text>
              ) : null}
            </>
          )}
        </Stack>
      ) : (
        <Stack gap="xs">
          <Row gap="xs" wrap>
            <Button
              variant="outline"
              tone="accent"
              size="xs"
              icon="edit"
              tooltip={pickText(
                locale,
                '在全宽看板中直接编辑本地笔记、PRD 链接与 Prompt 块',
                'Edit local notes, PRD link, and prompt blocks in the full board'
              )}
              onPress={() => void openFullBoard(card.key)}
            >
              {t(locale, 'panel.editNotesOnBoard')}
            </Button>
            {card.hasLocalNote ? (
              <Button
                variant="outline"
                size="xs"
                icon="file-text"
                onPress={() => void openNoteFile(card.key, false)}
              >
                {t(locale, 'drawer.openNoteFile')}
              </Button>
            ) : null}
          </Row>
          {card.handoff ? (
            <Callout tone="warning" title={pickText(locale, '挂起断点快照', 'Parked Handoff')}>
              {[
                card.handoff.blockedBy
                  ? pickText(
                      locale,
                      `等：${card.handoff.blockedBy}`,
                      `Blocked by: ${card.handoff.blockedBy}`
                    )
                  : '',
                card.handoff.summary
                  ? pickText(
                      locale,
                      `进度：${card.handoff.summary}`,
                      `Progress: ${card.handoff.summary}`
                    )
                  : '',
                card.handoff.mocked ? `Mock: ${card.handoff.mocked}` : '',
                card.handoff.nextStep
                  ? pickText(
                      locale,
                      `下一步：${card.handoff.nextStep}`,
                      `Next: ${card.handoff.nextStep}`
                    )
                  : ''
              ]
                .filter(Boolean)
                .join('\n')}
            </Callout>
          ) : null}
          {card.issueDescription ? (
            <Collapsible title={pickText(locale, 'Jira 需求描述', 'Jira Description')}>
              <Text size="xs">{card.issueDescription.slice(0, 600)}</Text>
            </Collapsible>
          ) : null}
          {card.notes ? (
            <Card
              title={pickText(locale, '本地笔记预览', 'Local Notes Preview')}
              description={card.noteFileName || undefined}
            >
              <Text size="xs">{card.notes.slice(0, 600)}</Text>
            </Card>
          ) : null}
          {card.promptBlocks.length > 0 ? (
            card.promptBlocks.map((p, idx) => (
              <Card
                title={p.title || pickText(locale, `预设 Prompt #${idx + 1}`, `Prompt #${idx + 1}`)}
                description={p.preview}
              >
                <Stack gap="xs">
                  <Code block>{p.content.slice(0, 420)}</Code>
                  {targetWtId ? (
                    <Button
                      variant="solid"
                      tone="accent"
                      size="xs"
                      icon="agent"
                      onPress={() =>
                        void sendPromptToWorktree(
                          card.key,
                          targetWtId,
                          p.content,
                          snap.defaultAgent || snap.availableAgents[0]
                        )
                      }
                    >
                      {t(locale, 'panel.sendPromptToCurrent')}
                    </Button>
                  ) : null}
                </Stack>
              </Card>
            ))
          ) : !card.notes && !card.handoff && !card.issueDescription ? (
            <EmptyState
              icon="file-text"
              title={t(locale, 'panel.emptyNotes.title')}
              description={t(locale, 'panel.emptyNotes.desc')}
            />
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}

export default function Panel() {
  // Subscribe to panel visibility so catch-up refresh fires automatically once visible again
  const isVisible = panelVisibleAtom ? read(panelVisibleAtom) : true
  if (isVisible && staleWhileHidden) {
    staleWhileHidden = false
    queueMicrotask(() => {
      if (!disposed) void refresh(false, true)
    })
  }

  const snap = read(snapshot)
  const locale = getLocale(snap)
  const isLoading = read(loading)
  const ctx = read(focusCtx)
  const mode = read(viewMode)
  const subTab = read(currentSubTab)
  const q = read(search)
  const activeTab = read(allTab)
  const msg = read(notice)
  const expandedWtId = read(expandedGitWtId)
  const detailMap = read(gitDetailCache)
  const loadingGitId = read(gitDetailLoadingId)

  const cards = snap ? filterCards(snap.missions, activeTab, q) : []
  const closedSearchMatches =
    snap && q.trim()
      ? (snap.closedIssues ?? [])
          .filter((n) =>
            `${n.key} ${n.summary} ${n.status}`.toLowerCase().includes(q.trim().toLowerCase())
          )
          .slice(0, 5)
      : []
  const openSessions = snap ? getOpenSessions(snap.missions) : []
  const hasWaitingSession = openSessions.some(
    ({ agent }) => agent.state === 'waiting' || agent.state === 'blocked'
  )

  return (
    <Stack gap="sm">
      <Row gap="xs" justify="between" align="center">
        <Tabs
          label={t(locale, 'panel.viewLabel')}
          value={mode}
          onChange={(v) => set(viewMode, v as 'current' | 'all')}
        >
          <Tab value="current" label={t(locale, 'panel.view.current')} />
          <Tab value="all" label={t(locale, 'panel.view.all')} />
        </Tabs>
        <Row gap="xs" align="center">
          <IconButton
            icon="refresh"
            label={t(locale, 'panel.refresh')}
            tooltip={pickText(locale, '立即刷新数据', 'Refresh snapshot now')}
            variant="ghost"
            size="xs"
            onPress={() => void refresh(true)}
          />
          <IconButton
            icon="layers"
            label={t(locale, 'panel.openFullBoard')}
            tooltip={`${t(locale, 'panel.openFullBoard')} (⌘⇧B)`}
            variant="ghost"
            size="xs"
            onPress={() => void openFullBoard()}
          />
        </Row>
      </Row>

      {msg ? (
        <Text tone={msg.tone} size="xs">
          {msg.text}
        </Text>
      ) : null}

      {isLoading && !snap ? (
        <Spinner label={t(locale, 'board.loading')} />
      ) : !snap ? (
        <EmptyState
          icon="layers"
          title={pickText(locale, '暂无数据', 'No data yet')}
          description={pickText(locale, '点击右上角刷新重新加载。', 'Click refresh above to retry.')}
        />
      ) : mode === 'current' ? (
        renderCurrentMissionView(snap, locale, ctx, subTab, expandedWtId, detailMap, loadingGitId)
      ) : (
        <Stack gap="sm">
          <Input
            label={t(locale, 'panel.searchLabel')}
            labelHidden
            type="search"
            placeholder={t(locale, 'panel.searchPlaceholder')}
            value={q}
            onChange={(v) => set(search, v)}
          />

          <Tabs
            label={pickText(locale, '任务筛选', 'Mission filter')}
            value={activeTab}
            onChange={(v) => set(allTab, v as 'live' | 'focus' | 'waiting' | 'cleanup' | 'all')}
          >
            <Tab value="focus" label={t(locale, 'panel.tab.focus')} />
            <Tab
              value="live"
              label={
                snap.stats.openAgents > 0
                  ? `${t(locale, 'panel.tab.live')} (${snap.stats.openAgents})`
                  : t(locale, 'panel.tab.live')
              }
            />
            <Tab
              value="waiting"
              label={
                snap.stats.waiting > 0
                  ? `${t(locale, 'panel.tab.waiting')} (${snap.stats.waiting})`
                  : t(locale, 'panel.tab.waiting')
              }
            />
            <Tab
              value="cleanup"
              label={
                snap.stats.cleanup > 0
                  ? `${t(locale, 'panel.tab.cleanup')} (${snap.stats.cleanup})`
                  : t(locale, 'panel.tab.cleanup')
              }
            />
            <Tab value="all" label={t(locale, 'panel.tab.all')} />
          </Tabs>

          {openSessions.length > 0 && !q.trim() && (activeTab === 'focus' || activeTab === 'live') ? (
            <Collapsible
              title={t(locale, 'panel.openMainSessions', { count: openSessions.length })}
              defaultOpen={hasWaitingSession}
            >
              <Stack gap="xs">
                {openSessions.slice(0, 8).map(({ cardKey, agent }) => {
                  const card = snap.missions.find((m) => m.key === cardKey)
                  const wtUnread = Boolean(
                    card?.worktrees.find((w) => w.id === agent.worktreeId)?.isUnread
                  )
                  const isWait = agent.state === 'waiting' || agent.state === 'blocked'
                  const isWorking = agent.state === 'working'
                  const prefix = isWait
                    ? t(locale, 'badge.waitingReply')
                    : isWorking
                      ? t(locale, 'badge.liveWorking')
                      : wtUnread
                        ? t(locale, 'badge.unreadDone')
                        : pickText(locale, '空闲', 'Idle')
                  const tone = isWait
                    ? 'warning'
                    : isWorking
                      ? 'success'
                      : wtUnread
                        ? 'accent'
                        : 'neutral'
                  return (
                    <Button
                      variant="outline"
                      tone={tone}
                      size="xs"
                      icon="terminal"
                      tooltip={`${agent.title} (${agent.agent})`}
                      onPress={() => void focusAgent(agent)}
                    >
                      {`[${prefix}] ${formatSessionJumpLabel(cardKey, agent)}`}
                    </Button>
                  )
                })}
              </Stack>
            </Collapsible>
          ) : null}

          {cards.length === 0 && closedSearchMatches.length === 0 ? (
            <Stack gap="xs">
              <EmptyState
                icon="layers"
                title={pickText(locale, '当前筛选无任务', 'No missions match this filter')}
                description={pickText(
                  locale,
                  '可切换筛选条件，或打开全宽看板新建自定义任务。',
                  'Try another filter or open the full board to create a custom mission.'
                )}
              />
              <Button
                variant="outline"
                tone="accent"
                size="xs"
                icon="layers"
                onPress={() => void openFullBoard()}
              >
                {t(locale, 'panel.openFullBoard')}
              </Button>
            </Stack>
          ) : (
            <Stack gap="xs">
              {cards.slice(0, 25).map((card) => {
                const openAgent = pickPrimaryOpenAgent(card)
                const firstWt = card.worktrees[0]
                const cleanProgress = formatPreviewText(card.latestProgress, locale, 100)
                const fallbackDesc = pickText(
                  locale,
                  `${card.worktrees.length} 仓 · 主会话 ${card.mainSessionCount}`,
                  `${card.worktrees.length} ${card.worktrees.length === 1 ? 'repo' : 'repos'} · ${card.mainSessionCount} ${card.mainSessionCount === 1 ? 'session' : 'sessions'}`
                )
                return (
                  <Card
                    title={
                      card.title && card.title !== card.key
                        ? `${card.key} · ${card.title}`
                        : card.key
                    }
                    description={cleanProgress || fallbackDesc}
                  >
                    <Stack gap="xs">
                      <Row gap="xs" wrap>
                        {openAgent ? (
                          <Button
                            variant={
                              openAgent.state === 'done' && card.unreadDoneAgentCount === 0
                                ? 'outline'
                                : 'solid'
                            }
                            tone={
                              openAgent.state === 'waiting' || openAgent.state === 'blocked'
                                ? 'warning'
                                : openAgent.state === 'working'
                                  ? 'success'
                                  : card.unreadDoneAgentCount > 0
                                    ? 'accent'
                                    : 'neutral'
                            }
                            size="xs"
                            icon="terminal"
                            onPress={() => void focusAgent(openAgent)}
                          >
                            {openAgent.state === 'waiting' || openAgent.state === 'blocked'
                              ? pickText(locale, '待回复 · 直达', 'Needs Reply · Focus')
                              : openAgent.state === 'working'
                                ? pickText(
                                    locale,
                                    `执行中 · 直达 (${formatShortTime(openAgent.updatedAt)})`,
                                    `Working · Focus (${formatShortTime(openAgent.updatedAt)})`
                                  )
                                : card.unreadDoneAgentCount > 0
                                  ? pickText(
                                      locale,
                                      `未读 · 直达 (${formatShortTime(openAgent.updatedAt)})`,
                                      `Unread · Focus (${formatShortTime(openAgent.updatedAt)})`
                                    )
                                  : pickText(
                                      locale,
                                      `空闲会话 · 直达 (${formatShortTime(openAgent.updatedAt)})`,
                                      `Idle · Focus (${formatShortTime(openAgent.updatedAt)})`
                                    )}
                          </Button>
                        ) : null}
                        {firstWt ? (
                          <Button
                            variant="outline"
                            size="xs"
                            icon="branch"
                            onPress={() => void openWorktree(firstWt.workspaceListId || firstWt.id)}
                          >
                            {firstWt.branch
                              ? `${firstWt.repoName} · ${firstWt.branch}`
                              : firstWt.repoName}
                          </Button>
                        ) : null}
                        {card.worktrees.length === 1 && firstWt ? (
                          <Button
                            variant="outline"
                            tone="accent"
                            size="xs"
                            icon="add"
                            tooltip={t(locale, 'panel.newSessionTooltip', { repo: firstWt.repoName })}
                            onPress={() =>
                              void startNewSession(
                                card.key,
                                firstWt.workspaceListId || firstWt.id,
                                firstWt.repoName
                              )
                            }
                          >
                            {t(locale, 'drawer.newSession')}
                          </Button>
                        ) : card.worktrees.length > 1 ? (
                          <Button
                            variant="outline"
                            tone="accent"
                            size="xs"
                            icon="add"
                            tooltip={pickText(
                              locale,
                              `此任务关联 ${card.worktrees.length} 个工作区，在全宽看板中选择目标仓与 Agent 新开会话`,
                              `Linked to ${card.worktrees.length} worktrees; open board to pick repo & agent`
                            )}
                            onPress={() => void openFullBoard(card.key, true)}
                          >
                            {t(locale, 'drawer.newSession')}
                          </Button>
                        ) : null}
                        {card.jiraClosedWorkPending ? (
                          <Badge tone="warning">
                            {t(locale, 'badge.jiraClosedPending', { status: card.issueStatus })}
                          </Badge>
                        ) : card.issueStatus ? (
                          <Badge>{card.issueStatus}</Badge>
                        ) : null}
                      </Row>

                      {card.worktrees.length > 1 ? (
                        <Collapsible
                          title={pickText(
                            locale,
                            `其余 ${card.worktrees.length - 1} 个仓库工作区`,
                            `${card.worktrees.length - 1} more worktree(s)`
                          )}
                        >
                          <Stack gap="xs">
                            {card.worktrees.slice(1).map((wt) => (
                              <Button
                                variant="ghost"
                                size="xs"
                                icon="branch"
                                onPress={() => void openWorktree(wt.workspaceListId || wt.id)}
                              >
                                {wt.branch ? `${wt.repoName} · ${wt.branch}` : wt.repoName}
                              </Button>
                            ))}
                          </Stack>
                        </Collapsible>
                      ) : null}
                    </Stack>
                  </Card>
                )
              })}
              {closedSearchMatches.length > 0 ? (
                <Card
                  title={pickText(
                    locale,
                    `已关闭 Jira 任务 (${closedSearchMatches.length})`,
                    `Closed Jira Issues (${closedSearchMatches.length})`
                  )}
                  description={pickText(
                    locale,
                    '若仍有未完成的本地收尾工作，可直接拉回看板继续跟进',
                    'Reopen into active columns if local work is still in progress'
                  )}
                >
                  <Stack gap="xs">
                    {closedSearchMatches.map((note) => (
                      <Row gap="xs" justify="between" align="center">
                        <Stack gap="none">
                          <Row gap="xs" align="center">
                            <Text size="xs" weight="semibold">
                              {note.key}
                            </Text>
                            <Badge tone="warning">{note.status}</Badge>
                          </Row>
                          <Text size="xs" muted truncate>
                            {note.summary}
                          </Text>
                        </Stack>
                        <Button
                          variant="outline"
                          tone="accent"
                          size="xs"
                          onPress={() => void reopenClosedFromSidebar(note.key, 'todo')}
                        >
                          {t(locale, 'board.reopenTodo')}
                        </Button>
                      </Row>
                    ))}
                  </Stack>
                </Card>
              ) : null}
            </Stack>
          )}
        </Stack>
      )}
    </Stack>
  )
}
