import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { t, type UiLocale } from './i18n.ts'
import type { JiraIssueSummary } from './protocol'

const execFileAsync = promisify(execFile)

export const DEFAULT_JIRA_JQL =
  'assignee = currentUser() AND (statusCategory != Done OR updated >= -60d) ORDER BY updated DESC'

export const JIRA_CACHE_TTL_MS = 180_000
const JIRA_KEY_RE = /\b([A-Z][A-Z0-9]{1,9}-\d+)\b/i
const STRICT_JIRA_KEY_RE = /^[A-Z][A-Z0-9]{1,9}-\d+$/
const MAX_ONDEMAND_KEYS = 20
const ONDEMAND_CONCURRENCY = 4

export type OrcaCliRunner = <T>(
  args: string[],
  timeoutMs?: number,
  onError?: (msg: string) => void
) => Promise<T | null>

interface CliEnvelope<T> {
  ok?: boolean
  result?: T
  error?: { code?: string; message?: string }
}

export function extractJiraKey(input: string): string | null {
  const match = input.match(JIRA_KEY_RE)
  return match ? match[1].toUpperCase() : null
}

export function getOrcaCandidatePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Orca.app/Contents/Resources/bin/orca',
      path.join(homeDir, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'),
      '/opt/homebrew/bin/orca',
      '/usr/local/bin/orca'
    ]
  }
  if (platform === 'win32') {
    const candidates: string[] = []
    if (env.LOCALAPPDATA) {
      candidates.push(
        path.win32.join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.exe'),
        path.win32.join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin', 'orca.cmd')
      )
    }
    if (env.PROGRAMFILES) {
      candidates.push(
        path.win32.join(env.PROGRAMFILES, 'Orca', 'resources', 'bin', 'orca.exe'),
        path.win32.join(env.PROGRAMFILES, 'Orca', 'resources', 'bin', 'orca.cmd')
      )
    }
    return candidates
  }
  return [
    path.join(homeDir, '.local', 'bin', 'orca'),
    '/usr/local/bin/orca',
    '/usr/bin/orca',
    '/opt/Orca/resources/bin/orca'
  ]
}

export function resolveOrcaExecutable(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  checkAccessible: (candidate: string, mode: number) => boolean = (candidate, mode) => {
    try {
      accessSync(candidate, mode)
      return true
    } catch {
      return false
    }
  }
): string {
  const override = env.ORCA_CLI_COMMAND?.trim()
  if (override) return override

  const mode = platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of getOrcaCandidatePaths(platform, env)) {
    if (candidate && checkAccessible(candidate, mode)) {
      return candidate
    }
  }
  return 'orca'
}

export function buildCliEnv(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): NodeJS.ProcessEnv {
  const delimiter = platform === process.platform ? path.delimiter : platform === 'win32' ? ';' : ':'
  const extraPaths: string[] =
    platform === 'darwin'
      ? [
          '/Applications/Orca.app/Contents/Resources/bin',
          '/opt/homebrew/bin',
          '/usr/local/bin',
          '/usr/bin',
          '/bin'
        ]
      : platform === 'win32'
        ? [
            ...(env.LOCALAPPDATA
              ? [path.win32.join(env.LOCALAPPDATA, 'Programs', 'Orca', 'resources', 'bin')]
              : []),
            ...(env.PROGRAMFILES
              ? [path.win32.join(env.PROGRAMFILES, 'Orca', 'resources', 'bin')]
              : [])
          ]
        : [path.join(homeDir, '.local', 'bin'), '/usr/local/bin', '/usr/bin', '/bin']

  const current = env.PATH || env.Path || ''
  const merged = Array.from(
    new Set([...extraPaths, ...current.split(delimiter).filter(Boolean)])
  ).join(delimiter)

  return platform === 'win32' && 'Path' in env && !('PATH' in env)
    ? { ...env, Path: merged, PATH: merged }
    : { ...env, PATH: merged }
}

export async function runOrcaJson<T>(
  args: string[],
  timeoutMs = 10_000,
  onError?: (msg: string) => void
): Promise<T | null> {
  const bin = resolveOrcaExecutable()
  const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)
  try {
    const { stdout } = await execFileAsync(bin, [...args, '--json'], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: buildCliEnv(),
      ...(isWinCmd ? { shell: true } : {})
    })
    const parsed = JSON.parse(stdout) as CliEnvelope<T>
    if (parsed && parsed.ok === false) {
      onError?.(
        `orca ${args.join(' ')} returned ok=false: ${parsed.error?.message || parsed.error?.code || 'unknown'}`
      )
      return null
    }
    return parsed?.result ?? null
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    onError?.(`orca (${bin}) ${args.join(' ')} failed: ${msg}`)
    return null
  }
}

const DOC_URL_PATTERNS: RegExp[] = [
  /atlassian\.net\/wiki\b/i,
  /confluence/i,
  /viewpage\.action/i,
  /\/wiki(?:\/|$)/i,
  /^https?:\/\/[^/]*wiki[^/]*\//i,
  /notion\.(?:so|site)\//i,
  /(?:feishu\.cn|larksuite\.com)\/(?:docx|wiki|docs|sheets|base)\//i,
  /docs\.google\.com\/(?:document|spreadsheets|presentation)\//i,
  /yuque\.com\//i,
  /shimo\.im\//i,
  /docs\.qq\.com\//i,
  /hackmd\.io\//i,
  /coda\.io\//i,
  /slite\.com\//i,
  /paper\.dropbox\.com\//i,
  /sharepoint\.com\//i,
  /\/docs\//i
]

const NON_DOC_URL_RE =
  /(?:\/browse\/[A-Z][A-Z0-9]{1,9}-\d+(?:$|[?#])|\/images\/icons\/|\.(?:png|jpe?g|gif|svg|webp|ico)(?:$|[?#]))/i

function cleanCandidateUrl(raw: string): string {
  return raw.trim().replace(/[)\]}>,.;:'"|]+$/g, '')
}

export function extractDocUrlFromText(text: string): string {
  if (!text) return ''
  const urlRe = /https?:\/\/[^\s<>"'`\]]+/gi
  let match: RegExpExecArray | null
  while ((match = urlRe.exec(text)) !== null) {
    const url = cleanCandidateUrl(match[0])
    if (!url || NON_DOC_URL_RE.test(url)) continue
    if (DOC_URL_PATTERNS.some((re) => re.test(url))) {
      return url
    }
  }
  return ''
}

function parseJiraTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || !value.trim()) return 0
  const normalized = value.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : 0
}

function flattenTextField(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  if (Array.isArray(value)) {
    return value.map((item) => flattenTextField(item)).filter(Boolean).join('\n')
  }
  const obj = value as Record<string, unknown>
  if (typeof obj.text === 'string') return obj.text
  if (Array.isArray(obj.content)) return flattenTextField(obj.content)
  return ''
}

export function normalizeJiraIssue(raw: unknown): JiraIssueSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const key = typeof item.key === 'string' ? item.key.trim().toUpperCase() : ''
  if (!key) return null

  const statusObj =
    item.status && typeof item.status === 'object'
      ? (item.status as Record<string, unknown>)
      : null
  const priorityObj =
    item.priority && typeof item.priority === 'object'
      ? (item.priority as Record<string, unknown>)
      : null
  const issueTypeObj =
    item.issueType && typeof item.issueType === 'object'
      ? (item.issueType as Record<string, unknown>)
      : null
  const projectObj =
    item.project && typeof item.project === 'object'
      ? (item.project as Record<string, unknown>)
      : null
  const assigneeObj =
    item.assignee && typeof item.assignee === 'object'
      ? (item.assignee as Record<string, unknown>)
      : null
  const reporterObj =
    item.reporter && typeof item.reporter === 'object'
      ? (item.reporter as Record<string, unknown>)
      : null

  const title = String(item.title || item.summary || key).trim()
  const description = flattenTextField(item.description).trim()
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  const statusName =
    typeof item.status === 'string'
      ? item.status.trim()
      : typeof statusObj?.name === 'string'
        ? statusObj.name.trim()
        : ''
  const statusCategoryKey =
    typeof statusObj?.categoryKey === 'string' ? statusObj.categoryKey.trim().toLowerCase() : ''
  const statusColorName =
    typeof statusObj?.colorName === 'string' && statusObj.colorName.trim()
      ? statusObj.colorName.trim()
      : undefined
  const priority =
    typeof item.priority === 'string'
      ? item.priority.trim()
      : typeof priorityObj?.name === 'string'
        ? priorityObj.name.trim()
        : ''
  const issueType =
    typeof item.issueType === 'string'
      ? item.issueType.trim()
      : typeof issueTypeObj?.name === 'string'
        ? issueTypeObj.name.trim()
        : ''
  const project =
    typeof item.project === 'string'
      ? item.project.trim()
      : typeof projectObj?.key === 'string'
        ? projectObj.key.trim()
        : typeof projectObj?.name === 'string'
          ? projectObj.name.trim()
          : key.split('-')[0] || ''
  const assignee =
    typeof item.assignee === 'string'
      ? item.assignee.trim()
      : typeof assigneeObj?.displayName === 'string'
        ? assigneeObj.displayName.trim()
        : typeof assigneeObj?.name === 'string'
          ? assigneeObj.name.trim()
          : ''
  const reporter =
    typeof item.reporter === 'string'
      ? item.reporter.trim()
      : typeof reporterObj?.displayName === 'string'
        ? reporterObj.displayName.trim()
        : typeof reporterObj?.name === 'string'
          ? reporterObj.name.trim()
          : ''
  const labels = Array.isArray(item.labels)
    ? item.labels.map((l) => String(l).trim()).filter(Boolean)
    : []

  return {
    id: String(item.id || key),
    key,
    title,
    description,
    url,
    project,
    issueType,
    statusName,
    statusCategoryKey,
    ...(statusColorName ? { statusColorName } : {}),
    priority,
    labels,
    assignee,
    reporter,
    extractedDocUrl: extractDocUrlFromText(description),
    updatedAt: parseJiraTimestamp(item.updatedAt)
  }
}

interface JiraConnectionResult {
  connected?: boolean
  activeSiteId?: string | null
  selectedSiteId?: string | null
  sites?: Array<{
    id?: string
    url?: string
    baseUrl?: string
    siteUrl?: string
    name?: string
  }>
}

interface CachedJiraSearch {
  jql: string
  fetchedAt: number
  connected: boolean
  siteUrl?: string
  issues: JiraIssueSummary[]
}

interface CachedJiraIssue {
  fetchedAt: number
  issue: JiraIssueSummary | null
}

let searchCache: CachedJiraSearch | null = null
const issueDetailCache = new Map<string, CachedJiraIssue>()

export function clearJiraCache(): void {
  searchCache = null
  issueDetailCache.clear()
}

function extractSiteUrl(conn: JiraConnectionResult | null, issues: JiraIssueSummary[]): string | undefined {
  const sites = Array.isArray(conn?.sites) ? conn.sites : []
  const preferredId = conn?.selectedSiteId || conn?.activeSiteId || ''
  const matched =
    (preferredId ? sites.find((s) => s.id === preferredId) : undefined) ?? sites[0]
  const rawUrl = matched?.url || matched?.baseUrl || matched?.siteUrl || ''
  if (rawUrl.trim()) {
    return rawUrl.trim().replace(/\/+$/, '')
  }
  const firstIssueUrl = issues.find((i) => i.url)?.url
  if (firstIssueUrl) {
    try {
      return new URL(firstIssueUrl).origin
    } catch {
      return undefined
    }
  }
  return undefined
}

async function fetchMissingKeys(
  missingKeys: string[],
  options: {
    force: boolean
    ttlMs: number
    runCli: OrcaCliRunner
    onError?: (msg: string) => void
  }
): Promise<JiraIssueSummary[]> {
  if (missingKeys.length === 0) return []
  const now = Date.now()
  const found: JiraIssueSummary[] = []
  const toFetch: string[] = []

  for (const key of missingKeys.slice(0, MAX_ONDEMAND_KEYS)) {
    const cached = !options.force ? issueDetailCache.get(key) : undefined
    if (cached && now - cached.fetchedAt < options.ttlMs) {
      if (cached.issue) found.push(cached.issue)
    } else {
      toFetch.push(key)
    }
  }

  let nextIdx = 0
  const runners = Math.min(ONDEMAND_CONCURRENCY, toFetch.length)
  await Promise.all(
    Array.from({ length: runners }, async () => {
      while (true) {
        const idx = nextIdx++
        if (idx >= toFetch.length) return
        const key = toFetch[idx]
        const raw = await options.runCli<unknown>(['jira', 'issue', key], 8_000, options.onError)
        const payload =
          raw && typeof raw === 'object' && 'issue' in (raw as Record<string, unknown>)
            ? (raw as Record<string, unknown>).issue
            : raw
        const normalized = normalizeJiraIssue(payload)
        issueDetailCache.set(key, { fetchedAt: Date.now(), issue: normalized })
        if (normalized) found.push(normalized)
      }
    })
  )

  return found
}

export interface FetchJiraOptions {
  enabled: boolean
  jql?: string
  extraKeys?: string[]
  force?: boolean
  ttlMs?: number
  locale?: UiLocale
  runCli?: OrcaCliRunner
  onError?: (msg: string) => void
}

export interface FetchJiraResult {
  connected: boolean
  siteUrl?: string
  issues: JiraIssueSummary[]
  warning?: string
}

export async function fetchJiraSnapshot(options: FetchJiraOptions): Promise<FetchJiraResult> {
  if (!options.enabled) {
    return { connected: false, issues: [] }
  }

  const runCli = options.runCli ?? runOrcaJson
  const ttlMs = options.ttlMs ?? JIRA_CACHE_TTL_MS
  const force = Boolean(options.force)
  const effectiveJql = options.jql?.trim() || DEFAULT_JIRA_JQL
  const now = Date.now()

  let connected = false
  let siteUrl: string | undefined
  let baseIssues: JiraIssueSummary[] = []
  let warning: string | undefined

  if (!force && searchCache && searchCache.jql === effectiveJql && now - searchCache.fetchedAt < ttlMs) {
    connected = searchCache.connected
    siteUrl = searchCache.siteUrl
    baseIssues = searchCache.issues
  } else {
    const conn = await runCli<JiraConnectionResult>(['jira', 'connection'], 8_000, options.onError)
    connected =
      typeof conn?.connected === 'boolean'
        ? conn.connected
        : Array.isArray(conn?.sites) && conn.sites.length > 0

    if (!connected) {
      searchCache = {
        jql: effectiveJql,
        fetchedAt: Date.now(),
        connected: false,
        issues: []
      }
      return { connected: false, issues: [] }
    }

    const searchRes = await runCli<unknown>(
      ['jira', 'search', effectiveJql, '--limit', '100'],
      15_000,
      options.onError
    )

    if (searchRes === null) {
      siteUrl = extractSiteUrl(conn, searchCache?.issues ?? [])
      return {
        connected: true,
        ...(siteUrl ? { siteUrl } : {}),
        issues: searchCache?.issues ?? [],
        warning: t(options.locale ?? 'en', 'worker.jiraQueryFailed')
      }
    }

    const rawItems = Array.isArray(searchRes)
      ? searchRes
      : Array.isArray((searchRes as Record<string, unknown>)?.issues)
        ? ((searchRes as Record<string, unknown>).issues as unknown[])
        : Array.isArray((searchRes as Record<string, unknown>)?.items)
          ? ((searchRes as Record<string, unknown>).items as unknown[])
          : []

    const byKey = new Map<string, JiraIssueSummary>()
    for (const raw of rawItems) {
      const normalized = normalizeJiraIssue(raw)
      if (normalized && !byKey.has(normalized.key)) {
        byKey.set(normalized.key, normalized)
      }
    }

    baseIssues = Array.from(byKey.values())
    siteUrl = extractSiteUrl(conn, baseIssues)
    searchCache = {
      jql: effectiveJql,
      fetchedAt: Date.now(),
      connected: true,
      ...(siteUrl ? { siteUrl } : {}),
      issues: baseIssues
    }
  }

  if (!connected) {
    return { connected: false, issues: [] }
  }

  const extraKeys = Array.from(
    new Set(
      (options.extraKeys ?? [])
        .map((k) => k.trim().toUpperCase())
        .filter((k) => STRICT_JIRA_KEY_RE.test(k))
    )
  )
  const existingKeys = new Set(baseIssues.map((i) => i.key))
  const missingKeys = extraKeys.filter((k) => !existingKeys.has(k))

  if (missingKeys.length === 0) {
    return {
      connected: true,
      ...(siteUrl ? { siteUrl } : {}),
      issues: baseIssues,
      ...(warning ? { warning } : {})
    }
  }

  const fetchedMissing = await fetchMissingKeys(missingKeys, {
    force,
    ttlMs,
    runCli,
    onError: options.onError
  })

  const mergedIssues = [...baseIssues, ...fetchedMissing]
  const resolvedSiteUrl = siteUrl ?? extractSiteUrl(null, mergedIssues)
  return {
    connected: true,
    ...(resolvedSiteUrl ? { siteUrl: resolvedSiteUrl } : {}),
    issues: mergedIssues,
    ...(warning ? { warning } : {})
  }
}

export async function fetchMissingJiraIssues(
  keys: string[],
  existingIssues: JiraIssueSummary[],
  options?: {
    force?: boolean
    ttlMs?: number
    runCli?: OrcaCliRunner
    onError?: (msg: string) => void
  }
): Promise<JiraIssueSummary[]> {
  const existingKeys = new Set(existingIssues.map((i) => i.key))
  const missing = Array.from(
    new Set(
      keys
        .map((k) => k.trim().toUpperCase())
        .filter((k) => STRICT_JIRA_KEY_RE.test(k) && !existingKeys.has(k))
    )
  )
  if (missing.length === 0) return []
  return fetchMissingKeys(missing, {
    force: Boolean(options?.force),
    ttlMs: options?.ttlMs ?? JIRA_CACHE_TTL_MS,
    runCli: options?.runCli ?? runOrcaJson,
    onError: options?.onError
  })
}
