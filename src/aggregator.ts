import { t, type UiLocale } from './i18n.ts'
import { extractJiraKey } from './jira.ts'
import type {
  BoardDiagnostics,
  BoardSnapshot,
  BoardStats,
  ClosedIssueRef,
  HandoffNote,
  JiraIssueSummary,
  MissionAgent,
  MissionCard,
  MissionColumnId,
  MissionMeta,
  MissionNote,
  MissionRun,
  MissionWorktree,
  RepoConvention,
  RepoOption
} from './protocol'

export interface AggregatorInput {
  worktrees: MissionWorktree[]
  agents: MissionAgent[]
  runs: MissionRun[]
  jiraIssues: JiraIssueSummary[]
  localNotes: MissionNote[]
  repos: RepoOption[]
  metas: Record<string, MissionMeta>
  conventions: RepoConvention[]
  showMainWorktrees: boolean
  locale?: UiLocale
  defaultAgent?: string
  availableAgents?: string[]
  diagnostics: BoardDiagnostics
}

const ABANDONED_STATUS_RE =
  /废弃|取消|关闭不修|不修复|重复|无效|遗留|cancel(?:led|ed)?|won'?t\s*(?:do|fix)|abandoned|obsolete|duplicate|invalid|rejected|declined/i

const TESTING_STATUS_RE =
  /测试|联调|验收|待验证|验证中|评审|审核|已解决|code\s*review|in\s*review|\breview\b|\bqa\b|test(?:ing)?|verif(?:y|ication)|\buat\b|staging|ready\s*for\s*(?:qa|test|release)|\bresolved\b/i

const DONE_STATUS_FALLBACK_RE =
  /已上线|已完成|已关闭|已发布|done|closed|released|completed|shipped/i

const TODO_STATUS_FALLBACK_RE =
  /未处理|待开发|待处理|待办|新建|重新打开|已挂起|方案中|\bopen\b|to\s*do|backlog|reopen(?:ed)?|\bnew\b|triage/i

const IN_PROGRESS_STATUS_FALLBACK_RE = /开发中|进行中|处理中|in\s*progress|doing|active/i

const TESTING_WORKSPACE_STATUSES = new Set(['in-review', 'testing', 'review'])
const DONE_WORKSPACE_STATUSES = new Set(['completed', 'done', 'archived'])

export const DEFAULT_REPO_CONVENTIONS: RepoConvention[] = []

export function isAbandonedIssueStatus(statusName: string): boolean {
  return Boolean(statusName && ABANDONED_STATUS_RE.test(statusName))
}

export function isTestingIssueStatus(statusName: string): boolean {
  return Boolean(statusName && TESTING_STATUS_RE.test(statusName))
}

export function isDoneIssueStatus(statusCategoryKey: string, statusName: string): boolean {
  const cat = (statusCategoryKey || '').trim().toLowerCase()
  if (cat === 'done') return true
  if (cat === 'new' || cat === 'indeterminate') return false
  return Boolean(statusName && DONE_STATUS_FALLBACK_RE.test(statusName))
}

export function isTodoIssueStatus(statusCategoryKey: string, statusName: string): boolean {
  const cat = (statusCategoryKey || '').trim().toLowerCase()
  if (cat === 'new' || cat === 'to do') return true
  if (cat === 'indeterminate' || cat === 'done') return false
  return Boolean(statusName && TODO_STATUS_FALLBACK_RE.test(statusName))
}

export function isInProgressIssueStatus(statusCategoryKey: string, statusName: string): boolean {
  const cat = (statusCategoryKey || '').trim().toLowerCase()
  if (cat === 'indeterminate') return true
  if (cat === 'new' || cat === 'done') return false
  return Boolean(statusName && IN_PROGRESS_STATUS_FALLBACK_RE.test(statusName))
}

export function isClosedJiraIssue(issue: Pick<JiraIssueSummary, 'statusCategoryKey' | 'statusName'>): boolean {
  return (
    isAbandonedIssueStatus(issue.statusName) ||
    isDoneIssueStatus(issue.statusCategoryKey, issue.statusName)
  )
}

export function renderBranchTemplate(template: string, key: string, slug?: string): string {
  const safeKey = key.trim()
  const safeSlug = (slug || safeKey)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return template
    .replace(/\{KEY\}/g, safeKey.toUpperCase())
    .replace(/\{key\}/g, safeKey.toLowerCase())
    .replace(/\{slug\}/g, safeSlug || 'task')
}

export function deriveMissionKeyForWorktree(
  wt: MissionWorktree,
  worktreeToMetaKey: Map<string, string>
): { key: string; source: 'jira' | 'campaign' | 'orphan' } {
  const mapped = worktreeToMetaKey.get(wt.id)
  if (mapped) {
    return { key: mapped, source: extractJiraKey(mapped) ? 'jira' : 'campaign' }
  }
  if (wt.jiraKeys.length > 0) {
    return { key: wt.jiraKeys[0].toUpperCase(), source: 'jira' }
  }
  const fromBranch = extractJiraKey(wt.branch)
  if (fromBranch) {
    return { key: fromBranch, source: 'jira' }
  }
  const fromName = extractJiraKey(wt.displayName)
  if (fromName) {
    return { key: fromName, source: 'jira' }
  }

  const cleanBranch = wt.branch.replace(/^refs\/heads\//, '')
  const slug = cleanBranch.replace(/^(feat|fix|chore|refactor)\//i, '')
  return {
    key: `WT:${wt.repoName}/${slug || wt.displayName}`,
    source: 'orphan'
  }
}

const WORKER_TITLE_RE = /^(?:worker-task_[a-z0-9]+|dispatch[_:-][a-z0-9]+|subagent\b|helper[_:-])/i

export function isMainAgentSession(title: string): boolean {
  const trimmed = (title || '').trim()
  if (!trimmed) return true
  return !WORKER_TITLE_RE.test(trimmed)
}

export function resolveColumn(params: {
  meta?: MissionMeta
  jira?: JiraIssueSummary
  worktrees: MissionWorktree[]
  agents: MissionAgent[]
  locale?: UiLocale
}): {
  column: MissionColumnId
  isZombie: boolean
  zombieReason: string
  jiraClosedWorkPending: boolean
  allWorktreesMerged: boolean
  hasDirtyWorktree: boolean
} {
  const { meta, jira, worktrees, agents } = params
  const locale: UiLocale = params.locale ?? 'en'
  const featureWorktrees = worktrees.filter((w) => !w.isMainWorktree)
  const issueStatus = jira?.statusName ?? ''
  const issueCategory = jira?.statusCategoryKey ?? ''
  const shippedMarked = Boolean(meta?.shippedMarked)
  const isJiraAbandoned = Boolean(jira && isAbandonedIssueStatus(issueStatus))
  const isJiraDone = Boolean(jira && !isJiraAbandoned && isDoneIssueStatus(issueCategory, issueStatus))

  const checkedFeatureWts = featureWorktrees.filter((w) => w.gitState?.checked)
  const allGitChecked =
    featureWorktrees.length > 0 && checkedFeatureWts.length === featureWorktrees.length
  // Only branches merged into production main branch (master/main) qualify for safe cleanup
  const allWorktreesMerged =
    allGitChecked && checkedFeatureWts.every((w) => Boolean(w.gitState?.mergedToMainRef))
  const anyMergedToDevelopOnly = checkedFeatureWts.some(
    (w) => w.gitState?.mergedToDevelop && !w.gitState?.mergedToMainRef
  )
  const hasDirtyWorktree = featureWorktrees.some((w) => (w.gitState?.dirtyCount ?? 0) > 0)
  const hasUnpushedWorktree = featureWorktrees.some((w) => (w.gitState?.unpushedCount ?? 0) > 0)
  const hasUnmergedCommitsWt = checkedFeatureWts.some(
    (w) => !w.gitState?.mergedToMainRef && !w.gitState?.noOwnCommitsBaseRef
  )
  const allUnmergedAreInDevelop =
    allGitChecked &&
    hasUnmergedCommitsWt &&
    checkedFeatureWts.every((w) =>
      Boolean(
        w.gitState?.mergedToMainRef ||
          w.gitState?.noOwnCommitsBaseRef ||
          w.gitState?.mergedToDevelop
      )
    )

  const buildCleanupReason = (originLabel: string): string => {
    if (hasDirtyWorktree) {
      return t(locale, 'cleanup.reason.dirty', { origin: originLabel })
    }
    if (allWorktreesMerged && !hasUnpushedWorktree) {
      return t(locale, 'cleanup.reason.mergedClean', { origin: originLabel })
    }
    if (anyMergedToDevelopOnly) {
      return t(locale, 'cleanup.reason.developOnly', { origin: originLabel })
    }
    if (checkedFeatureWts.length > 0 && !allWorktreesMerged) {
      return t(locale, 'cleanup.reason.unmerged', { origin: originLabel })
    }
    return t(locale, 'cleanup.reason.remaining', {
      origin: originLabel,
      count: featureWorktrees.length
    })
  }

  const makeResult = (column: MissionColumnId, isZombie = false, zombieReason = '') => ({
    column,
    isZombie,
    zombieReason,
    jiraClosedWorkPending: isJiraDone && !shippedMarked && column !== 'cleanup',
    allWorktreesMerged,
    hasDirtyWorktree
  })

  // 1) Explicit "Mark Shipped" in Mission Board always routes remaining worktrees to cleanup
  if (featureWorktrees.length > 0 && shippedMarked) {
    return makeResult('cleanup', true, buildCleanupReason(t(locale, 'cleanup.origin.shipped')))
  }

  // 2) Explicit manual action in Mission Board (parked or manual drag/column switch)
  //    always overrides external Jira status so user drags never snap back.
  if (meta?.columnOverride) {
    if (meta.columnOverride === 'cleanup' && featureWorktrees.length > 0) {
      return makeResult('cleanup', true, buildCleanupReason(t(locale, 'cleanup.origin.manual')))
    }
    return makeResult(meta.columnOverride)
  }

  // 3) Abandoned / cancelled Jira with remaining feature worktrees -> cleanup radar
  if (featureWorktrees.length > 0 && isJiraAbandoned) {
    return makeResult(
      'cleanup',
      true,
      buildCleanupReason(t(locale, 'cleanup.origin.jira', { status: issueStatus }))
    )
  }

  // 4) Done/Released Jira (often closed early while one repo's work is still in progress):
  //    - If Git confirms all feature branches are merged to master/main and clean,
  //      OR if Git state was not inspected at all (fallback), send to cleanup radar.
  //    - If Git shows unmerged commits, dirty files, unpushed commits, or freshly created
  //      uncommitted branches, keep it in testing (if cleanly merged to develop) or doing,
  //      flagged with jiraClosedWorkPending = true.
  if (featureWorktrees.length > 0 && isJiraDone) {
    const workShippedByGit = allWorktreesMerged && !hasDirtyWorktree && !hasUnpushedWorktree
    const noGitEvidence = checkedFeatureWts.length === 0
    if (workShippedByGit || noGitEvidence) {
      return makeResult(
        'cleanup',
        true,
        buildCleanupReason(t(locale, 'cleanup.origin.jira', { status: issueStatus || 'Done' }))
      )
    }
    if (
      worktrees.some((w) => TESTING_WORKSPACE_STATUSES.has(w.workspaceStatus)) ||
      (allUnmergedAreInDevelop && !hasDirtyWorktree && !hasUnpushedWorktree)
    ) {
      return makeResult('testing')
    }
    return makeResult('doing')
  }

  // 5) Testing / Review / QA status (non-done Jira or workspace marked in-review/testing)
  if (
    (jira && !isJiraDone && !isJiraAbandoned && isTestingIssueStatus(issueStatus)) ||
    worktrees.some((w) => TESTING_WORKSPACE_STATUSES.has(w.workspaceStatus))
  ) {
    return makeResult('testing')
  }

  // 6) All feature worktrees explicitly marked completed in Orca
  if (
    featureWorktrees.length > 0 &&
    featureWorktrees.every((w) => DONE_WORKSPACE_STATUSES.has(w.workspaceStatus))
  ) {
    return makeResult('cleanup', true, buildCleanupReason(t(locale, 'cleanup.origin.completed')))
  }

  // 7) Live worktrees, active/waiting agents, or Jira indeterminate/in-progress -> doing
  const hasLiveActivity =
    featureWorktrees.length > 0 ||
    agents.some((a) => a.state === 'working' || a.state === 'waiting' || a.state === 'blocked') ||
    Boolean(jira && isInProgressIssueStatus(issueCategory, issueStatus))

  if (hasLiveActivity) {
    return makeResult('doing')
  }

  // 8) Jira categoryKey = new (todo) or active custom campaign without worktrees -> todo
  if (
    (jira && isTodoIssueStatus(issueCategory, issueStatus)) ||
    (meta?.isCustomCampaign && !shippedMarked)
  ) {
    return makeResult('todo')
  }

  return makeResult('doing')
}

export function buildResumePrompt(
  card: MissionCard,
  extraNote?: string,
  locale: UiLocale = 'en'
): string {
  const lines: string[] = [
    t(locale, 'prompt.resume.header', { key: card.key, title: card.title }),
    '',
    t(locale, 'prompt.resume.rulesTitle'),
    t(locale, 'prompt.resume.rule1'),
    t(locale, 'prompt.resume.rule2'),
    ''
  ]
  if (card.worktrees.length > 0) {
    lines.push(t(locale, 'prompt.resume.worktrees'))
    for (const wt of card.worktrees) {
      lines.push(`- ${wt.repoName} | branch: ${wt.branch} | path: ${wt.path}`)
    }
    lines.push('')
  }
  if (card.handoff) {
    lines.push(t(locale, 'prompt.resume.handoffTitle'))
    if (card.handoff.summary) {
      lines.push(t(locale, 'prompt.resume.summary', { value: card.handoff.summary }))
    }
    if (card.handoff.blockedBy) {
      lines.push(t(locale, 'prompt.resume.blockedBy', { value: card.handoff.blockedBy }))
    }
    if (card.handoff.mocked) {
      lines.push(t(locale, 'prompt.resume.mocked', { value: card.handoff.mocked }))
    }
    if (card.handoff.nextStep) {
      lines.push(t(locale, 'prompt.resume.nextStep', { value: card.handoff.nextStep }))
    }
    lines.push('')
  }
  if (card.notes) {
    lines.push(t(locale, 'prompt.resume.notesExcerpt'))
    lines.push(card.notes.slice(0, 500))
    lines.push('')
  }
  if (extraNote?.trim()) {
    lines.push(t(locale, 'prompt.resume.extraNote', { value: extraNote.trim() }))
  }
  return lines.join('\n').trim()
}

export function aggregateBoard(input: AggregatorInput): BoardSnapshot {
  const {
    worktrees,
    agents,
    runs,
    jiraIssues,
    localNotes,
    repos,
    metas,
    conventions,
    showMainWorktrees
  } = input
  const locale: UiLocale = input.locale ?? 'en'

  // Index manual worktree->mission assignments
  const worktreeToMetaKey = new Map<string, string>()
  for (const meta of Object.values(metas)) {
    for (const wtId of meta.extraWorktreeIds ?? []) {
      worktreeToMetaKey.set(wtId, meta.key)
    }
  }

  // Index Jira issues by uppercase key
  const jiraByKey = new Map<string, JiraIssueSummary>()
  for (const issue of jiraIssues) {
    jiraByKey.set(issue.key.toUpperCase(), issue)
  }

  // Index local Markdown notes by key (and uppercase alias for Jira/campaign lookup)
  const noteByKey = new Map<string, MissionNote>()
  for (const note of localNotes) {
    noteByKey.set(note.key, note)
    const upper = note.key.toUpperCase()
    if (!noteByKey.has(upper)) {
      noteByKey.set(upper, note)
    }
  }
  const getNoteForKey = (key: string): MissionNote | undefined =>
    noteByKey.get(key) ?? noteByKey.get(key.toUpperCase())

  // Index active/history agents by worktreeId
  const agentsByWorktree = new Map<string, MissionAgent[]>()
  for (const agent of agents) {
    const list = agentsByWorktree.get(agent.worktreeId) ?? []
    list.push(agent)
    agentsByWorktree.set(agent.worktreeId, list)
  }

  // Group relevant worktrees by mission key
  const groupedWorktrees = new Map<
    string,
    { source: 'jira' | 'campaign' | 'orphan'; worktrees: MissionWorktree[] }
  >()

  for (const wt of worktrees) {
    const wtAgents = agentsByWorktree.get(wt.id) ?? []
    const hasOpenAgent = wtAgents.some((a) => a.kind !== 'history')
    const hasPlainTerm = (wt.plainTerminals?.length ?? 0) > 0
    const isExplicitlyMapped = worktreeToMetaKey.has(wt.id)

    // Skip quiet main worktrees unless user opted in or it has an open agent/terminal/explicit link
    if (
      wt.isMainWorktree &&
      !showMainWorktrees &&
      !hasOpenAgent &&
      !hasPlainTerm &&
      !isExplicitlyMapped &&
      wt.jiraKeys.length === 0
    ) {
      continue
    }

    const { key, source } = deriveMissionKeyForWorktree(wt, worktreeToMetaKey)
    const existing = groupedWorktrees.get(key)
    if (existing) {
      existing.worktrees.push(wt)
    } else {
      groupedWorktrees.set(key, { source, worktrees: [wt] })
    }
  }

  // Collect all mission keys to render:
  // 1) Any key with at least 1 relevant worktree
  // 2) Any active (non-closed, non-abandoned) Jira issue
  // 3) Any active custom campaign / pinned / parked mission stored in metas
  const allKeys = new Set<string>()
  for (const k of groupedWorktrees.keys()) allKeys.add(k)
  for (const issue of jiraIssues) {
    if (!isClosedJiraIssue(issue)) {
      allKeys.add(issue.key.toUpperCase())
    }
  }
  for (const meta of Object.values(metas)) {
    if (
      (meta.isCustomCampaign && !meta.shippedMarked) ||
      meta.columnOverride ||
      (meta.handoff && !meta.shippedMarked)
    ) {
      allKeys.add(meta.key)
    }
  }

  // Index orchestration runs by key substring
  const runsByKey = new Map<string, MissionRun[]>()
  for (const run of runs) {
    const k = extractJiraKey(run.objective)
    if (k) {
      const arr = runsByKey.get(k) ?? []
      arr.push(run)
      runsByKey.set(k, arr)
    }
  }

  const missions: MissionCard[] = []

  for (const key of allKeys) {
    const group = groupedWorktrees.get(key)
    const wts = (group?.worktrees ?? []).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    const jira = jiraByKey.get(key.toUpperCase())
    const note = getNoteForKey(key)
    const meta = metas[key]

    // Skip shipped missions with zero remaining worktrees unless explicitly pinned to a column
    if (meta?.shippedMarked && wts.length === 0 && !meta.columnOverride) {
      continue
    }

    // Skip closed Jira issues with zero worktrees unless explicitly kept active on the board
    if (
      jira &&
      isClosedJiraIssue(jira) &&
      wts.length === 0 &&
      !meta?.columnOverride &&
      !meta?.isCustomCampaign &&
      !meta?.handoff
    ) {
      continue
    }

    const rawAgents: MissionAgent[] = []
    const seenAgentIds = new Set<string>()
    for (const wt of wts) {
      for (const a of agentsByWorktree.get(wt.id) ?? []) {
        if (!seenAgentIds.has(a.sessionId)) {
          seenAgentIds.add(a.sessionId)
          rawAgents.push(a)
        }
      }
    }
    rawAgents.sort((a, b) => b.updatedAt - a.updatedAt)

    // Deduplicate same conversation mirrored as both terminal + chat within 2 min
    const cardAgents: MissionAgent[] = []
    for (const a of rawAgents) {
      const dupIdx = cardAgents.findIndex(
        (prev) =>
          prev.worktreeId === a.worktreeId &&
          prev.agent === a.agent &&
          prev.title === a.title &&
          Math.abs(prev.updatedAt - a.updatedAt) < 120_000
      )
      if (dupIdx === -1) {
        cardAgents.push(a)
      } else {
        const prev = cardAgents[dupIdx]
        const prevScore =
          (prev.state === 'working' || prev.state === 'waiting' || prev.state === 'blocked'
            ? 2
            : 0) + (prev.lastMessage ? 1 : 0)
        const nextScore =
          (a.state === 'working' || a.state === 'waiting' || a.state === 'blocked' ? 2 : 0) +
          (a.lastMessage ? 1 : 0)
        if (nextScore > prevScore) {
          cardAgents[dupIdx] = {
            ...a,
            lastMessage: a.lastMessage || prev.lastMessage,
            terminalId: a.terminalId || prev.terminalId,
            terminalHandle: a.terminalHandle || prev.terminalHandle,
            updatedAt: Math.max(a.updatedAt, prev.updatedAt)
          }
        } else {
          cardAgents[dupIdx] = {
            ...prev,
            lastMessage: prev.lastMessage || a.lastMessage,
            terminalId: prev.terminalId || a.terminalId,
            terminalHandle: prev.terminalHandle || a.terminalHandle
          }
        }
      }
    }

    const {
      column,
      isZombie,
      zombieReason,
      jiraClosedWorkPending,
      allWorktreesMerged,
      hasDirtyWorktree
    } = resolveColumn({
      meta,
      jira,
      worktrees: wts,
      agents: cardAgents,
      locale
    })

    // Synthesize handoff from stored meta or worktree comment/HANDOFF.md
    let handoff: HandoffNote | null = meta?.handoff ?? null
    if (!handoff) {
      const commentedWt = wts.find((w) => w.comment.trim().length > 0 || w.handoffFileSnippet)
      if (commentedWt) {
        handoff = {
          summary: commentedWt.comment.trim() || commentedWt.handoffFileSnippet || '',
          blockedBy: '',
          mocked: '',
          nextStep: '',
          updatedAt: commentedWt.lastActivityAt
        }
      }
    }

    // Keep live/open sessions strictly at the top (newest first), followed by closed history (newest first)
    const isOpenSession = (a: MissionAgent) => a.kind !== 'history'
    cardAgents.sort((a, b) => {
      const openDiff = (isOpenSession(b) ? 1 : 0) - (isOpenSession(a) ? 1 : 0)
      if (openDiff !== 0) return openDiff
      const waitA = a.state === 'waiting' || a.state === 'blocked' ? 1 : 0
      const waitB = b.state === 'waiting' || b.state === 'blocked' ? 1 : 0
      if (waitA !== waitB) return waitB - waitA
      return b.updatedAt - a.updatedAt
    })

    const wtUnreadById = new Map<string, boolean>()
    for (const wt of wts) wtUnreadById.set(wt.id, Boolean(wt.isUnread))

    const mainSessions = cardAgents.filter((a) => a.isMainSession)
    const activeAgentCount = cardAgents.filter((a) => a.state === 'working').length
    const waitingAgentCount = cardAgents.filter(
      (a) => a.state === 'waiting' || a.state === 'blocked'
    ).length
    const openDoneAgents = cardAgents.filter((a) => a.kind !== 'history' && a.state === 'done')
    const openDoneAgentCount = openDoneAgents.length
    const unreadDoneAgentCount = openDoneAgents.filter((a) =>
      Boolean(wtUnreadById.get(a.worktreeId))
    ).length
    const openAgentCount = activeAgentCount + waitingAgentCount + openDoneAgentCount
    const mainSessionCount = mainSessions.length
    const latestMainSessionAt = mainSessions[0]?.updatedAt ?? 0

    const latestAgentMsg =
      mainSessions.find((a) => a.lastMessage.trim().length > 0)?.lastMessage ||
      cardAgents.find((a) => a.lastMessage.trim().length > 0)?.lastMessage
    const latestProgress =
      handoff?.blockedBy
        ? `${t(locale, 'worker.waitingPrefix', { reason: handoff.blockedBy })}${handoff.summary ? ` · ${handoff.summary}` : ''}`
        : handoff?.summary ||
          latestAgentMsg ||
          wts.find((w) => w.comment)?.comment ||
          (note?.notes ? note.notes.split('\n')[0] : '') ||
          ''

    const source: MissionCard['source'] = jira
      ? 'jira'
      : group?.source ?? (extractJiraKey(key) ? 'jira' : 'campaign')

    const title =
      meta?.title ||
      jira?.title ||
      wts.find((w) => w.displayName && w.displayName !== key)?.displayName ||
      key

    const updatedAt = Math.max(
      meta?.updatedAt ?? 0,
      jira?.updatedAt ?? 0,
      note?.updatedAt ?? 0,
      ...wts.map((w) => w.lastActivityAt),
      ...cardAgents.map((a) => a.updatedAt)
    )

    missions.push({
      key,
      title,
      source,
      column,
      priority: jira?.priority ?? '',
      jiraUrl: jira?.url ?? '',
      docUrl: note?.docUrl || jira?.extractedDocUrl || '',
      issueStatus: jira?.statusName ?? '',
      issueStatusCategory: jira?.statusCategoryKey ?? '',
      issueType: jira?.issueType ?? '',
      issueDescription: jira?.description ?? '',
      hasLocalNote: Boolean(note),
      ...(note?.filePath ? { noteFilePath: note.filePath } : {}),
      ...(note?.fileName ? { noteFileName: note.fileName } : {}),
      notes: note?.notes ?? '',
      promptBlocks: note?.promptBlocks ?? [],
      worktrees: wts,
      agents: cardAgents.slice(0, 30),
      runs: runsByKey.get(key) ?? [],
      handoff,
      isZombie,
      zombieReason,
      jiraClosedWorkPending,
      shippedMarked: Boolean(meta?.shippedMarked),
      allWorktreesMerged,
      hasDirtyWorktree,
      activeAgentCount,
      waitingAgentCount,
      unreadDoneAgentCount,
      openDoneAgentCount,
      openAgentCount,
      mainSessionCount,
      latestMainSessionAt,
      latestProgress: latestProgress.slice(0, 160),
      updatedAt
    })
  }

  // Composite sort within each column:
  // 1) Waiting / unread live session
  // 2) Live main session (sorted strictly by newest live main session timestamp, ignoring sub-workers)
  // 3) Live sub-worker only
  // 4) Has worktrees (sorted by max(latest main session, latest worktree activity))
  // 5) Backlog / todo missions (sorted by updatedAt)
  missions.sort((a, b) => {
    const openMainTs = (m: MissionCard) =>
      Math.max(
        0,
        ...m.agents
          .filter((x) => x.kind !== 'history' && x.isMainSession)
          .map((x) => x.updatedAt)
      )
    const openAnyTs = (m: MissionCard) =>
      Math.max(0, ...m.agents.filter((x) => x.kind !== 'history').map((x) => x.updatedAt))
    const workActivityTs = (m: MissionCard) =>
      Math.max(m.latestMainSessionAt, ...m.worktrees.map((w) => w.lastActivityAt), 0)

    const tier = (m: MissionCard) => {
      if (m.waitingAgentCount > 0) return 6
      if (m.unreadDoneAgentCount > 0) return 5
      if (openMainTs(m) > 0) return 4
      if (m.openAgentCount > 0) return 3
      if (m.worktrees.length > 0) return 2
      return 1
    }

    const tierDiff = tier(b) - tier(a)
    if (tierDiff !== 0) return tierDiff

    const t = tier(a)
    if (t >= 4) {
      const diff = openMainTs(b) - openMainTs(a)
      if (diff !== 0) return diff
    } else if (t === 3) {
      const diff = openAnyTs(b) - openAnyTs(a)
      if (diff !== 0) return diff
    } else if (t === 2) {
      const diff = workActivityTs(b) - workActivityTs(a)
      if (diff !== 0) return diff
    }
    return b.updatedAt - a.updatedAt
  })

  const stats: BoardStats = {
    totalMissions: missions.length,
    todo: missions.filter((m) => m.column === 'todo').length,
    doing: missions.filter((m) => m.column === 'doing').length,
    waiting: missions.filter((m) => m.column === 'waiting').length,
    testing: missions.filter((m) => m.column === 'testing').length,
    cleanup: missions.filter((m) => m.column === 'cleanup').length,
    activeAgents: missions.reduce((acc, m) => acc + m.activeAgentCount, 0),
    waitingAgents: missions.reduce((acc, m) => acc + m.waitingAgentCount, 0),
    openAgents: missions.reduce((acc, m) => acc + m.openAgentCount, 0),
    totalWorktrees: missions.reduce((acc, m) => acc + m.worktrees.length, 0)
  }

  const includedKeys = new Set(missions.map((m) => m.key))
  const closedRefs: ClosedIssueRef[] = []
  const closedKeySet = new Set<string>()

  for (const issue of jiraIssues) {
    const key = issue.key.toUpperCase()
    const meta = metas[key]
    if (includedKeys.has(key)) continue
    const closed = isClosedJiraIssue(issue)
    if (!closed && !meta?.shippedMarked) continue
    const note = getNoteForKey(key)
    closedKeySet.add(key)
    closedRefs.push({
      key,
      summary: issue.title,
      status: closed ? issue.statusName : t(locale, 'worker.shippedStatus'),
      statusCategoryKey: issue.statusCategoryKey,
      priority: issue.priority,
      jiraUrl: issue.url,
      docUrl: note?.docUrl || issue.extractedDocUrl || '',
      hasLocalNote: Boolean(note),
      ...(note?.filePath ? { noteFilePath: note.filePath } : {}),
      updatedAt: Math.max(issue.updatedAt, note?.updatedAt ?? 0, meta?.updatedAt ?? 0)
    })
  }

  for (const meta of Object.values(metas)) {
    if (!meta.shippedMarked || includedKeys.has(meta.key) || closedKeySet.has(meta.key)) continue
    const note = getNoteForKey(meta.key)
    closedKeySet.add(meta.key)
    closedRefs.push({
      key: meta.key,
      summary: meta.title || meta.key,
      status: t(locale, 'worker.shippedStatus'),
      statusCategoryKey: 'done',
      priority: '',
      jiraUrl: '',
      docUrl: note?.docUrl || '',
      hasLocalNote: Boolean(note),
      ...(note?.filePath ? { noteFilePath: note.filePath } : {}),
      updatedAt: Math.max(meta.shippedAt ?? meta.updatedAt, note?.updatedAt ?? 0)
    })
  }

  closedRefs.sort((a, b) => b.updatedAt - a.updatedAt)
  const closedIssues = closedRefs.slice(0, 150)

  const availableAgents = Array.from(
    new Set((input.availableAgents ?? []).map((a) => a.trim()).filter(Boolean))
  )
  const defaultAgent = input.defaultAgent?.trim() || availableAgents[0] || 'claude'

  return {
    generatedAt: Date.now(),
    locale,
    defaultAgent,
    availableAgents,
    missions,
    closedIssues,
    repos,
    conventions,
    stats,
    diagnostics: input.diagnostics
  }
}
