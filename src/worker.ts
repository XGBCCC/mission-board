import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { Disposable, JsonValue, OrcaWorkerApi } from 'orca/worker'
import {
  aggregateBoard,
  buildResumePrompt,
  DEFAULT_REPO_CONVENTIONS,
  isAbandonedIssueStatus,
  isMainAgentSession,
  isTestingIssueStatus
} from './aggregator.ts'
import {
  normalizeLanguageSetting,
  pickText,
  resolveLocale,
  t,
  type UiLocale
} from './i18n.ts'
import {
  buildCliEnv,
  clearJiraCache,
  DEFAULT_JIRA_JQL,
  extractJiraKey,
  fetchJiraSnapshot,
  fetchMissingJiraIssues,
  resolveOrcaExecutable,
  runOrcaJson
} from './jira.ts'
import {
  clearNotesCache,
  deleteMissionNote,
  ensureMissionNoteFile,
  resolveNotesDir,
  saveMissionNote,
  scanMissionNotes
} from './notes.ts'
import type {
  BoardSnapshot,
  MissionAgent,
  MissionCard,
  MissionColumnId,
  MissionMeta,
  MissionRun,
  MissionWorktree,
  PlainTerminalInfo,
  RepoConvention,
  RepoOption,
  WorktreeGitDetail,
  WorktreeGitState
} from './protocol'

export { buildCliEnv, resolveOrcaExecutable }

const execFileAsync = promisify(execFile)

const METAS_STORAGE_KEY = 'mission.metas.v1'
const CONVENTIONS_STORAGE_KEY = 'mission.conventions.v1'
const BOARD_FILE_NAME = 'Mission Board.mission-board'
const GIT_CACHE_TTL_MS = 30_000
const INSTALLED_AGENTS_CACHE_TTL_MS = 300_000
const SYSTEM_LOCALE_CACHE_TTL_MS = 300_000
const SYSTEM_LOCALE_TIMEOUT_MS = 1_500
const GIT_INSPECT_CONCURRENCY = 6
const FALLBACK_DEFAULT_AGENT = 'claude'
const LOCALE_TAG_RE = /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{1,8})*(?:@[a-zA-Z0-9=_.-]+)?$/

interface CachedWorktreeExtra {
  fetchedAt: number
  snippet: string | undefined
  gitState: WorktreeGitState
}

interface CachedInstalledAgents {
  fetchedAt: number
  availableAgents: string[]
  detectedDefault: string
}

interface CachedSystemLocale {
  fetchedAt: number
  value: string | undefined
}

export interface DetectSystemLocaleDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  readMacDefault?: (key: 'AppleLanguages' | 'AppleLocale') => Promise<string | null>
  bypassCache?: boolean
}

const worktreeExtraCache = new Map<string, CachedWorktreeExtra>()
let installedAgentsCache: CachedInstalledAgents | null = null
let systemLocaleCache: CachedSystemLocale | null = null
let systemLocaleInFlight: Promise<string | undefined> | null = null

export function clearInstalledAgentsCache(): void {
  installedAgentsCache = null
}

export function clearSystemLocaleCache(): void {
  systemLocaleCache = null
  systemLocaleInFlight = null
}

function normalizePosixLocale(raw?: string | null): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  const base = trimmed.split(/[.@]/)[0]?.trim()
  if (!base) return undefined
  const lower = base.toLowerCase()
  if (lower === 'c' || lower === 'posix') return undefined
  const normalized = base.replace(/_/g, '-')
  return LOCALE_TAG_RE.test(normalized) ? normalized : undefined
}

export function parseAppleLanguages(output: string): string | null {
  if (typeof output !== 'string') return null
  const match = output.match(/^\s*\(([\s\S]*)\)\s*$/)
  if (!match) return null
  for (const rawItem of match[1].split(',')) {
    let token = rawItem.trim()
    if (!token) continue
    if (
      (token.startsWith('"') && token.endsWith('"') && token.length >= 2) ||
      (token.startsWith("'") && token.endsWith("'") && token.length >= 2)
    ) {
      token = token.slice(1, -1).trim()
    }
    if (!token) continue
    if (LOCALE_TAG_RE.test(token)) {
      return token
    }
  }
  return null
}

async function readMacGlobalDefault(key: 'AppleLanguages' | 'AppleLocale'): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('defaults', ['read', '-g', key], {
      timeout: SYSTEM_LOCALE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      env: buildCliEnv()
    })
    return stdout
  } catch {
    return null
  }
}

export async function detectSystemLocale(
  deps?: DetectSystemLocaleDeps
): Promise<string | undefined> {
  const useCache =
    !deps?.bypassCache && !deps?.platform && !deps?.env && !deps?.readMacDefault
  if (
    useCache &&
    systemLocaleCache &&
    Date.now() - systemLocaleCache.fetchedAt < SYSTEM_LOCALE_CACHE_TTL_MS
  ) {
    return systemLocaleCache.value
  }

  const run = async (): Promise<string | undefined> => {
    const platform = deps?.platform ?? process.platform
    if (platform === 'darwin') {
      const reader = deps?.readMacDefault ?? readMacGlobalDefault
      const langsOut = await reader('AppleLanguages')
      const firstLang = langsOut ? parseAppleLanguages(langsOut) : null
      if (firstLang) return firstLang
      const localeOut = await reader('AppleLocale')
      return normalizePosixLocale(localeOut)
    }
    if (platform === 'linux') {
      const env = deps?.env ?? process.env
      const raw = env.LC_ALL?.trim() || env.LC_MESSAGES?.trim() || env.LANG?.trim()
      return normalizePosixLocale(raw)
    }
    // win32 / other: Node/V8 Intl.DateTimeFormat natively reads user locale
    return undefined
  }

  if (!useCache) {
    return run()
  }

  if (!systemLocaleInFlight) {
    systemLocaleInFlight = run()
      .then((value) => {
        systemLocaleCache = { fetchedAt: Date.now(), value }
        return value
      })
      .finally(() => {
        systemLocaleInFlight = null
      })
  }
  return systemLocaleInFlight
}

export async function resolveEffectiveLocale(
  languageSetting?: unknown,
  deps?: DetectSystemLocaleDeps
): Promise<UiLocale> {
  const normalized = normalizeLanguageSetting(languageSetting)
  if (normalized === 'en') return 'en'
  if (normalized === 'zh') return 'zh'
  const systemLocale = await detectSystemLocale(deps)
  return resolveLocale('auto', systemLocale)
}

async function detectInstalledAgents(
  force = false,
  onError?: (msg: string) => void
): Promise<{ availableAgents: string[]; detectedDefault: string }> {
  if (
    !force &&
    installedAgentsCache &&
    Date.now() - installedAgentsCache.fetchedAt < INSTALLED_AGENTS_CACHE_TTL_MS
  ) {
    return {
      availableAgents: installedAgentsCache.availableAgents,
      detectedDefault: installedAgentsCache.detectedDefault
    }
  }

  const res = await runOrcaJson<{
    agents?: Array<{ id?: string; name?: string; default?: boolean }>
  }>(['agent', 'installed'], 8_000, onError)

  if (!res || !Array.isArray(res.agents)) {
    return {
      availableAgents: installedAgentsCache?.availableAgents ?? [],
      detectedDefault: installedAgentsCache?.detectedDefault ?? ''
    }
  }

  const seen = new Set<string>()
  const availableAgents: string[] = []
  let detectedDefault = ''

  for (const item of res.agents) {
    const id = typeof item?.id === 'string' ? item.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    availableAgents.push(id)
    if (item.default && !detectedDefault) {
      detectedDefault = id
    }
  }

  if (!detectedDefault && availableAgents.length > 0) {
    detectedDefault = availableAgents[0]
  }

  installedAgentsCache = {
    fetchedAt: Date.now(),
    availableAgents,
    detectedDefault
  }

  return { availableAgents, detectedDefault }
}

async function resolveEffectiveDefaultAgent(
  orca: OrcaWorkerApi,
  configuredOverride?: string
): Promise<string> {
  const explicit = configuredOverride?.trim()
  if (explicit) return explicit
  const settings = await orca.settings.get()
  const configured =
    typeof settings.defaultAgent === 'string' ? settings.defaultAgent.trim() : ''
  if (configured) return configured
  const installed = await detectInstalledAgents(false)
  return installed.detectedDefault || FALLBACK_DEFAULT_AGENT
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const runnerCount = Math.min(Math.max(1, limit), items.length)
  await Promise.all(
    Array.from({ length: runnerCount }, async () => {
      while (true) {
        const current = nextIndex++
        if (current >= items.length) return
        results[current] = await worker(items[current], current)
      }
    })
  )
  return results
}

function stripUndefined<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefined(v)
    }
  }
  return out as T
}

const KNOWN_REFS = [
  'refs/remotes/origin/master',
  'refs/remotes/origin/main',
  'refs/heads/master',
  'refs/heads/main',
  'refs/remotes/origin/develop',
  'refs/heads/develop'
]

async function resolveCommonRefs(
  wtPath: string,
  timeoutMs = 4000
): Promise<{ mainRef: string | null; mainClean: string; devRef: string | null }> {
  const out = await runGit(
    wtPath,
    ['for-each-ref', '--format=%(refname:short)', ...KNOWN_REFS],
    timeoutMs
  )
  const existing = new Set(
    (out || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
  )
  const mainRef =
    ['origin/main', 'origin/master', 'main', 'master'].find((r) => existing.has(r)) ?? null
  const devRef = ['origin/develop', 'develop'].find((r) => existing.has(r)) ?? null
  return {
    mainRef,
    mainClean: mainRef ? mainRef.replace(/^origin\//, '') : '',
    devRef
  }
}

async function runGit(cwd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: buildCliEnv()
    })
    return stdout
  } catch {
    return null
  }
}

async function openFileWithSystem(filePath: string): Promise<{ ok: boolean; message?: string }> {
  try {
    if (process.platform === 'darwin') {
      await execFileAsync('open', [filePath], { timeout: 8_000 })
    } else if (process.platform === 'win32') {
      await execFileAsync('cmd', ['/c', 'start', '', filePath], { timeout: 8_000 })
    } else {
      await execFileAsync('xdg-open', [filePath], { timeout: 8_000 })
    }
    return { ok: true }
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

async function isCommitOnFirstParentChain(
  wtPath: string,
  ref: string,
  headSha: string,
  timeoutMs = 4000
): Promise<boolean> {
  if (!headSha) return false
  const out = await runGit(wtPath, ['rev-list', '--first-parent', '-n', '400', ref], timeoutMs)
  if (!out) return false
  return out.split('\n').some((line) => line.trim() === headSha)
}

export async function inspectWorktreeGitState(
  wtPath: string,
  timeoutMs = 4000
): Promise<WorktreeGitState> {
  if (!wtPath) {
    return {
      dirtyCount: 0,
      unpushedCount: 0,
      mergedToMainRef: null,
      mergedToDevelop: false,
      noOwnCommitsBaseRef: null,
      behindMainCount: 0,
      hasUpstream: false,
      checked: false
    }
  }

  // Batch independent read-only git queries in parallel
  const [statusOut, upstreamOut, headOut, refs] = await Promise.all([
    runGit(wtPath, ['status', '--porcelain'], timeoutMs),
    runGit(wtPath, ['rev-list', '--count', '@{u}..HEAD'], timeoutMs),
    runGit(wtPath, ['rev-parse', 'HEAD'], timeoutMs),
    resolveCommonRefs(wtPath, timeoutMs)
  ])

  if (statusOut === null) {
    return {
      dirtyCount: 0,
      unpushedCount: 0,
      mergedToMainRef: null,
      mergedToDevelop: false,
      noOwnCommitsBaseRef: null,
      behindMainCount: 0,
      hasUpstream: false,
      checked: false
    }
  }
  const dirtyCount = statusOut
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean).length

  const hasUpstream = upstreamOut !== null
  const unpushedCount = hasUpstream ? Number.parseInt(upstreamOut.trim(), 10) || 0 : 0
  const headSha = headOut?.trim() || ''

  const { mainRef: resolvedMainRef, mainClean: resolvedMainClean, devRef: resolvedDevRef } = refs

  let mergedToMainRef: string | null = null
  let mergedToDevelop = false
  let noOwnCommitsBaseRef: string | null = null
  let behindMainCount = 0

  if (resolvedMainRef && headSha) {
    const onMainFirstParent = await isCommitOnFirstParentChain(
      wtPath,
      resolvedMainRef,
      headSha,
      timeoutMs
    )
    if (onMainFirstParent) {
      noOwnCommitsBaseRef = resolvedMainClean
      const behindOut = await runGit(
        wtPath,
        ['rev-list', '--count', `HEAD..${resolvedMainRef}`],
        timeoutMs
      )
      behindMainCount = Number.parseInt((behindOut || '0').trim(), 10) || 0
    } else {
      const ancestor = await runGit(
        wtPath,
        ['merge-base', '--is-ancestor', 'HEAD', resolvedMainRef],
        timeoutMs
      )
      if (ancestor !== null) {
        mergedToMainRef = resolvedMainClean
      }
    }
  }

  if (!noOwnCommitsBaseRef && resolvedDevRef && headSha) {
    const onDevFirstParent = await isCommitOnFirstParentChain(
      wtPath,
      resolvedDevRef,
      headSha,
      timeoutMs
    )
    if (onDevFirstParent) {
      noOwnCommitsBaseRef = 'develop'
    } else {
      const ancestor = await runGit(
        wtPath,
        ['merge-base', '--is-ancestor', 'HEAD', resolvedDevRef],
        timeoutMs
      )
      if (ancestor !== null) {
        mergedToDevelop = true
      }
    }
  }

  return {
    dirtyCount,
    unpushedCount,
    mergedToMainRef,
    mergedToDevelop,
    noOwnCommitsBaseRef,
    behindMainCount,
    hasUpstream,
    checked: true
  }
}

export function evaluateWorktreeCleanupGuard(
  wt: Pick<MissionWorktree, 'isMainWorktree' | 'path'> | null | undefined,
  freshGit: WorktreeGitState | null,
  locale: UiLocale = 'en'
): { allowed: true } | { allowed: false; reason: string; message: string } {
  // Strictly fail-closed: any missing metadata or failed git check blocks deletion
  if (!wt || !wt.path) {
    return {
      allowed: false,
      reason: 'not_found',
      message: t(locale, 'guard.notFound')
    }
  }
  if (wt.isMainWorktree) {
    return {
      allowed: false,
      reason: 'main_worktree',
      message: t(locale, 'guard.mainWorktree')
    }
  }
  if (!freshGit || !freshGit.checked) {
    return {
      allowed: false,
      reason: 'git_check_failed',
      message: t(locale, 'guard.gitCheckFailed')
    }
  }
  if (freshGit.dirtyCount > 0) {
    return {
      allowed: false,
      reason: 'dirty',
      message: t(locale, 'guard.dirty', { count: freshGit.dirtyCount })
    }
  }
  if (freshGit.unpushedCount > 0) {
    return {
      allowed: false,
      reason: 'unpushed',
      message: t(locale, 'guard.unpushed', { count: freshGit.unpushedCount })
    }
  }
  if (!freshGit.mergedToMainRef) {
    const isUntouchedEmpty =
      Boolean(freshGit.noOwnCommitsBaseRef) &&
      freshGit.dirtyCount === 0 &&
      freshGit.unpushedCount === 0
    if (!isUntouchedEmpty) {
      return {
        allowed: false,
        reason: freshGit.mergedToDevelop ? 'develop_only' : 'unmerged',
        message: freshGit.mergedToDevelop
          ? t(locale, 'guard.developOnly')
          : t(locale, 'guard.unmerged')
      }
    }
  }
  return { allowed: true }
}

async function inspectWorktreeGitDetail(wt: MissionWorktree): Promise<WorktreeGitDetail> {
  const empty: WorktreeGitDetail = {
    worktreeId: wt.id,
    repoName: wt.repoName,
    branch: wt.branch,
    mainRef: 'main',
    unmergedCommits: [],
    unpushedCommits: [],
    dirtyFiles: [],
    developMergeLine: '',
    mainMergeLine: ''
  }
  if (!wt.path) return empty

  const { mainRef: resolvedMainRef, mainClean: resolvedMainClean, devRef: resolvedDevRef } =
    await resolveCommonRefs(wt.path)
  const mainClean = resolvedMainClean || 'main'

  const [statusOut, unmergedOut, unpushedOut, devMergeOut, mainMergeOut] = await Promise.all([
    runGit(wt.path, ['status', '--porcelain', '-uall'], 8000),
    resolvedMainRef
      ? runGit(wt.path, [
          'log',
          `${resolvedMainRef}..HEAD`,
          '--pretty=format:%h\t%ad\t%s',
          '--date=format:%m-%d %H:%M',
          '-n',
          '15'
        ])
      : Promise.resolve(null),
    runGit(wt.path, ['log', '@{u}..HEAD', '--pretty=format:%h\t%s', '-n', '10']),
    wt.branch && resolvedDevRef
      ? runGit(wt.path, [
          'log',
          resolvedDevRef,
          '--merges',
          `--grep=${wt.branch}`,
          '--pretty=format:%h %ad %s',
          '--date=format:%m-%d %H:%M',
          '-n',
          '1'
        ])
      : Promise.resolve(null),
    wt.branch && resolvedMainRef
      ? runGit(wt.path, [
          'log',
          resolvedMainRef,
          '--merges',
          `--grep=${wt.branch}`,
          '--pretty=format:%h %ad %s',
          '--date=format:%m-%d %H:%M',
          '-n',
          '1'
        ])
      : Promise.resolve(null)
  ])

  const dirtyFiles = (statusOut || '')
    .split('\n')
    .filter((l) => l.length >= 4)
    .map((l) => ({
      status: l.slice(0, 2).trim() || 'M',
      path: l.slice(3).trim()
    }))

  const unmergedCommits = (unmergedOut || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha = '', date = '', ...rest] = line.split('\t')
      return { sha, date, subject: rest.join('\t') }
    })

  const unpushedCommits = (unpushedOut || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha = '', ...rest] = line.split('\t')
      return { sha, subject: rest.join('\t') }
    })

  return {
    worktreeId: wt.id,
    repoName: wt.repoName,
    branch: wt.branch,
    mainRef: mainClean,
    unmergedCommits,
    unpushedCommits,
    dirtyFiles,
    developMergeLine: (devMergeOut || '').trim(),
    mainMergeLine: (mainMergeOut || '').trim()
  }
}

async function readHandoffSnippet(wtPath: string): Promise<string | undefined> {
  try {
    const content = await fs.readFile(path.join(wtPath, 'HANDOFF.md'), 'utf8')
    const compact = content
      .split('\n')
      .map((l: string) => l.trim())
      .filter((l: string) => l && !l.startsWith('#'))
      .slice(0, 3)
      .join(' | ')
    return compact ? compact.slice(0, 200) : undefined
  } catch {
    return undefined
  }
}

async function loadMetas(orca: OrcaWorkerApi): Promise<Record<string, MissionMeta>> {
  const raw = await orca.storage.get(METAS_STORAGE_KEY)
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as unknown as Record<string, MissionMeta>
  }
  return {}
}

async function saveMetas(
  orca: OrcaWorkerApi,
  metas: Record<string, MissionMeta>
): Promise<void> {
  await orca.storage.set(METAS_STORAGE_KEY, stripUndefined(metas) as unknown as JsonValue)
}

async function loadConventions(orca: OrcaWorkerApi): Promise<RepoConvention[]> {
  const raw = await orca.storage.get(CONVENTIONS_STORAGE_KEY)
  if (Array.isArray(raw)) {
    return raw as unknown as RepoConvention[]
  }
  return DEFAULT_REPO_CONVENTIONS
}

function mapColumnToWorkspaceStatus(column: MissionColumnId): string {
  switch (column) {
    case 'todo':
      return 'todo'
    case 'doing':
      return 'in-progress'
    case 'waiting':
      return 'waiting-backend'
    case 'testing':
      return 'in-review'
    case 'cleanup':
      return 'completed'
  }
}

async function collectSnapshot(
  orca: OrcaWorkerApi,
  options?: { useGitCache?: boolean; forceJira?: boolean }
): Promise<BoardSnapshot> {
  const useGitCache = Boolean(options?.useGitCache)
  const forceJira = Boolean(options?.forceJira)
  const warnings: string[] = []
  const settings = await orca.settings.get()
  const locale = await resolveEffectiveLocale(settings.language)

  const jiraEnabled = settings.jiraEnabled !== false
  const jiraJql =
    typeof settings.jiraJql === 'string' && settings.jiraJql.trim()
      ? settings.jiraJql.trim()
      : DEFAULT_JIRA_JQL
  const notesDir = resolveNotesDir(typeof settings.notesDir === 'string' ? settings.notesDir : '')
  const configuredDefaultAgent =
    typeof settings.defaultAgent === 'string' ? settings.defaultAgent.trim() : ''
  const showMainWorktrees = Boolean(settings.showMainWorktrees)

  const now = Date.now()
  const inspectPathExtra = async (
    wtPath: string
  ): Promise<{ snippet: string | undefined; gitState: WorktreeGitState }> => {
    if (useGitCache) {
      const cached = worktreeExtraCache.get(wtPath)
      if (cached && now - cached.fetchedAt < GIT_CACHE_TTL_MS) {
        return { snippet: cached.snippet, gitState: cached.gitState }
      }
    }
    const [snippet, gitState] = await Promise.all([
      readHandoffSnippet(wtPath),
      inspectWorktreeGitState(wtPath)
    ])
    if (gitState.checked) {
      worktreeExtraCache.set(wtPath, { fetchedAt: Date.now(), snippet, gitState })
    }
    return { snippet, gitState }
  }

  const logCliErr = (m: string) => orca.log(`[cli] ${m}`)
  const [
    metas,
    conventions,
    hostWorkspacesRes,
    hostProjectsRes,
    hostSessionsRes,
    cliWorktreesRes,
    cliAgentsRes,
    cliTerminalsRes,
    cliRunsRes,
    installedAgentsRes,
    jiraRes,
    notesRes
  ] = await Promise.all([
    loadMetas(orca),
    loadConventions(orca),
    orca.host.call('workspace.list', { includeStatus: true }).catch(() => null),
    orca.host.call('project.list', {}).catch(() => null),
    orca.host.call('agent.listSessions', { limit: 60 }).catch(() => null),
    runOrcaJson<{ worktrees: any[] }>(['worktree', 'list', '--limit', '200'], 10_000, logCliErr),
    runOrcaJson<{ agents: any[] }>(['agent', 'list'], 10_000, logCliErr),
    runOrcaJson<{ terminals: any[] }>(['terminal', 'list', '--limit', '200'], 10_000, logCliErr),
    runOrcaJson<{ runs: MissionRun[] }>(
      ['orchestration', 'run-list', '--limit', '30'],
      10_000,
      logCliErr
    ),
    detectInstalledAgents(forceJira, logCliErr),
    fetchJiraSnapshot({
      enabled: jiraEnabled,
      jql: jiraJql,
      force: forceJira,
      locale,
      onError: logCliErr
    }),
    scanMissionNotes(notesDir, locale)
  ])

  const defaultAgent =
    configuredDefaultAgent || installedAgentsRes.detectedDefault || FALLBACK_DEFAULT_AGENT
  const availableAgents =
    configuredDefaultAgent &&
    installedAgentsRes.availableAgents.length > 0 &&
    !installedAgentsRes.availableAgents.includes(configuredDefaultAgent)
      ? [configuredDefaultAgent, ...installedAgentsRes.availableAgents]
      : installedAgentsRes.availableAgents

  // Map host workspace path -> host workspaceListId & unread/status
  const hostWorkspaces = hostWorkspacesRes?.workspaces ?? []
  const hasFolderWorkspace = hostWorkspaces.some((ws) => isLocalFolderWorkspace(ws))
  const hostWsByPath = new Map<string, { id: string; status?: string; unread?: boolean }>()
  for (const ws of hostWorkspaces) {
    hostWsByPath.set(ws.path, {
      id: ws.id,
      status: ws.status?.state,
      unread: Boolean(ws.status?.unread)
    })
  }

  // Map paneKey (`tabId:leafId`) -> terminal handle & ptyId for exact pane focus,
  // and collect live non-agent plain/dev shell terminals per worktree.
  const termByPaneKey = new Map<string, { handle: string; ptyId?: string }>()
  const plainTermsByWt = new Map<string, PlainTerminalInfo[]>()
  for (const t of cliTerminalsRes?.terminals ?? []) {
    if (t.tabId && t.leafId && t.handle) {
      termByPaneKey.set(`${t.tabId}:${t.leafId}`, { handle: t.handle, ptyId: t.ptyId })
    }
    if (!t.agentIdentity && t.handle && t.worktreeId && t.verdict !== 'exited') {
      const list = plainTermsByWt.get(t.worktreeId) ?? []
      list.push({
        handle: String(t.handle),
        ...(t.ptyId ? { terminalId: String(t.ptyId) } : {}),
        title: String(t.title || 'Shell'),
        worktreeId: String(t.worktreeId),
        repoName: path.basename(String(t.worktreePath || '')) || '',
        lastOutputAt: Number(t.lastOutputAt) || 0
      })
      plainTermsByWt.set(t.worktreeId, list)
    }
  }

  if (jiraRes.warning) {
    warnings.push(jiraRes.warning)
  }
  if (notesRes.warning) {
    warnings.push(notesRes.warning)
  }

  const orcaCliAvailable = Boolean(cliWorktreesRes)
  const worktrees: MissionWorktree[] = []

  const convByRepo = new Map<string, RepoConvention>()
  for (const c of conventions) convByRepo.set(c.repoName, c)

  if (cliWorktreesRes?.worktrees) {
    const rawList = cliWorktreesRes.worktrees
    const activePaths = new Set<string>()
    const extraChecks = await mapWithConcurrency(
      rawList,
      GIT_INSPECT_CONCURRENCY,
      async (w) => {
        if (w.git?.isMainWorktree || !w.path) return { snippet: undefined, gitState: undefined }
        activePaths.add(w.path)
        return inspectPathExtra(w.path)
      }
    )
    for (const cachedPath of worktreeExtraCache.keys()) {
      if (!activePaths.has(cachedPath)) worktreeExtraCache.delete(cachedPath)
    }
    for (let i = 0; i < rawList.length; i += 1) {
      const w = rawList[i]
      const branch = String(w.git?.branch || w.branch || '').replace(/^refs\/heads\//, '')
      const rawProjectId = String(w.projectId || '')
      const repoName = rawProjectId.includes('/')
        ? rawProjectId.split('/').filter(Boolean).pop() || path.basename(w.path || '')
        : path.basename(w.path || '') || w.displayName || rawProjectId
      const jiraKeys = new Set<string>()
      if (w.linkedWorkItem?.jiraIdentifier) {
        jiraKeys.add(String(w.linkedWorkItem.jiraIdentifier).toUpperCase())
      }
      for (const item of w.linkedItems ?? []) {
        if (item?.jiraIdentifier) jiraKeys.add(String(item.jiraIdentifier).toUpperCase())
        else if (item?.identifier && extractJiraKey(String(item.identifier))) {
          jiraKeys.add(String(item.identifier).toUpperCase())
        }
      }
      const hostMatch = hostWsByPath.get(w.path)
      worktrees.push({
        id: w.id,
        workspaceListId: hostMatch?.id ?? w.id,
        repoId: w.repoId || w.projectId || '',
        repoName,
        path: w.path || '',
        branch,
        displayName: w.displayName || branch || repoName,
        isMainWorktree: Boolean(w.git?.isMainWorktree ?? w.isMainWorktree),
        workspaceStatus: w.workspaceStatus || 'in-progress',
        comment: w.comment || '',
        parentWorktreeId: w.parentWorktreeId ?? null,
        childWorktreeIds: Array.isArray(w.childWorktreeIds) ? w.childWorktreeIds : [],
        jiraKeys: Array.from(jiraKeys),
        lastActivityAt: Number(w.lastActivityAt) || 0,
        isUnread: Boolean(w.isUnread || hostMatch?.unread),
        handoffFileSnippet: extraChecks[i].snippet,
        agentState: hostMatch?.status,
        gitState: extraChecks[i].gitState,
        ...(plainTermsByWt.get(w.id)?.length ? { plainTerminals: plainTermsByWt.get(w.id) } : {})
      })
    }
  } else if (hostWorkspacesRes?.workspaces) {
    warnings.push(t(locale, 'worker.cliFallbackWarning'))
    for (const ws of hostWorkspacesRes.workspaces) {
      if (ws.kind !== 'worktree') continue
      const branch = (ws.branch || '').replace(/^refs\/heads\//, '')
      worktrees.push({
        id: ws.id,
        workspaceListId: ws.id,
        repoId: ws.projectId || '',
        repoName: ws.project || path.basename(ws.path),
        path: ws.path,
        branch,
        displayName: ws.name || branch,
        isMainWorktree: branch === 'main' || branch === 'master' || branch === 'develop',
        workspaceStatus: 'in-progress',
        comment: '',
        parentWorktreeId: null,
        childWorktreeIds: [],
        jiraKeys: [],
        lastActivityAt: ws.status?.lastActivityAt ?? 0,
        agentState: ws.status?.state
      })
    }
  }

  // On-demand fetch for Jira keys attached to active worktrees not covered by the JQL search result
  let jiraIssues = jiraRes.issues
  if (jiraEnabled && jiraRes.connected) {
    const worktreeJiraKeys = new Set<string>()
    for (const wt of worktrees) {
      if (wt.isMainWorktree && !showMainWorktrees && wt.jiraKeys.length === 0) continue
      for (const k of wt.jiraKeys) worktreeJiraKeys.add(k)
      const fromBranch = extractJiraKey(wt.branch)
      if (fromBranch) worktreeJiraKeys.add(fromBranch)
      const fromName = extractJiraKey(wt.displayName)
      if (fromName) worktreeJiraKeys.add(fromName)
    }
    const extraIssues = await fetchMissingJiraIssues(Array.from(worktreeJiraKeys), jiraIssues, {
      force: forceJira,
      onError: logCliErr
    })
    if (extraIssues.length > 0) {
      jiraIssues = [...jiraIssues, ...extraIssues]
    }
  }

  // Build worktree lookup by id & workspaceListId for joining sessions
  const wtByAnyId = new Map<string, MissionWorktree>()
  for (const wt of worktrees) {
    wtByAnyId.set(wt.id, wt)
    if (wt.workspaceListId) wtByAnyId.set(wt.workspaceListId, wt)
  }

  const agents: MissionAgent[] = []
  const seenSessions = new Set<string>()
  const seenAgentPaneKeys = new Set<string>()

  for (const a of cliAgentsRes?.agents ?? []) {
    const wt = wtByAnyId.get(a.worktreeId)
    const id = String(a.orcaSessionId || a.paneKey || `${a.worktreeId}:${a.title}`)
    seenSessions.add(id)
    if (a.paneKey) seenAgentPaneKeys.add(String(a.paneKey))
    const title = a.title || t(locale, 'worker.sessionTitleFallback', { agent: a.agent })
    const termMatch = a.paneKey ? termByPaneKey.get(String(a.paneKey)) : undefined
    agents.push({
      sessionId: id,
      kind: a.kind === 'chat' ? 'chat' : 'terminal',
      agent: a.agent || 'agent',
      state:
        a.state === 'working' || a.state === 'blocked' || a.state === 'waiting'
          ? a.state
          : 'done',
      worktreeId: wt?.id ?? a.worktreeId ?? '',
      repoName: wt?.repoName ?? a.repo ?? '',
      title,
      lastMessage: typeof a.lastAssistantMessage === 'string' ? a.lastAssistantMessage : '',
      updatedAt: Number(a.updatedAt) || 0,
      isMainSession: isMainAgentSession(title),
      ...(termMatch?.ptyId ? { terminalId: termMatch.ptyId } : {}),
      ...(termMatch?.handle ? { terminalHandle: termMatch.handle } : {})
    })
  }

  // Fallback for live agent terminals that have not yet reported their first turn to `orca agent list`
  for (const term of cliTerminalsRes?.terminals ?? []) {
    if (!term.agentIdentity || term.verdict === 'exited' || !term.worktreeId) continue
    const paneKey = term.tabId && term.leafId ? `${term.tabId}:${term.leafId}` : ''
    if (paneKey && seenAgentPaneKeys.has(paneKey)) continue
    const wt = wtByAnyId.get(term.worktreeId)
    const id = `term:${String(term.handle || term.ptyId || paneKey || term.worktreeId)}`
    if (seenSessions.has(id)) continue
    seenSessions.add(id)
    if (paneKey) seenAgentPaneKeys.add(paneKey)
    const agentKind = String(term.agentIdentity)
    const rawTitle = typeof term.title === 'string' ? term.title.trim() : ''
    const title =
      rawTitle &&
      rawTitle.toLowerCase() !== agentKind.toLowerCase() &&
      rawTitle.toLowerCase() !== 'agy'
        ? rawTitle
        : t(locale, 'worker.terminalSessionFallback', { agent: agentKind })
    const preview =
      typeof term.preview === 'string'
        ? term.preview
            .split('\n')
            .map((l: string) => l.trim())
            .filter(Boolean)
            .slice(-2)
            .join(' · ')
            .slice(0, 180)
        : ''
    const state: MissionAgent['state'] =
      wt?.agentState === 'working'
        ? 'working'
        : wt?.agentState === 'permission'
          ? 'waiting'
          : 'done'
    agents.push({
      sessionId: id,
      kind: 'terminal',
      agent: agentKind,
      state,
      worktreeId: wt?.id ?? String(term.worktreeId),
      repoName: wt?.repoName ?? (path.basename(String(term.worktreePath || '')) || ''),
      title,
      lastMessage: preview,
      updatedAt: Number(term.lastOutputAt) || now,
      isMainSession: isMainAgentSession(title),
      ...(term.ptyId ? { terminalId: String(term.ptyId) } : {}),
      ...(term.handle ? { terminalHandle: String(term.handle) } : {})
    })
  }

  // Per-worktree history lookup prevents high-volume workspaces from starving other missions
  const featureWtsForHistory = worktrees
    .filter((w) => !w.isMainWorktree && w.workspaceListId)
    .slice()
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, 30)

  const perWtSessions = await mapWithConcurrency(featureWtsForHistory, 6, async (wt) => {
    const res = await orca.host
      .call('agent.listSessions', { workspaceId: wt.workspaceListId!, limit: 15 })
      .catch(() => null)
    return { wt, sessions: res?.sessions ?? [] }
  })

  const appendHistorySession = (
    s: NonNullable<typeof hostSessionsRes>['sessions'][number],
    fallbackWt?: MissionWorktree
  ): void => {
    if (!s.sessionId || seenSessions.has(s.sessionId)) return
    const wt = (s.workspaceId ? wtByAnyId.get(s.workspaceId) : undefined) ?? fallbackWt
    if (!wt) return
    seenSessions.add(s.sessionId)
    const title = s.title || t(locale, 'worker.historySessionFallback', { agent: s.agent })
    agents.push({
      sessionId: s.sessionId,
      kind: 'history',
      agent: s.agent,
      state: 'history',
      worktreeId: wt.id,
      repoName: wt.repoName,
      title,
      lastMessage: t(locale, 'worker.messageCount', { count: s.messageCount }),
      updatedAt: s.updatedAt || s.createdAt || 0,
      isMainSession: isMainAgentSession(title)
    })
  }

  for (const { wt, sessions } of perWtSessions) {
    for (const s of sessions) {
      appendHistorySession(s, wt)
    }
  }
  for (const s of hostSessionsRes?.sessions ?? []) {
    appendHistorySession(s)
  }

  // Build repo options paired with conventions
  const repos: RepoOption[] = (hostProjectsRes?.projects ?? [])
    .filter((p) => p.kind === 'git')
    .map((p) => {
      const conv = convByRepo.get(p.name)
      return {
        id: p.id,
        name: p.name,
        path: p.path,
        kind: p.kind,
        defaultBaseBranch: conv?.baseBranch || 'main',
        branchTemplate: conv?.branchTemplate || '{KEY}'
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))

  const snapshot = aggregateBoard({
    worktrees,
    agents,
    runs: cliRunsRes?.runs ?? [],
    jiraIssues,
    localNotes: notesRes.notes,
    repos,
    metas,
    conventions,
    showMainWorktrees,
    locale,
    defaultAgent,
    availableAgents,
    diagnostics: {
      orcaCliAvailable,
      jiraEnabled,
      jiraConnected: jiraRes.connected,
      ...(jiraRes.siteUrl ? { jiraSiteUrl: jiraRes.siteUrl } : {}),
      jiraIssueCount: jiraIssues.length,
      localNoteCount: notesRes.notes.length,
      notesDir,
      hasFolderWorkspace,
      warnings
    }
  })

  return stripUndefined(snapshot)
}

function isLocalFolderWorkspace(w: { kind?: string; hostId?: string | null }): boolean {
  return w.kind === 'folder' && (w.hostId === 'local' || w.hostId === null)
}

async function resolveComparablePath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath)
  try {
    return await fs.realpath(resolved)
  } catch {
    return resolved
  }
}

async function pickBoardFolderWorkspace<
  T extends {
    id: string
    path: string
    kind?: string
    hostId?: string | null
    name?: string | null
    project?: string | null
  }
>(
  workspaces: readonly T[],
  preferredName: string,
  defaultBoardDir: string
): Promise<T | undefined> {
  const localFolders = workspaces.filter((w) => isLocalFolderWorkspace(w))
  if (preferredName) {
    return localFolders.find((w) => w.name === preferredName || w.project === preferredName)
  }
  const normalizedDefault = await resolveComparablePath(defaultBoardDir)
  for (const w of localFolders) {
    if (!w.path) continue
    if ((await resolveComparablePath(w.path)) === normalizedDefault) {
      return w
    }
  }
  return undefined
}

async function resolveHostWorkspaceId(
  orca: OrcaWorkerApi,
  hint: { identityKey?: string; path?: string; fallbackId?: string }
): Promise<string | undefined> {
  const identityWorkspaceId = hint.identityKey ? `identity:${hint.identityKey}` : undefined
  if (hint.path || hint.fallbackId || identityWorkspaceId) {
    const wsRes = await orca.host.call('workspace.list', {}).catch(() => null)
    const match = (wsRes?.workspaces ?? []).find(
      (ws) =>
        (hint.path && ws.path === hint.path) ||
        (identityWorkspaceId && ws.id === identityWorkspaceId) ||
        (hint.fallbackId && ws.id === hint.fallbackId)
    )
    if (match?.id) return match.id
  }
  return identityWorkspaceId || hint.fallbackId
}

async function openFullBoardView(
  orca: OrcaWorkerApi
): Promise<{ opened: boolean; message?: string; bootstrapped?: boolean }> {
  const settings = await orca.settings.get()
  const locale = await resolveEffectiveLocale(settings.language)
  const preferredName =
    typeof settings.boardWorkspaceName === 'string' ? settings.boardWorkspaceName.trim() : ''
  const defaultBoardDir = path.join(os.homedir(), '.mission-board')

  const wsRes = await orca.host.call('workspace.list', {})
  const workspaces = wsRes.workspaces ?? []

  // Use the explicitly configured local folder workspace, or default to the dedicated ~/.mission-board folder
  // so we never pollute Git repositories or hijack unrelated user folder workspaces.
  let target = await pickBoardFolderWorkspace(workspaces, preferredName, defaultBoardDir)
  let bootstrapped = false

  if (!target && preferredName) {
    const msg = t(locale, 'worker.configuredFolderNotFound', { name: preferredName })
    await orca.host
      .call('notifications.show', {
        title: t(locale, 'app.title'),
        body: msg
      })
      .catch(() => {})
    return {
      opened: false,
      message: msg
    }
  }

  if (!target) {
    // Zero-friction auto-setup: ensure ~/.mission-board exists and register it as an Orca folder workspace
    let bootstrapError = ''
    try {
      await fs.mkdir(defaultBoardDir, { recursive: true })
      const addRes = await runOrcaJson(
        ['repo', 'add', '--path', defaultBoardDir, '--kind', 'folder'],
        15_000,
        (msg) => {
          bootstrapError = msg
          orca.log(`[cli] ${msg}`)
        }
      )
      if (addRes !== null) {
        const refreshed = await orca.host.call('workspace.list', {}).catch(() => null)
        target = await pickBoardFolderWorkspace(refreshed?.workspaces ?? [], '', defaultBoardDir)
        if (target) {
          bootstrapped = true
        }
      }
    } catch (err) {
      bootstrapError = err instanceof Error ? err.message : String(err)
    }

    if (!target) {
      const msg = bootstrapError
        ? t(locale, 'worker.folderBootstrapFailed', { error: bootstrapError })
        : t(locale, 'worker.noFolderWorkspace')
      await orca.host
        .call('notifications.show', {
          title: t(locale, 'app.title'),
          body: msg
        })
        .catch(() => {})
      return {
        opened: false,
        message: msg
      }
    }
  }

  const boardFilePath = path.join(target.path, BOARD_FILE_NAME)
  try {
    await fs.access(boardFilePath)
  } catch {
    await fs.writeFile(
      boardFilePath,
      JSON.stringify(
        {
          kind: 'mission-board',
          version: 1,
          note: 'Managed by Mission Board Orca plugin. Safe to keep in your folder workspace.'
        },
        null,
        2
      ) + '\n',
      'utf8'
    )
  }

  await orca.host.call('workspace.open', { workspaceId: target.id })
  await orca.host.call('editor.open', { workspaceId: target.id, path: BOARD_FILE_NAME })
  return { opened: true, ...(bootstrapped ? { bootstrapped: true } : {}) }
}

let activeRefreshTimer: ReturnType<typeof setTimeout> | null = null
let activeDisposables: Disposable[] = []

export function deactivate(): void {
  if (activeRefreshTimer) {
    clearTimeout(activeRefreshTimer)
    activeRefreshTimer = null
  }
  for (const d of activeDisposables) {
    try {
      d.dispose()
    } catch {
      // ignore dispose errors during shutdown
    }
  }
  activeDisposables = []
  worktreeExtraCache.clear()
  clearNotesCache()
  clearJiraCache()
  clearInstalledAgentsCache()
  clearSystemLocaleCache()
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

export function buildBoardFingerprint(snap: BoardSnapshot): string {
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

export function summarizeBoardChanges(
  prev: BoardSnapshot,
  next: BoardSnapshot,
  locale: UiLocale = next.locale
): string | undefined {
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
      ? t(locale, 'refresh.updateSingle', { keys: keysText })
      : t(locale, 'refresh.updateMulti', { count: changedKeys.length, keys: keysText })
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

  if (buildBoardFingerprint(prev) !== buildBoardFingerprint(next)) {
    return t(locale, 'refresh.boardSettings')
  }

  return undefined
}

export default function activate(orca: OrcaWorkerApi): void {
  let cachedSnapshot: BoardSnapshot | null = null
  let lastBroadcastFingerprint = ''
  let lastBroadcastSnapshot: BoardSnapshot | null = null
  let inFlightRefresh: Promise<BoardSnapshot> | null = null
  let pendingFocusMission: { key: string; openNewSession?: boolean; setAt: number } | null = null

  const track = (d: Disposable | undefined): void => {
    if (d) activeDisposables.push(d)
  }

  async function getCurrentLocale(): Promise<UiLocale> {
    const settings = await orca.settings.get()
    return resolveEffectiveLocale(settings.language)
  }

  function updateStatusBar(snap: BoardSnapshot): void {
    const locale = snap.locale
    const parts: string[] = []
    if (snap.stats.waitingAgents > 0) {
      parts.push(t(locale, 'statusBar.waitingReply', { count: snap.stats.waitingAgents }))
    }
    if (snap.stats.openAgents > 0) {
      parts.push(
        snap.stats.activeAgents > 0
          ? t(locale, 'statusBar.sessionsRunning', {
              open: snap.stats.openAgents,
              active: snap.stats.activeAgents
            })
          : t(locale, 'statusBar.sessions', { open: snap.stats.openAgents })
      )
    }
    if (snap.stats.waiting > 0) {
      parts.push(t(locale, 'statusBar.waiting', { count: snap.stats.waiting }))
    }
    if (snap.stats.cleanup > 0) {
      parts.push(t(locale, 'statusBar.cleanup', { count: snap.stats.cleanup }))
    }
    const statusText = parts.length > 0 ? `Board · ${parts.join(' · ')}` : t(locale, 'app.title')
    const tooltip =
      snap.stats.totalMissions > 0
        ? t(locale, 'statusBar.tooltip', {
            total: snap.stats.totalMissions,
            waitingAgents: snap.stats.waitingAgents,
            doing: snap.stats.doing,
            waiting: snap.stats.waiting,
            cleanup: snap.stats.cleanup
          })
        : t(locale, 'statusBar.idleTooltip')

    void orca.host
      .call('statusBar.update', {
        id: 'mission-board-status',
        text: statusText,
        tone:
          snap.stats.waitingAgents > 0
            ? 'warning'
            : snap.stats.cleanup > 0
              ? 'accent'
              : 'neutral',
        tooltip
      })
      .catch(() => {})
  }

  async function refreshSnapshot(
    mode: 'cached' | 'event' | 'force' = 'force',
    broadcast: 'none' | 'if-changed' | 'always' = 'none'
  ): Promise<BoardSnapshot> {
    if (mode === 'cached' && cachedSnapshot && Date.now() - cachedSnapshot.generatedAt < 8000) {
      return cachedSnapshot
    }

    const baseSnapshot = lastBroadcastSnapshot ?? cachedSnapshot
    if (!inFlightRefresh) {
      inFlightRefresh = collectSnapshot(orca, {
        useGitCache: mode !== 'force',
        forceJira: mode === 'force'
      })
        .then((snap) => {
          cachedSnapshot = snap
          updateStatusBar(snap)
          return snap
        })
        .finally(() => {
          inFlightRefresh = null
        })
    }

    const snap = await inFlightRefresh
    const fingerprint = buildBoardFingerprint(snap)

    if (
      broadcast === 'always' ||
      (broadcast === 'if-changed' && fingerprint !== lastBroadcastFingerprint)
    ) {
      const changeSummary = baseSnapshot
        ? summarizeBoardChanges(baseSnapshot, snap, snap.locale)
        : undefined
      lastBroadcastFingerprint = fingerprint
      lastBroadcastSnapshot = snap
      orca.panels.post('board.updated', {
        generatedAt: snap.generatedAt,
        stats: snap.stats,
        ...(changeSummary ? { changeSummary } : {})
      })
    } else if (broadcast === 'none') {
      lastBroadcastFingerprint = fingerprint
      lastBroadcastSnapshot = snap
    }

    return snap
  }

  function scheduleRefresh(delayMs = 800): void {
    if (activeRefreshTimer) clearTimeout(activeRefreshTimer)
    activeRefreshTimer = setTimeout(() => {
      activeRefreshTimer = null
      void refreshSnapshot('event', 'if-changed')
    }, delayMs)
  }

  // Subscribe to structural, agent, settings, and terminal lifecycle events.
  const terminalsSigByWs = new Map<string, string>()
  track(
    orca.events.on('workspace.created', () => {
      worktreeExtraCache.clear()
      scheduleRefresh(500)
    })
  )
  track(
    orca.events.on('workspace.removed', () => {
      worktreeExtraCache.clear()
      scheduleRefresh(500)
    })
  )
  track(orca.events.on('agent.status.changed', () => scheduleRefresh(800)))
  track(
    orca.settings.onDidChange?.(() => {
      cachedSnapshot = null
      clearNotesCache()
      clearJiraCache()
      clearInstalledAgentsCache()
      clearSystemLocaleCache()
      scheduleRefresh(300)
    })
  )
  track(
    orca.events.on('workspace.changed', (payload) => {
      const ctx = payload.context
      if (!ctx?.workspaceId) return
      const sig = Array.from(
        new Set(
          (ctx.terminals ?? [])
            .map((term) => String(term.id ?? '').trim())
            .filter(Boolean)
        )
      )
        .sort()
        .join('|')
      const prev = terminalsSigByWs.get(ctx.workspaceId)
      terminalsSigByWs.set(ctx.workspaceId, sig)
      if (prev !== undefined && prev !== sig) {
        scheduleRefresh(600)
      }
    })
  )

  // Register palette & status bar commands
  track(
    orca.commands.register('missionBoard.open', async () => {
      const locale = await getCurrentLocale()
      const res = await openFullBoardView(orca)
      if (res.bootstrapped) {
        cachedSnapshot = null
        scheduleRefresh(300)
      }
      return res.opened
        ? pickText(locale, '已打开 Mission Board', 'Mission Board opened')
        : res.message || pickText(locale, '无法打开 Mission Board', 'Could not open Mission Board')
    })
  )

  track(
    orca.commands.register('missionBoard.refresh', async () => {
      const snap = await refreshSnapshot('force', 'always')
      return pickText(
        snap.locale,
        `已刷新 ${snap.stats.totalMissions} 个任务（${snap.stats.totalWorktrees} 个工作区）`,
        `Refreshed ${snap.stats.totalMissions} missions (${snap.stats.totalWorktrees} worktrees)`
      )
    })
  )

  // Panel & Custom Editor RPC handlers
  track(
    orca.panels.handle('board.getSnapshot', async (input, context) => {
      const snap = await refreshSnapshot(input?.force ? 'force' : 'cached', 'none')
      if (
        context?.panel?.surface === 'editor' &&
        pendingFocusMission &&
        Date.now() - pendingFocusMission.setAt < 15_000
      ) {
        const focusMissionKey = pendingFocusMission.key
        const focusOpenNewSession = pendingFocusMission.openNewSession
        pendingFocusMission = null
        return {
          ...snap,
          focusMissionKey,
          ...(focusOpenNewSession ? { focusOpenNewSession: true } : {})
        }
      }
      return snap
    })
  )

  track(
    orca.panels.handle('board.openFullView', async (input) => {
      const focusKey = input?.focusKey?.trim()
      const openNewSession = Boolean(input?.openNewSession)
      if (focusKey) {
        pendingFocusMission = {
          key: focusKey,
          ...(openNewSession ? { openNewSession: true } : {}),
          setAt: Date.now()
        }
      }
      const res = await openFullBoardView(orca)
      if (res.bootstrapped) {
        cachedSnapshot = null
        scheduleRefresh(300)
      }
      if (res.opened && focusKey) {
        orca.panels.post('board.focusMission', {
          key: focusKey,
          ...(openNewSession ? { openNewSession: true } : {})
        })
      }
      return { opened: res.opened, ...(res.message ? { message: res.message } : {}) }
    })
  )

  track(
    orca.panels.handle('worktree.open', async ({ workspaceId }) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const match = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === workspaceId || w.workspaceListId === workspaceId)
      const targetId = match?.workspaceListId || workspaceId
      await orca.host.call('workspace.open', { workspaceId: targetId })
      return { opened: true }
    })
  )

  track(
    orca.panels.handle('worktree.gitDetail', async ({ worktreeId }) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const wt = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === worktreeId || w.workspaceListId === worktreeId)
      if (!wt) {
        return {
          worktreeId,
          repoName: '',
          branch: '',
          mainRef: 'main',
          unmergedCommits: [],
          unpushedCommits: [],
          dirtyFiles: [],
          developMergeLine: '',
          mainMergeLine: ''
        }
      }
      return inspectWorktreeGitDetail(wt)
    })
  )

  track(
    orca.panels.handle('worktree.openChanges', async ({ worktreeId, filePath }) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const locale = snap.locale
      const wt = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === worktreeId || w.workspaceListId === worktreeId)
      const targetWsId = wt?.workspaceListId || worktreeId

      if (targetWsId) {
        await orca.host.call('workspace.open', { workspaceId: targetWsId }).catch(() => {})
      }

      if (filePath && wt?.id) {
        const diffRes = await runOrcaJson([
          'file',
          'diff',
          filePath,
          '--worktree',
          `id:${wt.id}`,
          '--focus'
        ])
        if (diffRes !== null) {
          return { ok: true, message: t(locale, 'worker.openedFileDiff', { filePath }) }
        }
        if (targetWsId) {
          await orca.host
            .call('editor.open', { workspaceId: targetWsId, path: filePath })
            .catch(() => {})
          return { ok: true, message: t(locale, 'worker.openedFile', { filePath }) }
        }
      }

      if (wt?.id) {
        const openedChanged = await runOrcaJson([
          'file',
          'open-changed',
          '--mode',
          'diff',
          '--worktree',
          `id:${wt.id}`,
          '--focus'
        ])
        if (openedChanged !== null) {
          return { ok: true, message: t(locale, 'worker.openedDirtyDiff', { repo: wt.repoName }) }
        }
      }

      await orca.host
        .call('commands.run', { action: 'sidebar.sourceControl.toggle' })
        .catch(() => {})
      return { ok: true, message: t(locale, 'worker.switchedToScm') }
    })
  )

  track(
    orca.panels.handle(
      'agent.focus',
      async ({ worktreeId, sessionId, agent, terminalId, terminalHandle }) => {
        const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
        const wt = snap.missions
          .flatMap((m) => m.worktrees)
          .find((w) => w.id === worktreeId || w.workspaceListId === worktreeId)
        const targetWsId = wt?.workspaceListId || worktreeId

        // 1) Fast path: native Host API terminal.focus
        if (terminalId) {
          try {
            const focusRes = await orca.host.call('terminal.focus', { terminalId })
            if (focusRes?.focused) {
              return { ok: true, action: 'focused-terminal' }
            }
          } catch {
            // fall through to CLI switch / session resume
          }
        }

        // 2) Fallback: exact terminal switch via Orca CLI handle
        if (terminalHandle) {
          if (targetWsId) {
            await orca.host.call('workspace.open', { workspaceId: targetWsId }).catch(() => {})
          }
          const switched = await runOrcaJson(['terminal', 'switch', '--terminal', terminalHandle])
          if (switched !== null) {
            return { ok: true, action: 'switched-terminal' }
          }
        }

        // 3) For history / closed sessions, resume by sessionId
        if (sessionId && agent && targetWsId) {
          try {
            const resumed = await orca.host.call('agent.resume', {
              workspaceId: targetWsId,
              agent: agent as any,
              sessionId
            })
            let focused = false
            if (resumed?.terminalId) {
              const focusRes = await orca.host
                .call('terminal.focus', { terminalId: resumed.terminalId })
                .catch(() => null)
              focused = Boolean(focusRes?.focused)
            }
            if (!focused) {
              await orca.host.call('workspace.open', { workspaceId: targetWsId })
            }
            return { ok: true, action: 'resumed-session' }
          } catch {
            // Fall through to opening workspace
          }
        }

        if (targetWsId) {
          await orca.host.call('workspace.open', { workspaceId: targetWsId })
        }
        return { ok: true, action: 'opened-workspace' }
      }
    )
  )

  track(
    orca.panels.handle('mission.addWorktree', async (input) => {
      const isJira = Boolean(extractJiraKey(input.missionKey))
      const cliArgs = [
        'worktree',
        'create',
        '--repo',
        `name:${input.repoName}`,
        '--name',
        input.name || input.missionKey,
        '--branch',
        input.branch,
        '--base-branch',
        input.baseBranch
      ]
      if (isJira) {
        cliArgs.push('--reference', input.missionKey)
      }
      if (input.parentWorktreeId) {
        cliArgs.push('--parent-worktree', `id:${input.parentWorktreeId}`)
      } else {
        cliArgs.push('--no-parent')
      }
      if (input.launchAgent && input.agent) {
        cliArgs.push('--agent', input.agent)
        if (input.prompt?.trim()) {
          cliArgs.push('--prompt', input.prompt.trim())
        }
      }
      cliArgs.push('--activate')

      const res = await runOrcaJson<any>(cliArgs, 25_000)
      if (!res) {
        // Fallback to Host API workspace.create
        const created = await orca.host.call('workspace.create', {
          projectId: input.repoId,
          name: input.name || input.missionKey,
          baseBranch: input.baseBranch,
          agent: input.launchAgent ? input.agent : undefined,
          prompt: input.launchAgent ? input.prompt : undefined,
          open: true
        })
        let focused = false
        if (created.terminalId) {
          const focusRes = await orca.host
            .call('terminal.focus', { terminalId: created.terminalId })
            .catch(() => null)
          focused = Boolean(focusRes?.focused)
        }
        if (!focused && created.workspaceId) {
          await orca.host.call('workspace.open', { workspaceId: created.workspaceId }).catch(() => {})
        }
        const metas = await loadMetas(orca)
        const prev = metas[input.missionKey] ?? { key: input.missionKey, updatedAt: Date.now() }
        const ids = new Set(prev.extraWorktreeIds ?? [])
        ids.add(created.workspaceId)
        metas[input.missionKey] = {
          ...prev,
          extraWorktreeIds: Array.from(ids),
          ...(prev.columnOverride === 'todo' || prev.columnOverride === 'cleanup'
            ? { columnOverride: null }
            : {}),
          shippedMarked: false,
          shippedAt: undefined,
          updatedAt: Date.now()
        }
        await saveMetas(orca, metas)
        worktreeExtraCache.clear()
        const refreshed = await refreshSnapshot('event', 'always')
        return {
          ok: true,
          worktreeId: created.workspaceId,
          branch: input.branch,
          message: input.launchAgent
            ? t(refreshed.locale, 'worker.createdViaHostWithSession')
            : t(refreshed.locale, 'worker.createdViaHost')
        }
      }

      const createdId = res.worktree?.id || res.id
      const createdPath = res.worktree?.path || res.path
      const createdIdentityKey = res.worktree?.identity?.key || res.identity?.key
      const launchedTerminalId =
        typeof res.launch?.outcome?.terminalId === 'string'
          ? res.launch.outcome.terminalId
          : typeof res.terminalId === 'string'
            ? res.terminalId
            : undefined
      const launchedTerminalHandle =
        res.launch?.outcome?.kind === 'terminal' &&
        typeof res.launch?.outcome?.handle === 'string'
          ? res.launch.outcome.handle
          : typeof res.agentTerminalHandle === 'string'
            ? res.agentTerminalHandle
            : undefined

      const targetWsId = await resolveHostWorkspaceId(orca, {
        identityKey: createdIdentityKey,
        path: createdPath,
        fallbackId: createdId
      })
      let focused = false
      if (launchedTerminalId) {
        const focusRes = await orca.host
          .call('terminal.focus', { terminalId: launchedTerminalId })
          .catch(() => null)
        focused = Boolean(focusRes?.focused)
      }
      if (!focused && targetWsId) {
        await orca.host.call('workspace.open', { workspaceId: targetWsId }).catch(() => {})
      }
      if (!focused && launchedTerminalHandle) {
        await runOrcaJson(['terminal', 'switch', '--terminal', launchedTerminalHandle])
      }

      const metas = await loadMetas(orca)
      const prev = metas[input.missionKey]
      const shouldUpdateMeta =
        (!isJira && Boolean(createdId)) ||
        Boolean(prev?.shippedMarked) ||
        prev?.columnOverride === 'todo' ||
        prev?.columnOverride === 'cleanup'
      if (shouldUpdateMeta) {
        const base = prev ?? { key: input.missionKey, updatedAt: Date.now() }
        const ids = new Set(base.extraWorktreeIds ?? [])
        if (!isJira && createdId) ids.add(createdId)
        metas[input.missionKey] = {
          ...base,
          ...(!isJira && createdId ? { extraWorktreeIds: Array.from(ids) } : {}),
          ...(base.columnOverride === 'todo' || base.columnOverride === 'cleanup'
            ? { columnOverride: null }
            : {}),
          shippedMarked: false,
          shippedAt: undefined,
          updatedAt: Date.now()
        }
        await saveMetas(orca, metas)
      }

      worktreeExtraCache.clear()
      const refreshed = await refreshSnapshot('event', 'always')
      return {
        ok: true,
        ...(createdId ? { worktreeId: createdId } : {}),
        branch: input.branch,
        message: input.launchAgent
          ? t(refreshed.locale, 'worker.createdWithSession', {
              repo: input.repoName,
              branch: input.branch
            })
          : t(refreshed.locale, 'worker.createdAndSwitched', {
              repo: input.repoName,
              branch: input.branch
            })
      }
    })
  )

  track(
    orca.panels.handle('mission.park', async (input) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const locale = snap.locale
      const card = snap.missions.find((m) => m.key === input.missionKey)
      const metas = await loadMetas(orca)
      const prev = metas[input.missionKey] ?? { key: input.missionKey, updatedAt: Date.now() }
      const now = Date.now()

      metas[input.missionKey] = {
        ...prev,
        columnOverride: 'waiting',
        shippedMarked: false,
        shippedAt: undefined,
        handoff: {
          summary: input.summary.trim(),
          blockedBy: input.blockedBy.trim(),
          mocked: input.mocked.trim(),
          nextStep: input.nextStep.trim(),
          updatedAt: now
        },
        updatedAt: now
      }
      await saveMetas(orca, metas)

      const commentText = [
        input.blockedBy
          ? t(locale, 'handoff.comment.blocked', { reason: input.blockedBy })
          : t(locale, 'handoff.comment.parked'),
        input.summary ? input.summary : '',
        input.nextStep ? t(locale, 'handoff.comment.nextStep', { step: input.nextStep }) : ''
      ]
        .filter(Boolean)
        .join(' | ')
        .slice(0, 240)

      const wts = card?.worktrees ?? []
      const results = await Promise.all(
        wts.map(async (wt) => {
          const cliOk = await runOrcaJson([
            'worktree',
            'set',
            '--worktree',
            `id:${wt.id}`,
            '--workspace-status',
            'waiting-backend',
            '--comment',
            commentText
          ])
          if (input.writeHandoffFile && wt.path && !wt.isMainWorktree) {
            const noneLabel = t(locale, 'handoff.file.none')
            const md = [
              `# HANDOFF - ${input.missionKey}`,
              '',
              t(locale, 'handoff.file.updatedAt', { value: new Date(now).toISOString() }),
              t(locale, 'handoff.file.blockedBy', { value: input.blockedBy || noneLabel }),
              t(locale, 'handoff.file.summary', { value: input.summary || noneLabel }),
              t(locale, 'handoff.file.mocked', { value: input.mocked || noneLabel }),
              t(locale, 'handoff.file.nextStep', {
                value: input.nextStep || t(locale, 'handoff.file.defaultNextStep')
              }),
              ''
            ].join('\n')
            await fs.writeFile(path.join(wt.path, 'HANDOFF.md'), md, 'utf8').catch(() => {})
            worktreeExtraCache.delete(wt.path)
          }
          return cliOk !== null ? 1 : 0
        })
      )
      const updatedCount = results.reduce<number>((sum, n) => sum + n, 0)

      await refreshSnapshot('event', 'always')
      return { ok: true, updatedCount }
    })
  )

  track(
    orca.panels.handle('mission.resume', async (input) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const card = snap.missions.find((m) => m.key === input.missionKey)
      if (!card) return { ok: false }

      const metas = await loadMetas(orca)
      const prev = metas[input.missionKey] ?? { key: input.missionKey, updatedAt: Date.now() }
      const hasFeatureWt = card.worktrees.some((w) => !w.isMainWorktree)
      const needsExplicitDoing =
        !hasFeatureWt ||
        isTestingIssueStatus(card.issueStatus) ||
        isAbandonedIssueStatus(card.issueStatus)
      metas[input.missionKey] = {
        ...prev,
        columnOverride: needsExplicitDoing ? 'doing' : null,
        shippedMarked: false,
        shippedAt: undefined,
        updatedAt: Date.now()
      }
      await saveMetas(orca, metas)

      await Promise.all(
        card.worktrees.map((wt) =>
          runOrcaJson([
            'worktree',
            'set',
            '--worktree',
            `id:${wt.id}`,
            '--workspace-status',
            'in-progress'
          ])
        )
      )

      const targetWt =
        card.worktrees.find(
          (w) => w.id === input.worktreeId || w.workspaceListId === input.worktreeId
        ) ?? card.worktrees[0]

      let launchedTerminalId: string | undefined
      if (targetWt) {
        const wsId = targetWt.workspaceListId || targetWt.id
        await orca.host.call('workspace.open', { workspaceId: wsId })
        if (input.launchAgent) {
          const agent = await resolveEffectiveDefaultAgent(orca, input.agent)
          const prompt = buildResumePrompt(card, input.extraNote, snap.locale)
          const launched = await orca.host.call('agent.launch', {
            workspaceId: wsId,
            agent,
            prompt
          })
          launchedTerminalId = launched.terminalId
          if (launchedTerminalId) {
            await orca.host
              .call('terminal.focus', { terminalId: launchedTerminalId })
              .catch(() => {})
          }
        }
        await refreshSnapshot('event', 'always')
        return {
          ok: true,
          openedWorkspaceId: wsId,
          ...(launchedTerminalId ? { launchedTerminalId } : {})
        }
      }

      await refreshSnapshot('event', 'always')
      return { ok: true }
    })
  )

  track(
    orca.panels.handle('mission.toggleShipped', async ({ missionKey, shipped }) => {
      const metas = await loadMetas(orca)
      const prev = metas[missionKey] ?? { key: missionKey, updatedAt: Date.now() }
      metas[missionKey] = {
        ...prev,
        shippedMarked: shipped,
        shippedAt: shipped ? Date.now() : undefined,
        columnOverride: shipped ? null : prev.columnOverride,
        updatedAt: Date.now()
      }
      await saveMetas(orca, metas)
      await refreshSnapshot('event', 'always')
      return { ok: true }
    })
  )

  track(
    orca.panels.handle('mission.sendPrompt', async (input) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const wt = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === input.worktreeId || w.workspaceListId === input.worktreeId)
      const wsId = wt?.workspaceListId || input.worktreeId
      const agent = await resolveEffectiveDefaultAgent(orca, input.agent)

      await orca.host.call('workspace.open', { workspaceId: wsId })
      const launched = await orca.host.call('agent.launch', {
        workspaceId: wsId,
        agent,
        prompt: input.prompt
      })
      if (launched.terminalId) {
        await orca.host.call('terminal.focus', { terminalId: launched.terminalId }).catch(() => {})
      }
      cachedSnapshot = null
      scheduleRefresh(600)
      return {
        ok: true,
        ...(launched.terminalId ? { terminalId: launched.terminalId } : {})
      }
    })
  )

  track(
    orca.panels.handle('mission.newSession', async (input) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const wt = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === input.worktreeId || w.workspaceListId === input.worktreeId)
      const wsId = (wt?.workspaceListId || input.worktreeId || '').trim()
      if (!wsId) {
        return {
          ok: false,
          workspaceId: '',
          agent: '',
          message: t(snap.locale, 'worker.worktreeNotFound')
        }
      }
      const agent = await resolveEffectiveDefaultAgent(orca, input.agent)
      const trimmedPrompt = input.prompt?.trim()

      await orca.host.call('workspace.open', { workspaceId: wsId })
      const launched = await orca.host.call('agent.launch', {
        workspaceId: wsId,
        agent,
        ...(trimmedPrompt ? { prompt: trimmedPrompt } : {})
      })
      if (launched.terminalId) {
        await orca.host.call('terminal.focus', { terminalId: launched.terminalId }).catch(() => {})
      }
      cachedSnapshot = null
      scheduleRefresh(600)
      return {
        ok: true,
        workspaceId: wsId,
        agent,
        ...(launched.terminalId ? { terminalId: launched.terminalId } : {})
      }
    })
  )

  track(
    orca.panels.handle('mission.saveNote', async (input) => {
      const settings = await orca.settings.get()
      const locale = await resolveEffectiveLocale(settings.language)
      const notesDir = resolveNotesDir(typeof settings.notesDir === 'string' ? settings.notesDir : '')
      const res = await saveMissionNote(notesDir, input, locale)
      if (res.ok) {
        await refreshSnapshot('event', 'always')
      }
      return stripUndefined(res)
    })
  )

  track(
    orca.panels.handle('mission.openNoteFile', async (input) => {
      const settings = await orca.settings.get()
      const locale = await resolveEffectiveLocale(settings.language)
      const notesDir = resolveNotesDir(typeof settings.notesDir === 'string' ? settings.notesDir : '')
      const card = cachedSnapshot?.missions.find((m) => m.key === input.missionKey.trim())
      const ensured = await ensureMissionNoteFile(
        notesDir,
        input.missionKey,
        Boolean(input.createIfMissing),
        card?.title,
        locale
      )
      if (!ensured.ok || !ensured.filePath) {
        return stripUndefined({
          ok: false,
          ...(ensured.filePath ? { filePath: ensured.filePath } : {}),
          method: 'none' as const,
          message: ensured.message || t(locale, 'worker.openNoteFailed')
        })
      }

      const filePath = ensured.filePath
      if (input.createIfMissing) {
        await refreshSnapshot('event', 'always')
      }

      // If notesDir lives inside an Orca local workspace, open natively via editor.open
      const wsRes = await orca.host.call('workspace.list', {}).catch(() => null)
      for (const ws of wsRes?.workspaces ?? []) {
        if (!ws.path || (ws.hostId !== 'local' && ws.hostId !== null)) continue
        const rel = path.relative(path.resolve(ws.path), path.resolve(filePath))
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
          try {
            await orca.host.call('workspace.open', { workspaceId: ws.id })
            await orca.host.call('editor.open', {
              workspaceId: ws.id,
              path: rel.split(path.sep).join('/')
            })
            return { ok: true, filePath, method: 'orca-editor' as const }
          } catch {
            // fall through to system default opener
          }
        }
      }

      const opened = await openFileWithSystem(filePath)
      if (opened.ok) {
        return { ok: true, filePath, method: 'system-open' as const }
      }
      return stripUndefined({
        ok: false,
        filePath,
        method: 'none' as const,
        message: opened.message || t(locale, 'worker.openNoteSystemFailed')
      })
    })
  )

  track(
    orca.panels.handle('mission.moveColumn', async ({ missionKey, column }) => {
      const snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      const card = snap.missions.find((m) => m.key === missionKey)
      const metas = await loadMetas(orca)
      const prev = metas[missionKey] ?? { key: missionKey, updatedAt: Date.now() }
      metas[missionKey] = {
        ...prev,
        columnOverride: column,
        ...(column !== 'cleanup' ? { shippedMarked: false, shippedAt: undefined } : {}),
        updatedAt: Date.now()
      }
      await saveMetas(orca, metas)

      const wsStatus = mapColumnToWorkspaceStatus(column)
      await Promise.all(
        (card?.worktrees ?? []).map((wt) =>
          runOrcaJson([
            'worktree',
            'set',
            '--worktree',
            `id:${wt.id}`,
            '--workspace-status',
            wsStatus
          ])
        )
      )
      await refreshSnapshot('event', 'always')
      return { ok: true }
    })
  )

  track(
    orca.panels.handle('mission.linkWorktree', async ({ worktreeId, missionKey }) => {
      const normalized = missionKey.trim().toUpperCase()
      const isJira = Boolean(extractJiraKey(normalized))
      if (isJira) {
        await runOrcaJson(['reference', 'add', '--worktree', `id:${worktreeId}`, normalized])
      }
      const metas = await loadMetas(orca)
      for (const m of Object.values(metas)) {
        if (m.extraWorktreeIds?.includes(worktreeId)) {
          m.extraWorktreeIds = m.extraWorktreeIds.filter((id) => id !== worktreeId)
        }
      }
      const prev = metas[normalized] ?? { key: normalized, updatedAt: Date.now() }
      const ids = new Set(prev.extraWorktreeIds ?? [])
      ids.add(worktreeId)
      metas[normalized] = {
        ...prev,
        extraWorktreeIds: Array.from(ids),
        updatedAt: Date.now()
      }
      await saveMetas(orca, metas)
      await refreshSnapshot('event', 'always')
      return { ok: true }
    })
  )

  track(
    orca.panels.handle('mission.cleanupWorktree', async ({ worktreeId }) => {
      let snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      let wt = snap.missions
        .flatMap((m) => m.worktrees)
        .find((w) => w.id === worktreeId || w.workspaceListId === worktreeId)
      if (!wt) {
        snap = await refreshSnapshot('force', 'none')
        wt = snap.missions
          .flatMap((m) => m.worktrees)
          .find((w) => w.id === worktreeId || w.workspaceListId === worktreeId)
      }

      // Hard fail-closed guard: NEVER invoke `orca worktree rm` unless fresh git check passes
      const locale = snap.locale
      const freshGit = wt?.path ? await inspectWorktreeGitState(wt.path, 8000) : null
      const guard = evaluateWorktreeCleanupGuard(wt, freshGit, locale)
      if (!guard.allowed) {
        if (wt?.path) worktreeExtraCache.delete(wt.path)
        const detail = wt ? await inspectWorktreeGitDetail(wt).catch(() => undefined) : undefined
        scheduleRefresh(300)
        return {
          ok: false,
          reason: guard.reason,
          message: guard.message,
          ...(detail ? { detail } : {})
        }
      }

      // Safe removal without --force so uncommitted work or live terminals are never destroyed silently
      const targetId = wt!.id
      const res = await runOrcaJson<any>(['worktree', 'rm', '--worktree', `id:${targetId}`], 20_000)
      if (!res) {
        const detail = wt ? await inspectWorktreeGitDetail(wt).catch(() => undefined) : undefined
        return {
          ok: false,
          reason: 'cli_refused',
          message: t(locale, 'cleanup.removeFailed'),
          ...(detail ? { detail } : {})
        }
      }
      if (wt?.path) worktreeExtraCache.delete(wt.path)
      await refreshSnapshot('event', 'always')
      return { ok: true, message: t(locale, 'cleanup.removedOk') }
    })
  )

  track(
    orca.panels.handle('mission.deleteLocal', async ({ missionKey, forceWorktrees }) => {
      const settings = await orca.settings.get()
      const locale = await resolveEffectiveLocale(settings.language)
      const normalizedKey = missionKey.trim()
      if (!normalizedKey) {
        return {
          ok: false,
          deletedNote: false,
          removedWorktreeIds: [],
          failedWorktrees: [],
          skippedMainWorktrees: 0,
          message: t(locale, 'worker.missingKeyForDelete')
        }
      }

      let snap = cachedSnapshot ?? (await refreshSnapshot('cached', 'none'))
      let card = snap.missions.find((m) => m.key === normalizedKey)
      if (!card) {
        snap = await refreshSnapshot('force', 'none')
        card = snap.missions.find((m) => m.key === normalizedKey)
      }

      const wts = card?.worktrees ?? []
      const featureWts = wts.filter((w) => !w.isMainWorktree)
      const skippedMainWorktrees = wts.length - featureWts.length

      const removedWorktreeIds: string[] = []
      const failedWorktrees: { id: string; repoName: string; message: string }[] = []

      for (const wt of featureWts) {
        const freshGit = wt.path ? await inspectWorktreeGitState(wt.path, 8000) : null
        const guard = evaluateWorktreeCleanupGuard(wt, freshGit, locale)

        if (!guard.allowed && !forceWorktrees) {
          failedWorktrees.push({
            id: wt.id,
            repoName: wt.repoName,
            message: guard.message
          })
          continue
        }

        let cliErr = ''
        const captureErr = (m: string) => {
          cliErr = m
        }
        const safeArgs = ['worktree', 'rm', '--worktree', `id:${wt.id}`]
        let removedRes = guard.allowed
          ? await runOrcaJson<any>(safeArgs, 20_000, captureErr)
          : null
        if (!removedRes && forceWorktrees) {
          cliErr = ''
          removedRes = await runOrcaJson<any>([...safeArgs, '--force'], 20_000, captureErr)
        }

        if (removedRes) {
          removedWorktreeIds.push(wt.id)
          if (wt.path) worktreeExtraCache.delete(wt.path)
        } else {
          failedWorktrees.push({
            id: wt.id,
            repoName: wt.repoName,
            message: cliErr || t(locale, 'worker.removeWorktreeFailed')
          })
        }
      }

      if (failedWorktrees.length > 0) {
        await refreshSnapshot('event', 'always')
        const failDetail = failedWorktrees
          .map((f) => `${f.repoName}: ${f.message}`)
          .join(pickText(locale, '；', '; '))
        return {
          ok: false,
          deletedNote: false,
          removedWorktreeIds,
          failedWorktrees,
          skippedMainWorktrees,
          message: t(locale, 'worker.partialDeleteAborted', { detail: failDetail })
        }
      }

      const notesDir = resolveNotesDir(typeof settings.notesDir === 'string' ? settings.notesDir : '')
      const noteResult = await deleteMissionNote(notesDir, normalizedKey)

      const metas = await loadMetas(orca)
      let metasChanged = false
      if (metas[normalizedKey]) {
        delete metas[normalizedKey]
        metasChanged = true
      }
      if (removedWorktreeIds.length > 0) {
        const removedSet = new Set(removedWorktreeIds)
        for (const m of Object.values(metas)) {
          if (m.extraWorktreeIds?.some((id) => removedSet.has(id))) {
            m.extraWorktreeIds = m.extraWorktreeIds.filter((id) => !removedSet.has(id))
            metasChanged = true
          }
        }
      }
      if (metasChanged) {
        await saveMetas(orca, metas)
      }

      await refreshSnapshot('event', 'always')

      const parts: string[] = []
      if (noteResult.deleted) parts.push(t(locale, 'worker.deletedPartNote'))
      if (removedWorktreeIds.length > 0) {
        parts.push(t(locale, 'worker.deletedPartWorktrees', { count: removedWorktreeIds.length }))
      }
      if (parts.length === 0) parts.push(t(locale, 'worker.deletedPartRecord'))

      const isJira = Boolean(extractJiraKey(normalizedKey))
      const suffixParts: string[] = [
        isJira
          ? t(locale, 'worker.deletedJiraSuffix')
          : pickText(locale, '（仅删除本地）', ' (local only)')
      ]
      if (skippedMainWorktrees > 0) {
        suffixParts.push(
          t(locale, 'worker.deletedSkippedMainSuffix', { count: skippedMainWorktrees })
        )
      }

      return {
        ok: true,
        deletedNote: noteResult.deleted,
        removedWorktreeIds,
        failedWorktrees,
        skippedMainWorktrees,
        message: t(locale, 'worker.deletedLocalSummary', {
          parts: parts.join(pickText(locale, '与', ' and ')),
          suffix: suffixParts.join('')
        })
      }
    })
  )

  track(
    orca.panels.handle('mission.createCampaign', async (input) => {
      const key = input.key.trim().toUpperCase().replace(/\s+/g, '-')
      const metas = await loadMetas(orca)
      metas[key] = {
        key,
        title: input.title.trim() || key,
        columnOverride: input.column ?? 'doing',
        extraWorktreeIds: input.worktreeIds ?? [],
        isCustomCampaign: true,
        updatedAt: Date.now()
      }
      await saveMetas(orca, metas)
      await refreshSnapshot('event', 'always')
      return { ok: true, key }
    })
  )

  track(
    orca.panels.handle('conventions.save', async ({ conventions }) => {
      await orca.storage.set(
        CONVENTIONS_STORAGE_KEY,
        stripUndefined(conventions) as unknown as JsonValue
      )
      await refreshSnapshot('event', 'always')
      return { ok: true }
    })
  )

  // Prime cache & status bar on activation without triggering spurious panel update badges
  void refreshSnapshot('force', 'none')
}
