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

function formatPreviewText(raw: string, maxLen = 140): string {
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
  try {
    const res = await plugin.request('mission.newSession', { missionKey, worktreeId })
    if (!res?.ok) {
      showNotice(res?.message || '新开会话失败', 'danger')
      return
    }
    showNotice(`已在 ${repoName || '目标工作区'} 新开 ${res.agent} 会话`, 'success')
    void refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function toggleShippedFromSidebar(missionKey: string, shipped: boolean): Promise<void> {
  try {
    await plugin.request('mission.toggleShipped', { missionKey, shipped })
    showNotice(shipped ? '已标记上线' : '已取消上线标记', 'success')
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function reopenClosedFromSidebar(missionKey: string, column: 'todo' | 'doing'): Promise<void> {
  try {
    await plugin.request('mission.moveColumn', { missionKey, column })
    showNotice(`已将 ${missionKey} 拉回${column === 'todo' ? '待开发' : '开发中'}`, 'success')
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function quickResumeMission(missionKey: string, worktreeId?: string): Promise<void> {
  try {
    await plugin.request('mission.resume', {
      missionKey,
      ...(worktreeId ? { worktreeId } : {}),
      launchAgent: false
    })
    showNotice('已恢复为开发中并切换到工作区', 'success')
    await refresh(false, true)
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function quickLinkWorktree(worktreeId: string): Promise<void> {
  const targetKey = read(quickLinkInput).trim()
  if (!targetKey) return
  try {
    await plugin.request('mission.linkWorktree', { worktreeId, missionKey: targetKey })
    set(quickLinkInput, '')
    showNotice(`已归并到 ${targetKey.toUpperCase()}`, 'success')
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
  try {
    await plugin.request('mission.sendPrompt', {
      missionKey,
      worktreeId,
      ...(agent ? { agent } : {}),
      prompt
    })
    showNotice('已发送 Prompt 到目标工作区 Agent', 'success')
  } catch (err) {
    showNotice(err instanceof Error ? err.message : String(err), 'danger')
  }
}

async function openNoteFile(missionKey: string, createIfMissing = false): Promise<void> {
  try {
    const res = await plugin.request('mission.openNoteFile', {
      missionKey,
      createIfMissing
    })
    if (!res?.ok) {
      showNotice(res?.message || '打开笔记文件失败', 'danger')
      return
    }
    showNotice(res.message || '已打开本地笔记文件', 'success')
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
          title={ctx ? `当前工作区：${ctx.displayName || ctx.branch || '未命名'}` : '未识别到关联任务'}
        >
          当前工作区暂未绑定到多仓任务卡片。你可以切到「全部任务」浏览或打开全宽看板进行归组。
        </Callout>
        {openSessions.length > 0 ? (
          <Card title={`开着的主会话 (${openSessions.length}) · 点即跳`}>
            <Stack gap="xs">
              {openSessions.slice(0, 8).map(({ cardKey, agent }) => {
                const c = snap.missions.find((m) => m.key === cardKey)
                const wtUnread = Boolean(
                  c?.worktrees.find((w) => w.id === agent.worktreeId)?.isUnread
                )
                const isWait = agent.state === 'waiting' || agent.state === 'blocked'
                const isWorking = agent.state === 'working'
                const prefix = isWait ? '待回复' : isWorking ? '执行' : wtUnread ? '未读' : '空闲'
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
  const targetWtId = activeWorktree?.workspaceListId || activeWorktree?.id || card.worktrees[0]?.workspaceListId || card.worktrees[0]?.id || ''

  const primaryWt = activeWorktree ?? card.worktrees[0]
  const headerTitle =
    card.source === 'orphan'
      ? primaryWt?.repoName || card.key.replace(/^WT:/, '')
      : card.key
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
        tooltip="在全宽看板中直接定位到此任务卡片"
        onPress={() => void openFullBoard(card.key)}
      >
        看板定位
      </Button>
      {targetWtId ? (
        <Button
          variant="outline"
          tone="accent"
          size="xs"
          icon="add"
          tooltip={`用默认 Agent 在 ${primaryWt?.repoName || '当前工作区'} 新开干净会话`}
          onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
        >
          新会话
        </Button>
      ) : null}
      {card.column === 'waiting' ? (
        <Button
          variant="solid"
          tone="warning"
          size="xs"
          icon="play"
          tooltip="解除等后端挂起状态并恢复为开发中"
          onPress={() => void quickResumeMission(card.key, targetWtId || undefined)}
        >
          唤醒续做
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
          {card.shippedMarked ? '已上线 ✓' : '标已上线'}
        </Button>
      ) : null}
      {card.jiraUrl ? (
        <Button
          variant="outline"
          size="xs"
          icon="link"
          onPress={() => void shell.openExternal(card.jiraUrl)}
        >
          Jira
        </Button>
      ) : null}
      {card.docUrl ? (
        <Button
          variant="outline"
          size="xs"
          icon="file-text"
          onPress={() => void shell.openExternal(card.docUrl)}
        >
          PRD
        </Button>
      ) : null}
      {card.hasLocalNote ? (
        <Button
          variant="outline"
          size="xs"
          icon="file"
          tooltip="打开本地 Markdown 笔记文件"
          onPress={() => void openNoteFile(card.key, false)}
        >
          笔记 .md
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
                  <Badge tone="warning">{`Jira ${card.issueStatus} · 未合主干`}</Badge>
                ) : card.issueStatus ? (
                  <Badge>{card.issueStatus}</Badge>
                ) : null}
                {card.shippedMarked ? <Badge tone="success">已上线</Badge> : null}
                {card.handoff?.blockedBy ? (
                  <Badge tone="warning">等：{card.handoff.blockedBy}</Badge>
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
                  tooltip={`用默认 Agent 在 ${primaryWt?.repoName || '当前工作区'} 新开干净会话`}
                  onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
                >
                  新会话
                </Button>
              ) : null}
              <Button
                variant="outline"
                tone="accent"
                size="xs"
                icon="layers"
                tooltip="在全宽看板中直接定位到此任务卡片"
                onPress={() => void openFullBoard(card.key)}
              >
                看板定位
              </Button>
            </Row>
          </Row>
          {primaryWt ? (
            <Row gap="xs" align="center">
              <Input
                label="归并到 Jira 或战役"
                labelHidden
                placeholder="输入 Jira Key / 战役名归并…"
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
                归并
              </Button>
            </Row>
          ) : null}
        </Stack>
      )}

      <Tabs
        label="当前任务详情"
        value={subTab}
        onChange={(v) => set(currentSubTab, v as 'worktrees' | 'sessions' | 'notes')}
      >
        <Tab value="worktrees" label={`多仓 (${card.worktrees.length})`} />
        <Tab value="sessions" label={`主会话 (${sessionTotal})`} />
        <Tab value="notes" label={`笔记/Prompt (${card.promptBlocks.length})`} />
      </Tabs>

      {subTab === 'worktrees' ? (
        <Stack gap="xs">
          {card.worktrees.length === 0 ? (
            <EmptyState
              icon="branch"
              title="暂无关联工作区"
              description="打开全宽看板按仓库规范新增 Worktree。"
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
                  title={isCur ? `● ${wt.repoName}（当前）` : wt.repoName}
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
                          切换到此仓
                        </Button>
                      ) : (
                        <Badge tone="success">当前所在</Badge>
                      )}
                      <Button
                        variant="outline"
                        size="xs"
                        icon="add"
                        tooltip={`用默认 Agent 在 ${wt.repoName} 新开干净会话`}
                        onPress={() =>
                          void startNewSession(card.key, wt.workspaceListId || wt.id, wt.repoName)
                        }
                      >
                        新会话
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
                              已合主分支
                            </Button>
                          ) : gs.noOwnCommitsBaseRef ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              尚无新提交
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              tone="warning"
                              size="xs"
                              tooltip="点击查看尚未合入主分支的 commit 列表"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              未合主分支
                            </Button>
                          )}
                          {gs.mergedToDevelop ? (
                            <Button
                              variant="outline"
                              tone={gs.mergedToMainRef ? 'neutral' : 'warning'}
                              size="xs"
                              tooltip="点击查看 develop 合入与提交详情"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              已合 develop
                            </Button>
                          ) : null}
                          {gs.dirtyCount > 0 ? (
                            <Button
                              variant="solid"
                              tone="danger"
                              size="xs"
                              tooltip="点击直接在 Orca 打开未提交文件的 Diff"
                              onPress={() => void openWorktreeChanges(wt.id)}
                            >
                              未提交 {gs.dirtyCount}
                            </Button>
                          ) : null}
                          {gs.unpushedCount > 0 ? (
                            <Button
                              variant="outline"
                              tone="warning"
                              size="xs"
                              tooltip="点击查看未推送的 commit"
                              onPress={() => void toggleGitDetail(wt.id)}
                            >
                              未推送 {gs.unpushedCount}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                    </Row>
                    {expandedWtId === wt.id ? (
                      loadingGitId === wt.id ? (
                        <Spinner label="读取 Git 提交记录…" />
                      ) : detailMap[wt.id] ? (
                        <Stack gap="xs">
                          <Separator />
                          {detailMap[wt.id].unmergedCommits.length > 0 ? (
                            <Stack gap="xs">
                              <Text size="xs" weight="semibold">
                                未合入 {detailMap[wt.id].mainRef} 的提交（
                                {detailMap[wt.id].unmergedCommits.length}）
                              </Text>
                              {detailMap[wt.id].unmergedCommits.slice(0, 8).map((c) => (
                                <Text size="xs" muted>
                                  {c.sha} ({c.date}) {c.subject}
                                </Text>
                              ))}
                            </Stack>
                          ) : (
                            <Text size="xs" muted>
                              相对 {detailMap[wt.id].mainRef} 暂无未合入的独立提交。
                            </Text>
                          )}
                          {detailMap[wt.id].unpushedCommits.length > 0 ? (
                            <Stack gap="xs">
                              <Text size="xs" weight="semibold">
                                未推送提交（{detailMap[wt.id].unpushedCommits.length}）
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
                              develop 合入：{detailMap[wt.id].developMergeLine}
                            </Text>
                          ) : null}
                          {detailMap[wt.id].dirtyFiles.length > 0 ? (
                            <Stack gap="xs">
                              <Row justify="between">
                                <Text size="xs" weight="semibold">
                                  未提交文件（{detailMap[wt.id].dirtyFiles.length}）
                                </Text>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onPress={() => void openWorktreeChanges(wt.id)}
                                >
                                  打开全部 Diff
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
                          const prefix = isWait ? '待回复' : isWorking ? '执行' : 'Agent'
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
                        {plainTerms.map((t) => (
                          <Button
                            variant="outline"
                            tone="neutral"
                            size="xs"
                            icon="terminal"
                            tooltip={`${label} · ${t.title}`}
                            onPress={() =>
                              void focusPlainTerminal(
                                wt.workspaceListId || wt.id,
                                t.handle,
                                t.terminalId
                              )
                            }
                          >
                            {`终端: ${t.title}`}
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
              tooltip={`在 ${primaryWt?.repoName || '目标工作区'} 新开干净 Agent 会话`}
              onPress={() => void startNewSession(card.key, targetWtId, primaryWt?.repoName)}
            >
              {primaryWt ? `在 ${primaryWt.repoName} 新开会话` : '新开会话'}
            </Button>
          ) : null}
          {shownSessions.length === 0 ? (
            <EmptyState icon="agent" title="暂无主会话" description="该任务下还没有记录的主会话。" />
          ) : (
            <>
              {shownSessions.map((a) => {
                const isOpen = a.kind !== 'history'
                const isWorking = a.state === 'working'
                const isWait = a.state === 'waiting' || a.state === 'blocked'
                const stateText = isWorking
                  ? '执行中'
                  : isWait
                    ? '待回复'
                    : isOpen
                      ? '已打开·空闲'
                      : '历史'
                const preview = formatPreviewText(a.lastMessage, 140)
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
                          {a.terminalHandle || a.terminalId ? '定位终端' : '恢复会话'}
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
                  {`仅展示最近 ${shownSessions.length} 条，共 ${sessionTotal} 条（可在全宽看板查看完整列表）`}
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
              tooltip="在全宽看板中直接编辑本地笔记、PRD 链接与 Prompt 块"
              onPress={() => void openFullBoard(card.key)}
            >
              在全宽看板中编辑笔记
            </Button>
            {card.hasLocalNote ? (
              <Button
                variant="outline"
                size="xs"
                icon="file-text"
                onPress={() => void openNoteFile(card.key, false)}
              >
                打开 .md
              </Button>
            ) : null}
          </Row>
          {card.handoff ? (
            <Callout tone="warning" title="挂起断点快照">
              {[
                card.handoff.blockedBy ? `等：${card.handoff.blockedBy}` : '',
                card.handoff.summary ? `进度：${card.handoff.summary}` : '',
                card.handoff.mocked ? `Mock：${card.handoff.mocked}` : '',
                card.handoff.nextStep ? `下一步：${card.handoff.nextStep}` : ''
              ]
                .filter(Boolean)
                .join('\n')}
            </Callout>
          ) : null}
          {card.issueDescription ? (
            <Collapsible title="Jira 需求描述">
              <Text size="xs">{card.issueDescription.slice(0, 600)}</Text>
            </Collapsible>
          ) : null}
          {card.notes ? (
            <Card title="本地笔记预览" description={card.noteFileName || undefined}>
              <Text size="xs">{card.notes.slice(0, 600)}</Text>
            </Card>
          ) : null}
          {card.promptBlocks.length > 0 ? (
            card.promptBlocks.map((p, idx) => (
              <Card title={p.title || `预设 Prompt #${idx + 1}`} description={p.preview}>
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
                      发送到当前工作区 Agent
                    </Button>
                  ) : null}
                </Stack>
              </Card>
            ))
          ) : !card.notes && !card.handoff && !card.issueDescription ? (
            <EmptyState
              icon="file-text"
              title="暂无本地笔记或断点"
              description="点击上方按钮打开全宽看板，即可直接编辑任务笔记、PRD 链接和预设 Prompt 块。"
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
          .filter((n) => `${n.key} ${n.summary} ${n.status}`.toLowerCase().includes(q.trim().toLowerCase()))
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
          label="侧边栏模式"
          value={mode}
          onChange={(v) => set(viewMode, v as 'current' | 'all')}
        >
          <Tab value="current" label="当前任务" />
          <Tab value="all" label="全部任务" />
        </Tabs>
        <Row gap="xs" align="center">
          <IconButton
            icon="refresh"
            label="刷新"
            tooltip="立即刷新数据"
            variant="ghost"
            size="xs"
            onPress={() => void refresh(true)}
          />
          <IconButton
            icon="layers"
            label="打开全宽看板"
            tooltip="打开全宽看板 (⌘⇧B)"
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
        <Spinner label="加载任务看板…" />
      ) : !snap ? (
        <EmptyState icon="layers" title="暂无数据" description="点击右上角刷新重新加载。" />
      ) : mode === 'current' ? (
        renderCurrentMissionView(snap, ctx, subTab, expandedWtId, detailMap, loadingGitId)
      ) : (
        <Stack gap="sm">
          <Input
            label="搜索任务"
            labelHidden
            type="search"
            placeholder="搜 Jira Key / 仓库 / 分支 / 会话…"
            value={q}
            onChange={(v) => set(search, v)}
          />

          <Tabs
            label="任务筛选"
            value={activeTab}
            onChange={(v) =>
              set(allTab, v as 'live' | 'focus' | 'waiting' | 'cleanup' | 'all')
            }
          >
            <Tab value="focus" label="焦点" />
            <Tab
              value="live"
              label={snap.stats.openAgents > 0 ? `会话 (${snap.stats.openAgents})` : '会话'}
            />
            <Tab
              value="waiting"
              label={snap.stats.waiting > 0 ? `等后端 (${snap.stats.waiting})` : '等后端'}
            />
            <Tab
              value="cleanup"
              label={snap.stats.cleanup > 0 ? `待清 (${snap.stats.cleanup})` : '待清'}
            />
            <Tab value="all" label="全部" />
          </Tabs>

          {openSessions.length > 0 && !q.trim() && (activeTab === 'focus' || activeTab === 'live') ? (
            <Collapsible
              title={`开着的主会话 (${openSessions.length}) · 点即跳`}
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
                  const prefix = isWait ? '待回复' : isWorking ? '执行' : wtUnread ? '未读' : '空闲'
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
            <EmptyState
              icon="layers"
              title="当前筛选无任务"
              description="可切换筛选条件，或使用右上角按钮 / ⌘⇧B 打开全宽看板。"
            />
          ) : (
            <Stack gap="xs">
              {cards.slice(0, 25).map((card) => {
                const openAgent = pickPrimaryOpenAgent(card)
                const firstWt = card.worktrees[0]
                const cleanProgress = formatPreviewText(card.latestProgress, 100)
                return (
                  <Card
                    title={
                      card.title && card.title !== card.key
                        ? `${card.key} · ${card.title}`
                        : card.key
                    }
                    description={
                      cleanProgress ||
                      `${card.worktrees.length} 仓 · 主会话 ${card.mainSessionCount}`
                    }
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
                              ? '待回复 · 直达'
                              : openAgent.state === 'working'
                                ? `执行中 · 直达 (${formatShortTime(openAgent.updatedAt)})`
                                : card.unreadDoneAgentCount > 0
                                  ? `未读 · 直达 (${formatShortTime(openAgent.updatedAt)})`
                                  : `空闲会话 · 直达 (${formatShortTime(openAgent.updatedAt)})`}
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
                            tooltip={`用默认 Agent 在 ${firstWt.repoName} 新开干净会话`}
                            onPress={() =>
                              void startNewSession(
                                card.key,
                                firstWt.workspaceListId || firstWt.id,
                                firstWt.repoName
                              )
                            }
                          >
                            新会话
                          </Button>
                        ) : card.worktrees.length > 1 ? (
                          <Button
                            variant="outline"
                            tone="accent"
                            size="xs"
                            icon="add"
                            tooltip={`此任务关联 ${card.worktrees.length} 个工作区，在全宽看板中选择目标仓与 Agent 新开会话`}
                            onPress={() => void openFullBoard(card.key, true)}
                          >
                            新会话
                          </Button>
                        ) : null}
                        {card.jiraClosedWorkPending ? (
                          <Badge tone="warning">{`Jira ${card.issueStatus} · 未合主干`}</Badge>
                        ) : card.issueStatus ? (
                          <Badge>{card.issueStatus}</Badge>
                        ) : null}
                      </Row>

                      {card.worktrees.length > 1 ? (
                        <Collapsible title={`其余 ${card.worktrees.length - 1} 个仓库工作区`}>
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
                  title={`已关闭 Jira 任务 (${closedSearchMatches.length})`}
                  description="若仍有未完成的本地收尾工作，可直接拉回看板继续跟进"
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
                          拉回待开发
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
