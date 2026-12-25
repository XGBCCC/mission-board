import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  aggregateBoard,
  buildResumePrompt,
  DEFAULT_REPO_CONVENTIONS,
  deriveMissionKeyForWorktree,
  isMainAgentSession,
  renderBranchTemplate
} from './aggregator'
import {
  buildCliEnv,
  clearJiraCache,
  extractDocUrlFromText,
  extractJiraKey,
  fetchJiraSnapshot,
  normalizeJiraIssue,
  resolveOrcaExecutable
} from './jira'
import {
  clearNotesCache,
  deleteMissionNote,
  ensureMissionNoteFile,
  parseFrontmatter,
  resolveNotesDir,
  resolveSafeNotePath,
  saveMissionNote,
  scanMissionNotes,
  toSafeNoteFileName
} from './notes'
import { MESSAGES } from './i18n'
import { buildNewSessionContextPrompt, buildPromptPreview } from './prompts'
import type { BoardSnapshot, JiraIssueSummary, MissionNote, MissionWorktree } from './protocol'
import * as main from './worker'

function makeJiraIssue(overrides: Partial<JiraIssueSummary> & { key: string }): JiraIssueSummary {
  return {
    id: overrides.id ?? overrides.key,
    key: overrides.key,
    title: overrides.title ?? `Task ${overrides.key}`,
    description: overrides.description ?? '',
    url: overrides.url ?? `https://jira.example.com/browse/${overrides.key}`,
    project: overrides.project ?? overrides.key.split('-')[0],
    issueType: overrides.issueType ?? 'Story',
    statusName: overrides.statusName ?? 'In Progress',
    statusCategoryKey: overrides.statusCategoryKey ?? 'indeterminate',
    priority: overrides.priority ?? 'P2',
    labels: overrides.labels ?? [],
    assignee: overrides.assignee ?? 'Alex',
    reporter: overrides.reporter ?? 'Sam',
    extractedDocUrl: overrides.extractedDocUrl ?? '',
    updatedAt: overrides.updatedAt ?? 2000
  }
}

test('extracts Jira keys, normalizes issues, extracts doc URLs, and validates cross-platform CLI helpers', () => {
  assert.equal(extractJiraKey('dev/demo-101-auth-flow'), 'DEMO-101')
  assert.equal(extractJiraKey('ENG-4200 Checkout banner update'), 'ENG-4200')
  assert.equal(extractJiraKey('feat/e2e-login-testid'), null)

  assert.equal(
    extractDocUrlFromText(
      'See https://jira.example.com/browse/DEMO-101 and icon https://jira.example.com/images/icons/p2.svg and spec [PRD](https://docs.example.com/wiki/spaces/ENG/pages/12345).'
    ),
    'https://docs.example.com/wiki/spaces/ENG/pages/12345'
  )
  assert.equal(
    extractDocUrlFromText('Design doc: https://www.notion.so/team/Auth-Spec-abcdef123456'),
    'https://www.notion.so/team/Auth-Spec-abcdef123456'
  )
  assert.equal(
    extractDocUrlFromText('Spec: https://docs.google.com/document/d/abc123/edit'),
    'https://docs.google.com/document/d/abc123/edit'
  )
  assert.equal(extractDocUrlFromText('Only Jira link https://jira.example.com/browse/DEMO-101'), '')

  const normalized = normalizeJiraIssue({
    id: '10001',
    key: 'demo-101',
    title: 'Checkout redesign',
    description: 'PRD: https://acme.feishu.cn/docx/abc123xyz',
    url: 'https://jira.example.com/browse/DEMO-101',
    project: 'DEMO',
    issueType: 'Story',
    status: { id: '3', name: 'In Progress', categoryKey: 'indeterminate', colorName: 'inprogress' },
    priority: { id: '2', name: 'High' },
    labels: ['frontend', 'q4'],
    assignee: { displayName: 'Alex' },
    reporter: { displayName: 'Sam' },
    updatedAt: '2026-12-23T14:31:02.000+0800'
  })
  assert.ok(normalized)
  assert.equal(normalized.key, 'DEMO-101')
  assert.equal(normalized.statusName, 'In Progress')
  assert.equal(normalized.statusCategoryKey, 'indeterminate')
  assert.equal(normalized.priority, 'High')
  assert.equal(normalized.extractedDocUrl, 'https://acme.feishu.cn/docx/abc123xyz')
  assert.ok(normalized.updatedAt > 0)

  // Cross-platform CLI resolution & PATH delimiter handling
  assert.equal(
    resolveOrcaExecutable('linux', { ORCA_CLI_COMMAND: '/custom/bin/orca' }, () => false),
    '/custom/bin/orca'
  )
  assert.equal(
    resolveOrcaExecutable(
      'win32',
      { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
      (candidate) => candidate.endsWith('orca.exe')
    ),
    'C:\\Users\\dev\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe'
  )
  assert.equal(
    resolveOrcaExecutable('linux', {}, () => false),
    'orca'
  )

  const winEnv = buildCliEnv(
    'win32',
    { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', PATH: 'C:\\Windows\\System32;C:\\Tools' },
    'C:\\Users\\dev'
  )
  assert.ok(
    winEnv.PATH?.includes('C:\\Users\\dev\\AppData\\Local\\Programs\\Orca\\resources\\bin;C:\\Windows\\System32;C:\\Tools')
  )

  const linuxEnv = buildCliEnv('linux', { PATH: '/usr/bin:/custom/bin' }, '/home/dev')
  assert.ok(linuxEnv.PATH?.includes('/home/dev/.local/bin:/usr/local/bin:/usr/bin'))
  assert.equal(linuxEnv.PATH?.includes(';'), false)
})

test('fetchJiraSnapshot caches JQL results, bypasses on force, fetches missing keys on-demand, and degrades cleanly', async () => {
  clearJiraCache()

  // 1) Disabled Jira -> zero CLI calls and zero warnings
  let calls: string[][] = []
  const disabled = await fetchJiraSnapshot({
    enabled: false,
    runCli: async (args) => {
      calls.push(args)
      return null
    }
  })
  assert.equal(disabled.connected, false)
  assert.equal(disabled.issues.length, 0)
  assert.equal(disabled.warning, undefined)
  assert.equal(calls.length, 0)

  // 2) Disconnected Jira -> pure Orca mode with zero warnings
  const disconnected = await fetchJiraSnapshot({
    enabled: true,
    runCli: async (args) => {
      calls.push(args)
      if (args[0] === 'jira' && args[1] === 'connection') {
        return { connected: false, sites: [] } as any
      }
      return null
    }
  })
  assert.equal(disconnected.connected, false)
  assert.equal(disconnected.warning, undefined)
  assert.equal(calls.length, 1)

  // 3) Connected Jira -> JQL search + TTL cache reuse + on-demand missing issue fetch + force bypass
  clearJiraCache()
  calls = []
  const mockCli = async <T,>(args: string[]): Promise<T | null> => {
    calls.push(args)
    if (args[0] === 'jira' && args[1] === 'connection') {
      return {
        connected: true,
        activeSiteId: 'site-1',
        sites: [{ id: 'site-1', url: 'https://jira.example.com/' }]
      } as T
    }
    if (args[0] === 'jira' && args[1] === 'search') {
      return [
        {
          id: '101',
          key: 'DEMO-101',
          title: 'Primary task',
          description: '',
          url: 'https://jira.example.com/browse/DEMO-101',
          status: { name: 'In Progress', categoryKey: 'indeterminate' },
          priority: { name: 'P2' },
          updatedAt: '2026-12-23T10:00:00.000Z'
        }
      ] as T
    }
    if (args[0] === 'jira' && args[1] === 'issue' && args[2] === 'DEMO-202') {
      return {
        id: '202',
        key: 'DEMO-202',
        title: 'Worktree-linked issue outside JQL',
        description: 'Doc: https://wiki.example.com/pages/viewpage.action?pageId=99',
        url: 'https://jira.example.com/browse/DEMO-202',
        status: { name: 'In Review', categoryKey: 'indeterminate' },
        priority: { name: 'P1' },
        updatedAt: '2026-12-23T11:00:00.000Z'
      } as T
    }
    return null
  }

  const first = await fetchJiraSnapshot({
    enabled: true,
    extraKeys: ['DEMO-101', 'DEMO-202'],
    runCli: mockCli
  })
  assert.equal(first.connected, true)
  assert.equal(first.siteUrl, 'https://jira.example.com')
  assert.equal(first.issues.length, 2)
  assert.equal(
    first.issues.find((i) => i.key === 'DEMO-202')?.extractedDocUrl,
    'https://wiki.example.com/pages/viewpage.action?pageId=99'
  )
  assert.equal(calls.length, 3) // connection + search + issue DEMO-202

  // Second call within TTL reuses both search cache and on-demand issue cache (0 new CLI calls)
  const second = await fetchJiraSnapshot({
    enabled: true,
    extraKeys: ['DEMO-202'],
    runCli: mockCli
  })
  assert.equal(second.issues.length, 2)
  assert.equal(calls.length, 3)

  // Force refresh bypasses TTL cache
  const forced = await fetchJiraSnapshot({
    enabled: true,
    extraKeys: ['DEMO-202'],
    force: true,
    runCli: mockCli
  })
  assert.equal(forced.issues.length, 2)
  assert.equal(calls.length, 6)

  clearJiraCache()
})

test('local Markdown notes support lazy creation, prompt round-trips, caching, safe deletion, and path traversal protection', async () => {
  // Path resolution & traversal checks
  assert.equal(resolveNotesDir('', '/home/alice'), path.join('/home/alice', '.mission-board', 'notes'))
  assert.equal(resolveNotesDir('~/my-notes', '/home/alice'), path.join('/home/alice', 'my-notes'))
  assert.equal(toSafeNoteFileName('DEMO-101'), 'DEMO-101.md')
  assert.equal(toSafeNoteFileName('WT:web-app/feat/login'), 'WT_web-app_feat_login.md')
  assert.equal(toSafeNoteFileName('../../etc/passwd'), '')
  assert.equal(resolveSafeNotePath('/tmp/notes', '../escape.md'), null)
  assert.equal(resolveSafeNotePath('/tmp/notes', '.hidden.md'), null)
  assert.equal(resolveSafeNotePath('/tmp/notes', 'nested/DEMO-101.md'), null)

  const fmNoTrail = parseFrontmatter('---\nkey: DEMO-901\ndocUrl: "https://docs.example.com/a:b"\n---')
  assert.equal(fmNoTrail.fields.key, 'DEMO-901')
  assert.equal(fmNoTrail.fields.docUrl, 'https://docs.example.com/a:b')

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-notes-test-'))
  const notesDir = path.join(tmpDir, 'notes')
  try {
    clearNotesCache()

    // Non-existent notesDir scans cleanly with zero warning
    const emptyScan = await scanMissionNotes(notesDir)
    assert.equal(emptyScan.notes.length, 0)
    assert.equal(emptyScan.warning, undefined)

    // Lazy creation: saving empty content does NOT create directory or file
    const emptySave = await saveMissionNote(notesDir, {
      missionKey: 'DEMO-101',
      docUrl: '   ',
      notes: '  ',
      promptBlocks: [{ title: 'Empty', content: '   ' }]
    })
    assert.equal(emptySave.ok, true)
    assert.equal(emptySave.deleted, false)
    assert.equal(emptySave.note, null)
    await assert.rejects(() => fs.access(notesDir))

    // Save note with docUrl, notes body, and prompt block containing triple backticks
    const codePrompt = 'Inspect auth handler:\n```ts\nexport const ok = true\n```'
    const saved = await saveMissionNote(notesDir, {
      missionKey: 'DEMO-101',
      docUrl: 'https://docs.example.com/prd/demo-101',
      notes: 'UI layout done.\nWaiting for API pagination field.',
      promptBlocks: [
        { title: 'Verify Auth', content: codePrompt },
        { content: 'Run integration tests and summarize failures.' }
      ]
    })
    assert.equal(saved.ok, true)
    assert.ok(saved.filePath?.endsWith('DEMO-101.md'))
    assert.equal(saved.note?.promptBlocks.length, 2)
    assert.equal(saved.note?.promptBlocks[0].title, 'Verify Auth')
    assert.equal(saved.note?.promptBlocks[0].preview, buildPromptPreview(codePrompt))

    // Scan reads back exact content (round-trip with nested triple backticks)
    clearNotesCache()
    const scanned = await scanMissionNotes(notesDir)
    assert.equal(scanned.notes.length, 1)
    assert.equal(scanned.notes[0].key, 'DEMO-101')
    assert.equal(scanned.notes[0].docUrl, 'https://docs.example.com/prd/demo-101')
    assert.equal(scanned.notes[0].notes, 'UI layout done.\nWaiting for API pagination field.')
    assert.equal(scanned.notes[0].promptBlocks.length, 2)
    assert.equal(scanned.notes[0].promptBlocks[0].title, 'Verify Auth')
    assert.equal(scanned.notes[0].promptBlocks[0].content, codePrompt)
    assert.equal(scanned.notes[0].promptBlocks[1].content, 'Run integration tests and summarize failures.')

    // Path traversal rejection on save and delete
    const badSave = await saveMissionNote(notesDir, {
      missionKey: '../outside',
      notes: 'hack',
      promptBlocks: []
    })
    assert.equal(badSave.ok, false)

    const outsideFile = path.join(tmpDir, 'outside.md')
    await fs.writeFile(outsideFile, 'keep me\n', 'utf8')
    const symlinkPath = path.join(notesDir, 'DEMO-999.md')
    await fs.symlink(outsideFile, symlinkPath)
    const saveSymlink = await saveMissionNote(notesDir, {
      missionKey: 'DEMO-999',
      notes: 'attempted overwrite',
      promptBlocks: []
    })
    assert.equal(saveSymlink.ok, false)
    assert.equal(await fs.readFile(outsideFile, 'utf8'), 'keep me\n')
    const delSymlink = await deleteMissionNote(notesDir, 'DEMO-999')
    assert.equal(delSymlink.deleted, false)
    await fs.access(outsideFile)

    // Clearing all fields deletes the existing note file cleanly
    const cleared = await saveMissionNote(notesDir, {
      missionKey: 'DEMO-101',
      docUrl: '',
      notes: '',
      promptBlocks: []
    })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.deleted, true)
    await assert.rejects(() => fs.access(path.join(notesDir, 'DEMO-101.md')))

    // ensureMissionNoteFile respects createIfMissing
    const missing = await ensureMissionNoteFile(notesDir, 'DEMO-102', false, 'New Spec')
    assert.equal(missing.ok, false)
    assert.equal(missing.exists, false)
    const created = await ensureMissionNoteFile(notesDir, 'DEMO-102', true, 'New Spec')
    assert.equal(created.ok, true)
    assert.equal(created.exists, true)
    await fs.access(path.join(notesDir, 'DEMO-102.md'))

    const deleted = await deleteMissionNote(notesDir, 'DEMO-102')
    assert.equal(deleted.deleted, true)
    await assert.rejects(() => fs.access(path.join(notesDir, 'DEMO-102.md')))
  } finally {
    clearNotesCache()
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('aggregator has zero private defaults, routes columns by Jira categoryKey + keywords, and groups multi-repo worktrees', () => {
  assert.deepEqual(DEFAULT_REPO_CONVENTIONS, [])

  const orphanDerived = deriveMissionKeyForWorktree(
    {
      id: 'r1::/wt/e2e',
      repoId: 'r1',
      repoName: 'web-app',
      path: '/wt/e2e',
      branch: 'feat/e2e-checkout',
      displayName: 'e2e-checkout',
      isMainWorktree: false,
      workspaceStatus: 'in-progress',
      comment: '',
      parentWorktreeId: null,
      childWorktreeIds: [],
      jiraKeys: [],
      lastActivityAt: 100
    },
    new Map()
  )
  assert.equal(orphanDerived.source, 'orphan')
  assert.equal(orphanDerived.key, 'WT:web-app/e2e-checkout')

  const worktrees: MissionWorktree[] = [
    {
      id: 'r1::/wt/web',
      repoId: 'r1',
      repoName: 'web-app',
      path: '/wt/web',
      branch: 'DEMO-101',
      displayName: 'DEMO-101',
      isMainWorktree: false,
      workspaceStatus: 'in-progress',
      comment: '',
      parentWorktreeId: null,
      childWorktreeIds: [],
      jiraKeys: ['DEMO-101'],
      lastActivityAt: 100
    },
    {
      id: 'r2::/wt/mobile',
      repoId: 'r2',
      repoName: 'mobile-app',
      path: '/wt/mobile',
      branch: 'DEMO-101',
      displayName: 'DEMO-101',
      isMainWorktree: false,
      workspaceStatus: 'in-progress',
      comment: '',
      parentWorktreeId: null,
      childWorktreeIds: [],
      jiraKeys: [],
      lastActivityAt: 200
    },
    {
      id: 'r2::/wt/zombie',
      repoId: 'r2',
      repoName: 'mobile-app',
      path: '/wt/zombie',
      branch: 'DEMO-102',
      displayName: 'legacy-refactor',
      isMainWorktree: false,
      workspaceStatus: 'in-progress',
      comment: '',
      parentWorktreeId: null,
      childWorktreeIds: [],
      jiraKeys: [],
      lastActivityAt: 50
    },
    {
      id: 'r3::/wt/main',
      repoId: 'r3',
      repoName: 'idle-repo',
      path: '/wt/main',
      branch: 'main',
      displayName: 'main',
      isMainWorktree: true,
      workspaceStatus: 'in-progress',
      comment: '',
      parentWorktreeId: null,
      childWorktreeIds: [],
      jiraKeys: [],
      lastActivityAt: 10
    }
  ]

  const jiraIssues: JiraIssueSummary[] = [
    makeJiraIssue({
      key: 'DEMO-101',
      title: 'Notification center',
      statusName: 'To Do',
      statusCategoryKey: 'new',
      extractedDocUrl: 'https://wiki.example.com/auto-doc',
      updatedAt: 600
    }),
    makeJiraIssue({
      key: 'DEMO-102',
      title: 'Old checkout cleanup',
      statusName: 'Done',
      statusCategoryKey: 'done',
      updatedAt: 500
    }),
    makeJiraIssue({
      key: 'DEMO-103',
      title: 'Backlog item',
      statusName: 'Open',
      statusCategoryKey: 'new',
      updatedAt: 400
    }),
    makeJiraIssue({
      key: 'DEMO-104',
      title: 'QA verification',
      statusName: 'In Review',
      statusCategoryKey: 'indeterminate',
      updatedAt: 450
    }),
    makeJiraIssue({
      key: 'DEMO-105',
      title: 'Chinese QA verification',
      statusName: '待验证',
      statusCategoryKey: 'indeterminate',
      updatedAt: 460
    }),
    makeJiraIssue({
      key: 'DEMO-106',
      title: 'Cancelled task',
      statusName: 'Won\'t Do',
      statusCategoryKey: 'done',
      updatedAt: 300
    }),
    makeJiraIssue({
      key: 'DEMO-107',
      title: 'Closed Chinese defect',
      statusName: '已关闭',
      statusCategoryKey: 'done',
      updatedAt: 310
    })
  ]

  const localNotes: MissionNote[] = [
    {
      key: 'DEMO-101',
      fileName: 'DEMO-101.md',
      filePath: '/notes/DEMO-101.md',
      docUrl: 'https://docs.example.com/custom-prd',
      notes: 'Custom local note',
      promptBlocks: [{ id: 'p1', preview: 'Check API', content: 'Check API contract' }],
      updatedAt: 700
    }
  ]

  const snap = aggregateBoard({
    worktrees,
    agents: [],
    runs: [],
    jiraIssues,
    localNotes,
    repos: [],
    metas: {},
    conventions: DEFAULT_REPO_CONVENTIONS,
    showMainWorktrees: false,
    availableAgents: ['codex', 'claude'],
    diagnostics: {
      orcaCliAvailable: true,
      jiraEnabled: true,
      jiraConnected: true,
      jiraIssueCount: jiraIssues.length,
      localNoteCount: localNotes.length,
      notesDir: '/notes',
      hasFolderWorkspace: true,
      warnings: []
    }
  })

  // Quiet main worktree and 0-worktree closed/abandoned issues are excluded from active columns
  assert.equal(snap.missions.length, 5)

  const active = snap.missions.find((m) => m.key === 'DEMO-101')
  assert.ok(active)
  assert.equal(active.worktrees.length, 2)
  assert.equal(active.column, 'doing')
  // Local custom docUrl takes precedence over auto-extracted Jira URL
  assert.equal(active.docUrl, 'https://docs.example.com/custom-prd')
  assert.equal(active.hasLocalNote, true)

  const zombie = snap.missions.find((m) => m.key === 'DEMO-102')
  assert.ok(zombie)
  assert.equal(zombie.column, 'cleanup')
  assert.equal(zombie.isZombie, true)

  assert.equal(snap.missions.find((m) => m.key === 'DEMO-103')?.column, 'todo')
  assert.equal(snap.missions.find((m) => m.key === 'DEMO-104')?.column, 'testing')
  assert.equal(snap.missions.find((m) => m.key === 'DEMO-105')?.column, 'testing')

  assert.equal(snap.missions.find((m) => m.key === 'DEMO-106'), undefined)
  assert.equal(snap.missions.find((m) => m.key === 'DEMO-107'), undefined)
  assert.equal(snap.closedIssues?.some((i) => i.key === 'DEMO-106'), true)
  assert.equal(snap.closedIssues?.some((i) => i.key === 'DEMO-107'), true)
  assert.deepEqual(snap.availableAgents, ['codex', 'claude'])
})

test('renders repo branch templates, resume prompt, and minimal new-session context prompt', () => {
  assert.equal(renderBranchTemplate('dev/{KEY}', 'demo-101'), 'dev/DEMO-101')
  assert.equal(renderBranchTemplate('feat/{slug}', 'Auth Flow'), 'feat/auth-flow')

  const cardInput = {
    key: 'DEMO-101',
    title: 'Auth refactor',
    source: 'jira' as const,
    column: 'waiting' as const,
    priority: '',
    jiraUrl: '',
    docUrl: '',
    issueStatus: 'In Progress',
    issueStatusCategory: 'indeterminate',
    issueType: 'Story',
    issueDescription: '',
    hasLocalNote: true,
    notes: 'UI done, pending OAuth endpoint',
    promptBlocks: [],
    worktrees: [],
    agents: [],
    runs: [],
    handoff: {
      summary: 'Frontend form complete',
      blockedBy: 'Auth API deployment',
      mocked: '6 mock user profiles',
      nextStep: 'Switch to real endpoint',
      updatedAt: 100
    },
    isZombie: false,
    zombieReason: '',
    jiraClosedWorkPending: false,
    shippedMarked: false,
    allWorktreesMerged: false,
    hasDirtyWorktree: false,
    activeAgentCount: 0,
    waitingAgentCount: 0,
    unreadDoneAgentCount: 0,
    openDoneAgentCount: 0,
    openAgentCount: 0,
    mainSessionCount: 0,
    latestMainSessionAt: 0,
    latestProgress: '',
    updatedAt: 100
  }

  const promptEn = buildResumePrompt(cardInput, 'API is live on staging', 'en')
  assert.ok(promptEn.includes('[Mission Resume: DEMO-101]'))
  assert.ok(promptEn.includes('do not blindly trust old snapshots'))
  assert.ok(promptEn.includes('6 mock user profiles'))
  assert.ok(promptEn.includes('UI done, pending OAuth endpoint'))
  assert.ok(promptEn.includes('API is live on staging'))
  assert.equal(/[\u4e00-\u9fff]/.test(promptEn), false)

  const promptZh = buildResumePrompt(cardInput, 'API is live on staging', 'zh')
  assert.ok(promptZh.includes('【任务唤醒：DEMO-101】'))
  assert.ok(promptZh.includes('不盲信旧快照'))
  assert.ok(promptZh.includes('6 mock user profiles'))
  assert.ok(promptZh.includes('UI done, pending OAuth endpoint'))
  assert.ok(promptZh.includes('API is live on staging'))

  const sampleContextCard = {
    key: 'DEMO-101',
    title: 'Notification center',
    worktrees: [
      {
        id: 'r1::/wt/1',
        repoId: 'r1',
        repoName: 'web-app',
        path: '/wt/1',
        branch: 'DEMO-101',
        displayName: 'DEMO-101',
        isMainWorktree: false,
        workspaceStatus: 'in-progress',
        comment: '',
        parentWorktreeId: null,
        childWorktreeIds: [],
        jiraKeys: ['DEMO-101'],
        lastActivityAt: 100
      }
    ]
  }

  assert.equal(
    buildNewSessionContextPrompt(sampleContextCard, 'en'),
    [
      '[Mission Context: DEMO-101] Notification center',
      '',
      'Linked worktrees:',
      '- web-app | branch: DEMO-101 | path: /wt/1'
    ].join('\n')
  )
  assert.equal(
    buildNewSessionContextPrompt(sampleContextCard, 'zh'),
    [
      '【任务背景：DEMO-101】Notification center',
      '',
      '关联工作区：',
      '- web-app | branch: DEMO-101 | path: /wt/1'
    ].join('\n')
  )
})

test('distinguishes main sessions from worker sub-sessions and protects unmerged branches when Jira closes early', () => {
  assert.equal(isMainAgentSession('DEMO-101 Notification center'), true)
  assert.equal(isMainAgentSession('worker-task_18d2845ea7bb'), false)
  assert.equal(isMainAgentSession('dispatch_abc123'), false)

  const makeWt = (
    id: string,
    branch: string,
    gitState: NonNullable<MissionWorktree['gitState']>,
    workspaceStatus = 'in-progress'
  ): MissionWorktree => ({
    id,
    repoId: 'r1',
    repoName: 'web-app',
    path: `/wt/${branch}`,
    branch,
    displayName: branch,
    isMainWorktree: false,
    workspaceStatus,
    comment: '',
    parentWorktreeId: null,
    childWorktreeIds: [],
    jiraKeys: [branch],
    lastActivityAt: 1000,
    gitState
  })

  const snap = aggregateBoard({
    worktrees: [
      makeWt('wt-unmerged', 'DEMO-501', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: null,
        mergedToDevelop: false,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }),
      makeWt('wt-dev', 'DEMO-502', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: null,
        mergedToDevelop: true,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }),
      makeWt('wt-fresh', 'DEMO-503', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: null,
        mergedToDevelop: false,
        noOwnCommitsBaseRef: 'main',
        behindMainCount: 0,
        hasUpstream: false,
        checked: true
      }),
      makeWt('wt-shipped', 'DEMO-504', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: 'main',
        mergedToDevelop: true,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }),
      makeWt('wt-dirty', 'DEMO-505', {
        dirtyCount: 2,
        unpushedCount: 0,
        mergedToMainRef: 'main',
        mergedToDevelop: false,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }),
      makeWt('wt-abandoned', 'DEMO-506', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: null,
        mergedToDevelop: false,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }),
      makeWt('wt-override', 'DEMO-507', {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: 'main',
        mergedToDevelop: false,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      })
    ],
    agents: [],
    runs: [],
    jiraIssues: [
      makeJiraIssue({ key: 'DEMO-501', statusName: 'Done', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-502', statusName: 'Completed', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-503', statusName: 'Done', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-504', statusName: 'Released', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-505', statusName: 'Done', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-506', statusName: 'Cancelled', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-507', statusName: 'Done', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-508', statusName: 'Done', statusCategoryKey: 'done' }),
      makeJiraIssue({ key: 'DEMO-509', statusName: 'Done', statusCategoryKey: 'done' })
    ],
    localNotes: [],
    repos: [],
    metas: {
      'DEMO-507': { key: 'DEMO-507', columnOverride: 'waiting', updatedAt: 3000 },
      'DEMO-509': { key: 'DEMO-509', columnOverride: 'todo', updatedAt: 3000 }
    },
    conventions: DEFAULT_REPO_CONVENTIONS,
    showMainWorktrees: false,
    diagnostics: {
      orcaCliAvailable: true,
      jiraEnabled: true,
      jiraConnected: true,
      jiraIssueCount: 9,
      localNoteCount: 0,
      notesDir: '/notes',
      hasFolderWorkspace: true,
      warnings: []
    }
  })

  const byKey = (k: string) => snap.missions.find((m) => m.key === k)

  assert.equal(byKey('DEMO-501')?.column, 'doing')
  assert.equal(byKey('DEMO-501')?.jiraClosedWorkPending, true)

  assert.equal(byKey('DEMO-502')?.column, 'testing')
  assert.equal(byKey('DEMO-502')?.jiraClosedWorkPending, true)

  assert.equal(byKey('DEMO-503')?.column, 'doing')
  assert.equal(byKey('DEMO-503')?.jiraClosedWorkPending, true)

  assert.equal(byKey('DEMO-504')?.column, 'cleanup')
  assert.equal(byKey('DEMO-504')?.isZombie, true)
  assert.equal(byKey('DEMO-504')?.jiraClosedWorkPending, false)

  assert.equal(byKey('DEMO-505')?.column, 'doing')
  assert.equal(byKey('DEMO-505')?.jiraClosedWorkPending, true)

  assert.equal(byKey('DEMO-506')?.column, 'cleanup')
  assert.equal(byKey('DEMO-506')?.isZombie, true)
  assert.equal(byKey('DEMO-506')?.jiraClosedWorkPending, false)

  assert.equal(byKey('DEMO-507')?.column, 'waiting')
  assert.equal(byKey('DEMO-507')?.jiraClosedWorkPending, true)

  assert.equal(byKey('DEMO-508'), undefined)
  assert.equal(snap.closedIssues?.some((n) => n.key === 'DEMO-508'), true)

  assert.equal(byKey('DEMO-509')?.column, 'todo')
  assert.equal(snap.closedIssues?.some((n) => n.key === 'DEMO-509'), false)
})

test('hides shipped missions with zero worktrees from active columns while keeping them in closedIssues', () => {
  const snap = aggregateBoard({
    worktrees: [],
    agents: [],
    runs: [],
    jiraIssues: [
      makeJiraIssue({ key: 'DEMO-601', title: 'Shipped issue', statusName: 'In Progress', statusCategoryKey: 'indeterminate' })
    ],
    localNotes: [],
    repos: [],
    metas: {
      'DEMO-601': { key: 'DEMO-601', shippedMarked: true, shippedAt: 4100, updatedAt: 4100 },
      'CAMP-SHIPPED': { key: 'CAMP-SHIPPED', title: 'Shipped campaign', isCustomCampaign: true, shippedMarked: true, shippedAt: 4200, updatedAt: 4200 },
      'CAMP-ACTIVE': { key: 'CAMP-ACTIVE', title: 'Active campaign', isCustomCampaign: true, shippedMarked: false, updatedAt: 4300 }
    },
    conventions: DEFAULT_REPO_CONVENTIONS,
    showMainWorktrees: false,
    diagnostics: {
      orcaCliAvailable: true,
      jiraEnabled: true,
      jiraConnected: true,
      jiraIssueCount: 1,
      localNoteCount: 0,
      notesDir: '/notes',
      hasFolderWorkspace: true,
      warnings: []
    }
  })

  assert.equal(snap.missions.find((m) => m.key === 'DEMO-601'), undefined)
  assert.equal(snap.missions.find((m) => m.key === 'CAMP-SHIPPED'), undefined)
  assert.equal(snap.missions.find((m) => m.key === 'CAMP-ACTIVE')?.column, 'todo')
  assert.equal(snap.closedIssues?.some((c) => c.key === 'DEMO-601'), true)
  assert.equal(snap.closedIssues?.some((c) => c.key === 'CAMP-SHIPPED'), true)
})

test('cleanup guard is strictly fail-closed on missing worktree, failed git check, dirty/unpushed, develop-only, and main worktree', async () => {
  assert.equal(main.evaluateWorktreeCleanupGuard(null, null).allowed, false)

  assert.equal(
    main.evaluateWorktreeCleanupGuard(
      { isMainWorktree: true, path: '/tmp/repo' },
      {
        dirtyCount: 0,
        unpushedCount: 0,
        mergedToMainRef: 'main',
        mergedToDevelop: false,
        noOwnCommitsBaseRef: null,
        behindMainCount: 0,
        hasUpstream: true,
        checked: true
      }
    ).allowed,
    false
  )

  const unchecked = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    {
      dirtyCount: 0,
      unpushedCount: 0,
      mergedToMainRef: null,
      mergedToDevelop: false,
      noOwnCommitsBaseRef: null,
      behindMainCount: 0,
      hasUpstream: false,
      checked: false
    }
  )
  assert.equal(unchecked.allowed, false)
  if (!unchecked.allowed) assert.equal(unchecked.reason, 'git_check_failed')

  const unpushed = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    {
      dirtyCount: 0,
      unpushedCount: 2,
      mergedToMainRef: 'main',
      mergedToDevelop: false,
      noOwnCommitsBaseRef: null,
      behindMainCount: 0,
      hasUpstream: true,
      checked: true
    }
  )
  assert.equal(unpushed.allowed, false)
  if (!unpushed.allowed) assert.equal(unpushed.reason, 'unpushed')

  const devOnly = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    {
      dirtyCount: 0,
      unpushedCount: 0,
      mergedToMainRef: null,
      mergedToDevelop: true,
      noOwnCommitsBaseRef: null,
      behindMainCount: 0,
      hasUpstream: true,
      checked: true
    }
  )
  assert.equal(devOnly.allowed, false)
  if (!devOnly.allowed) assert.equal(devOnly.reason, 'develop_only')

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-cleanup-test-'))
  try {
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: tmpDir,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com'
        }
      })
    git(['init', '-b', 'main'])
    await fs.writeFile(path.join(tmpDir, 'README.md'), 'init\n', 'utf8')
    git(['add', 'README.md'])
    git(['commit', '-m', 'init'])

    const cleanState = await main.inspectWorktreeGitState(tmpDir)
    assert.equal(cleanState.checked, true)
    assert.equal(cleanState.dirtyCount, 0)
    assert.equal(
      main.evaluateWorktreeCleanupGuard({ isMainWorktree: false, path: tmpDir }, cleanState).allowed,
      true
    )

    await fs.writeFile(path.join(tmpDir, 'untracked.txt'), 'wip\n', 'utf8')
    const dirtyState = await main.inspectWorktreeGitState(tmpDir)
    assert.equal(dirtyState.checked, true)
    assert.equal(dirtyState.dirtyCount, 1)
    const dirtyGuard = main.evaluateWorktreeCleanupGuard({ isMainWorktree: false, path: tmpDir }, dirtyState)
    assert.equal(dirtyGuard.allowed, false)
    if (!dirtyGuard.allowed) assert.equal(dirtyGuard.reason, 'dirty')
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('worker supports campaigns, conventions, note saving/opening, agent detection, and new sessions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-worker-rpc-'))
  const wsDir = path.join(tmpDir, 'notes-ws')
  const notesDir = path.join(wsDir, 'mission-notes')
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND

  await fs.mkdir(wsDir, { recursive: true })
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      agents: [
        { id: 'codex', name: 'Codex', default: false },
        { id: 'claude', name: 'Claude', default: true }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [] } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { agents: [] } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )
  process.env.ORCA_CLI_COMMAND = fakeCli

  try {
    const host = mockHost({
      settings: {
        jiraEnabled: false,
        jiraJql: '',
        notesDir,
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-notes-folder',
              kind: 'folder',
              name: 'notes-ws',
              project: 'notes-ws',
              projectId: 'p-notes',
              path: wsDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'agent.launch': { terminalId: 'pty-new-1' },
        'terminal.focus': { focused: true }
      }
    })

    const worker = await mountWorker(main, { host })

    // Dynamic installed agents & auto-detected default agent
    const initialSnap = await worker.request('board.getSnapshot', { force: true })
    assert.deepEqual(initialSnap.availableAgents, ['codex', 'claude'])
    assert.equal(initialSnap.defaultAgent, 'claude')
    assert.equal(initialSnap.diagnostics.jiraEnabled, false)
    assert.equal(initialSnap.diagnostics.warnings.length, 0)

    // Campaign creation & conventions persistence
    const created = await worker.request('mission.createCampaign', {
      key: 'platform-auth',
      title: 'Auth Architecture Cleanup',
      column: 'doing'
    })
    assert.deepEqual(created, { ok: true, key: 'PLATFORM-AUTH' })

    await worker.request('conventions.save', {
      conventions: [{ repoName: 'web-app', baseBranch: 'main', branchTemplate: 'feat/{KEY}' }]
    })
    const storage = host.data().storage as Record<string, any>
    assert.equal(storage['mission.conventions.v1'][0].branchTemplate, 'feat/{KEY}')

    // Save note via RPC & verify snapshot picks it up
    const savedNote = await worker.request('mission.saveNote', {
      missionKey: 'PLATFORM-AUTH',
      docUrl: 'https://docs.example.com/auth-rfc',
      notes: 'Draft RFC ready.',
      promptBlocks: [{ title: 'Audit tokens', content: 'Review JWT expiry handling in auth.ts' }]
    })
    assert.equal(savedNote.ok, true)
    assert.equal(savedNote.deleted, false)

    const afterNoteSnap = await worker.request('board.getSnapshot', { force: false })
    const card = afterNoteSnap.missions.find((m) => m.key === 'PLATFORM-AUTH')
    assert.ok(card)
    assert.equal(card.hasLocalNote, true)
    assert.equal(card.docUrl, 'https://docs.example.com/auth-rfc')
    assert.equal(card.promptBlocks.length, 1)

    // Open note file inside local workspace -> uses native editor.open
    const opened = await worker.request('mission.openNoteFile', {
      missionKey: 'PLATFORM-AUTH',
      createIfMissing: false
    })
    assert.equal(opened.ok, true)
    assert.equal(opened.method, 'orca-editor')
    assert.deepEqual(host.callsOf('editor.open')[0], {
      workspaceId: 'ws-notes-folder',
      path: 'mission-notes/PLATFORM-AUTH.md'
    })

    // New session uses auto-detected default agent ('claude')
    const sessionRes = await worker.request('mission.newSession', {
      missionKey: 'PLATFORM-AUTH',
      worktreeId: 'ws-clean-1',
      prompt: '  Check git status  '
    })
    assert.equal(sessionRes.ok, true)
    assert.equal(sessionRes.agent, 'claude')
    assert.deepEqual(host.callsOf('agent.launch')[0], {
      workspaceId: 'ws-clean-1',
      agent: 'claude',
      prompt: 'Check git status'
    })

    // board.getSnapshot must never echo board.updated back to panels
    const postsBeforeGet = worker.posts.length
    await worker.request('board.getSnapshot', { force: true })
    assert.equal(worker.posts.length, postsBeforeGet)

    // mission.toggleShipped & mission.moveColumn clearing shippedMarked
    await worker.request('mission.toggleShipped', { missionKey: 'PLATFORM-AUTH', shipped: true })
    await worker.request('mission.moveColumn', { missionKey: 'PLATFORM-AUTH', column: 'doing' })
    const afterMove = host.data().storage as Record<string, any>
    assert.equal(afterMove['mission.metas.v1']['PLATFORM-AUTH'].columnOverride, 'doing')
    assert.equal(afterMove['mission.metas.v1']['PLATFORM-AUTH'].shippedMarked, false)

    // Non-existent cleanup fails closed
    const cleanupRes = await worker.request('mission.cleanupWorktree', {
      worktreeId: 'non-existent-wt'
    })
    assert.equal(cleanupRes.ok, false)
    assert.equal(cleanupRes.reason, 'not_found')

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('agent.focus prefers terminal.focus fast path, resumes history sessions, and mission.sendPrompt focuses terminal', async () => {
  const host = mockHost({
    settings: {
      jiraEnabled: false,
      jiraJql: '',
      notesDir: '',
      boardWorkspaceName: '',
      defaultAgent: 'codex',
      showMainWorktrees: false
    },
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'project.list': { projects: [], truncated: false },
      'agent.listSessions': { sessions: [], truncated: false },
      'statusBar.update': { ok: true },
      'workspace.open': { opened: true },
      'agent.resume': { terminalId: 'pty-resumed-1', started: true },
      'agent.launch': { terminalId: 'pty-prompt-1' },
      'terminal.focus': { focused: true }
    }
  })

  const worker = await mountWorker(main, { host })

  const fastRes = await worker.request('agent.focus', {
    worktreeId: 'ws-1',
    terminalId: 'pty-fast-1',
    terminalHandle: 'term-fallback-1'
  })
  assert.deepEqual(fastRes, { ok: true, action: 'focused-terminal' })
  assert.deepEqual(host.callsOf('terminal.focus')[0], { terminalId: 'pty-fast-1' })

  const resumeRes = await worker.request('agent.focus', {
    worktreeId: 'ws-hist-1',
    sessionId: 'sess-1',
    agent: 'codex'
  })
  assert.deepEqual(resumeRes, { ok: true, action: 'resumed-session' })
  assert.deepEqual(host.callsOf('terminal.focus')[1], { terminalId: 'pty-resumed-1' })

  const promptRes = await worker.request('mission.sendPrompt', {
    missionKey: 'DEMO-301',
    worktreeId: 'ws-hist-1',
    prompt: 'Continue debugging'
  })
  assert.equal(promptRes.ok, true)
  assert.deepEqual(host.callsOf('terminal.focus')[2], { terminalId: 'pty-prompt-1' })

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('mission.addWorktree activates new worktree and focuses launched agent session in both CLI and fallback paths', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-add-wt-test-'))
  const logFile = path.join(tmpDir, 'cli-calls.jsonl')
  const modeFile = path.join(tmpDir, 'mode.txt')
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
import * as fs from 'node:fs'
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n')
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim()
if (args[0] === 'worktree' && args[1] === 'create') {
  if (mode === 'fail') {
    console.log(JSON.stringify({ ok: false, error: { code: 'mock_fail', message: 'boom' } }))
    process.exit(0)
  }
  const launch =
    mode === 'chat'
      ? { outcome: { kind: 'chat', handle: 'chat_123' } }
      : { outcome: { kind: 'terminal', handle: 'term_new_agent_1' } }
  console.log(
    JSON.stringify({
      ok: true,
      result: {
        worktree: {
          id: 'repo-1::/tmp/ws/DEMO-772',
          path: '/tmp/ws/DEMO-772',
          identity: { key: 'wt2:local:new-wt-uuid' }
        },
        launch
      }
    })
  )
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'switch') {
  console.log(JSON.stringify({ ok: true, result: { switched: true } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [] } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { agents: [] } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )

  const prevCliCmd = process.env.ORCA_CLI_COMMAND
  process.env.ORCA_CLI_COMMAND = fakeCli
  try {
    const readCliCalls = async (): Promise<string[][]> => {
      const raw = await fs.readFile(logFile, 'utf8').catch(() => '')
      return raw
        .split('\n')
        .filter(Boolean)
        .map((line: string) => JSON.parse(line) as string[])
    }

    const host = mockHost({
      settings: {
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: 'claude',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'identity:wt2:local:new-wt-uuid',
              kind: 'worktree',
              name: 'DEMO-772',
              project: 'web-app',
              projectId: 'repo-1',
              path: '/tmp/ws/DEMO-772',
              branch: 'DEMO-772',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'workspace.open': { opened: true },
        'workspace.create': { workspaceId: 'identity:wt2:local:fallback-wt', terminalId: 'pty-fb-1' },
        'terminal.focus': { focused: true }
      }
    })

    const worker = await mountWorker(main, { host })

    await fs.writeFile(modeFile, 'terminal', 'utf8')
    await fs.writeFile(logFile, '', 'utf8')
    const cliRes = await worker.request('mission.addWorktree', {
      missionKey: 'DEMO-772',
      repoId: 'repo-1',
      repoName: 'web-app',
      baseBranch: 'main',
      branch: 'DEMO-772',
      name: 'DEMO-772',
      launchAgent: true,
      agent: 'claude',
      prompt: 'Inspect filter state'
    })
    assert.equal(cliRes.ok, true)
    const terminalCalls = await readCliCalls()
    const createCall = terminalCalls.find((c) => c[0] === 'worktree' && c[1] === 'create')
    assert.ok(createCall)
    assert.equal(createCall.includes('--activate'), true)
    assert.equal(createCall.includes('--reference'), true)
    assert.equal(createCall.includes('DEMO-772'), true)
    const switchCall = terminalCalls.find((c) => c[0] === 'terminal' && c[1] === 'switch')
    assert.deepEqual(switchCall, ['terminal', 'switch', '--terminal', 'term_new_agent_1', '--json'])
    assert.deepEqual(host.callsOf('workspace.open'), [
      { workspaceId: 'identity:wt2:local:new-wt-uuid' }
    ])

    await fs.writeFile(modeFile, 'chat', 'utf8')
    await fs.writeFile(logFile, '', 'utf8')
    const chatRes = await worker.request('mission.addWorktree', {
      missionKey: 'DEMO-772',
      repoId: 'repo-1',
      repoName: 'web-app',
      baseBranch: 'main',
      branch: 'DEMO-772',
      name: 'DEMO-772',
      launchAgent: true,
      agent: 'claude'
    })
    assert.equal(chatRes.ok, true)
    const chatCalls = await readCliCalls()
    assert.equal(
      chatCalls.some((c) => c[0] === 'terminal' && c[1] === 'switch'),
      false
    )

    await fs.writeFile(modeFile, 'fail', 'utf8')
    const fbRes = await worker.request('mission.addWorktree', {
      missionKey: 'DEMO-772',
      repoId: 'repo-1',
      repoName: 'web-app',
      baseBranch: 'main',
      branch: 'DEMO-772',
      name: 'DEMO-772',
      launchAgent: true,
      agent: 'claude'
    })
    assert.equal(fbRes.ok, true)
    assert.equal(fbRes.worktreeId, 'identity:wt2:local:fallback-wt')
    assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'pty-fb-1' }])

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('collectSnapshot fetches on-demand Jira details, surfaces live agent terminals, and pulls per-worktree history', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-sessions-test-'))
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'codex', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'jira' && args[1] === 'connection') {
  console.log(JSON.stringify({ ok: true, result: { connected: true, sites: [{ id: 's1', url: 'https://jira.example.com' }] } }))
  process.exit(0)
}
if (args[0] === 'jira' && args[1] === 'search') {
  console.log(JSON.stringify({ ok: true, result: [] }))
  process.exit(0)
}
if (args[0] === 'jira' && args[1] === 'issue' && args[2] === 'ENG-420') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      id: '420',
      key: 'ENG-420',
      title: 'Protocol modal refresh',
      description: 'PRD: https://notion.so/team/ENG-420',
      url: 'https://jira.example.com/browse/ENG-420',
      status: { name: 'In Progress', categoryKey: 'indeterminate' },
      priority: { name: 'P1' },
      updatedAt: '2026-12-23T12:00:00.000Z'
    }
  }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      worktrees: [
        {
          id: 'repo-1::/tmp/ws/eng-420',
          repoId: 'repo-1',
          projectId: 'git:team/web-app',
          path: '/tmp/ws/eng-420',
          branch: 'refs/heads/feat/eng-420',
          displayName: 'ENG-420',
          workspaceStatus: 'in-progress',
          lastActivityAt: 1700000000000,
          linkedWorkItem: { jiraIdentifier: 'ENG-420' },
          git: { isMainWorktree: false, branch: 'refs/heads/feat/eng-420' }
        }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      agents: [
        {
          orcaSessionId: 'reported-1',
          kind: 'terminal',
          agent: 'codex',
          state: 'working',
          worktreeId: 'repo-1::/tmp/ws/eng-420',
          repo: 'web-app',
          paneKey: 'tab-1:leaf-1',
          title: 'Reported main session',
          updatedAt: 1700000005000
        }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      terminals: [
        {
          handle: 'term_reported',
          ptyId: 'pty_reported',
          worktreeId: 'repo-1::/tmp/ws/eng-420',
          worktreePath: '/tmp/ws/eng-420',
          tabId: 'tab-1',
          leafId: 'leaf-1',
          title: 'codex',
          agentIdentity: 'codex',
          verdict: 'live',
          lastOutputAt: 1700000005000
        },
        {
          handle: 'term_unreported',
          ptyId: 'pty_unreported',
          worktreeId: 'repo-1::/tmp/ws/eng-420',
          worktreePath: '/tmp/ws/eng-420',
          tabId: 'tab-2',
          leafId: 'leaf-2',
          title: 'codex',
          agentIdentity: 'codex',
          verdict: 'live',
          lastOutputAt: 1700000003000,
          preview: 'Booting session'
        }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )

  const prevCliCmd = process.env.ORCA_CLI_COMMAND
  process.env.ORCA_CLI_COMMAND = fakeCli
  try {
    const host = mockHost({
      settings: {
        jiraEnabled: true,
        jiraJql: 'assignee = currentUser()',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'identity:wt2:local:eng-420',
              kind: 'worktree',
              name: 'ENG-420',
              project: 'web-app',
              projectId: 'repo-1',
              path: '/tmp/ws/eng-420',
              branch: 'feat/eng-420',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': (params: any) => {
          if (params?.workspaceId === 'identity:wt2:local:eng-420') {
            return {
              sessions: [
                {
                  sessionId: 'hist-eng-420-1',
                  agent: 'codex',
                  title: 'History modal session',
                  workspaceId: 'identity:wt2:local:eng-420',
                  hostId: 'local',
                  branch: 'feat/eng-420',
                  createdAt: 1700000001000,
                  updatedAt: 1700000002000,
                  messageCount: 12,
                  totalTokens: 5000,
                  running: false
                }
              ],
              truncated: false
            }
          }
          return { sessions: [], truncated: false }
        },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(main, { host })
    const snap = await worker.request('board.getSnapshot', { force: true })
    const card = snap.missions.find((m) => m.key === 'ENG-420')
    assert.ok(card, 'expected ENG-420 card')
    assert.equal(card.title, 'Protocol modal refresh')
    assert.equal(card.docUrl, 'https://notion.so/team/ENG-420')
    assert.equal(card.agents.length, 3)
    assert.equal(card.openAgentCount, 2)
    assert.equal(snap.diagnostics.jiraConnected, true)
    assert.equal(snap.diagnostics.jiraIssueCount, 1)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('mission.deleteLocal removes local note and feature worktree (force only when confirmed), never touches main worktree', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-del-local-'))
  const notesDir = path.join(tmpDir, 'notes')
  const mainRepoDir = path.join(tmpDir, 'web-app')
  const dirtyWtDir = path.join(tmpDir, 'web-app-DEMO-701')
  const cliLogPath = path.join(tmpDir, 'cli-calls.log')
  const fakeCliPath = path.join(tmpDir, 'fake-orca.sh')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND

  try {
    await fs.mkdir(notesDir, { recursive: true })
    await fs.mkdir(mainRepoDir, { recursive: true })
    await fs.mkdir(dirtyWtDir, { recursive: true })

    execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepoDir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: mainRepoDir })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepoDir })
    await fs.writeFile(path.join(mainRepoDir, 'README.md'), 'init\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: mainRepoDir })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepoDir })
    execFileSync('git', ['worktree', 'add', '-b', 'DEMO-701', dirtyWtDir], { cwd: mainRepoDir })
    await fs.writeFile(path.join(dirtyWtDir, 'uncommitted.txt'), 'wip\n', 'utf8')

    const notePath = path.join(notesDir, 'DEMO-701.md')
    await fs.writeFile(
      notePath,
      '---\nkey: DEMO-701\nupdatedAt: 2026-12-23T10:00:00.000Z\n---\n\nLocal notes\n',
      'utf8'
    )

    const wtListJson = JSON.stringify({
      ok: true,
      result: {
        worktrees: [
          {
            id: `r1::${mainRepoDir}`,
            projectId: 'p/web-app',
            repoId: 'r1',
            path: mainRepoDir,
            displayName: 'main',
            branch: 'main',
            git: { branch: 'main', isMainWorktree: true },
            workspaceStatus: 'in-progress',
            linkedItems: [{ jiraIdentifier: 'DEMO-701' }],
            lastActivityAt: 1700000001000
          },
          {
            id: `r1::${dirtyWtDir}`,
            projectId: 'p/web-app',
            repoId: 'r1',
            path: dirtyWtDir,
            displayName: 'DEMO-701',
            branch: 'DEMO-701',
            git: { branch: 'DEMO-701', isMainWorktree: false },
            workspaceStatus: 'in-progress',
            linkedItems: [{ jiraIdentifier: 'DEMO-701' }],
            lastActivityAt: 1700000002000
          }
        ]
      }
    })

    await fs.writeFile(
      fakeCliPath,
      `#!/bin/sh
echo "$@" >> "${cliLogPath}"
if [ "$1" = "worktree" ] && [ "$2" = "list" ]; then
  if [ -f "${tmpDir}/wt-removed" ]; then
    echo '{"ok":true,"result":{"worktrees":[]}}'
  else
    cat <<'EOF'
${wtListJson}
EOF
  fi
  exit 0
fi
if [ "$1" = "worktree" ] && [ "$2" = "rm" ]; then
  case "$*" in
    *--force*)
      touch "${tmpDir}/wt-removed"
      echo '{"ok":true,"result":{"removed":true}}'
      exit 0
      ;;
    *)
      echo '{"ok":false,"error":{"message":"dirty worktree requires --force"}}'
      exit 0
      ;;
  esac
fi
if [ "$1" = "agent" ] && [ "$2" = "installed" ]; then
  echo '{"ok":true,"result":{"agents":[{"id":"claude","default":true}]}}'
  exit 0
fi
if [ "$1" = "agent" ]; then
  echo '{"ok":true,"result":{"agents":[]}}'
  exit 0
fi
if [ "$1" = "terminal" ]; then
  echo '{"ok":true,"result":{"terminals":[]}}'
  exit 0
fi
if [ "$1" = "orchestration" ]; then
  echo '{"ok":true,"result":{"runs":[]}}'
  exit 0
fi
echo '{"ok":true,"result":{}}'
`,
      { mode: 0o755 }
    )

    process.env.ORCA_CLI_COMMAND = fakeCliPath

    const host = mockHost({
      settings: {
        jiraEnabled: false,
        jiraJql: '',
        notesDir,
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': { workspaces: [] },
        'project.list': { projects: [] },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(main, { host })

    const blocked = await worker.request('mission.deleteLocal', {
      missionKey: 'DEMO-701',
      forceWorktrees: false
    })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.deletedNote, false)
    assert.equal(blocked.failedWorktrees.length, 1)
    assert.equal(blocked.skippedMainWorktrees, 1)
    await fs.access(notePath)

    const confirmed = await worker.request('mission.deleteLocal', {
      missionKey: 'DEMO-701',
      forceWorktrees: true
    })
    assert.equal(confirmed.ok, true)
    assert.equal(confirmed.deletedNote, true)
    assert.deepEqual(confirmed.removedWorktreeIds, [`r1::${dirtyWtDir}`])
    assert.equal(confirmed.skippedMainWorktrees, 1)
    await assert.rejects(() => fs.access(notePath))

    const cliLines: string[] = String(await fs.readFile(cliLogPath, 'utf8')).split('\n').filter(Boolean)
    assert.equal(
      cliLines.some((line: string) => line.includes(`worktree rm --worktree id:r1::${dirtyWtDir} --force`)),
      true
    )
    assert.equal(
      cliLines.some(
        (line: string) => line.includes(`id:r1::${mainRepoDir} `) || line.endsWith(`id:r1::${mainRepoDir}`)
      ),
      false
    )

    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})


test('backend supports full en and zh localization across cleanup guards, aggregator reasons, notes, Jira warnings, and snapshot status bar', async () => {
  const cjkRe = /[\u4e00-\u9fff]/

  // 1) evaluateWorktreeCleanupGuard defaults to en and supports zh
  const dirtyGit = {
    dirtyCount: 3,
    unpushedCount: 0,
    mergedToMainRef: 'main',
    mergedToDevelop: false,
    noOwnCommitsBaseRef: null,
    behindMainCount: 0,
    hasUpstream: true,
    checked: true
  }
  const guardDefault = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    dirtyGit
  )
  assert.equal(guardDefault.allowed, false)
  if (!guardDefault.allowed) {
    assert.ok(guardDefault.message.includes('3 uncommitted changes'))
    assert.equal(cjkRe.test(guardDefault.message), false)
  }

  const guardZh = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    dirtyGit,
    'zh'
  )
  assert.equal(guardZh.allowed, false)
  if (!guardZh.allowed) {
    assert.ok(guardZh.message.includes('仍有 3 项未提交改动'))
  }

  const devOnlyGit = {
    dirtyCount: 0,
    unpushedCount: 0,
    mergedToMainRef: null,
    mergedToDevelop: true,
    noOwnCommitsBaseRef: null,
    behindMainCount: 0,
    hasUpstream: true,
    checked: true
  }
  const devEn = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    devOnlyGit,
    'en'
  )
  const devZh = main.evaluateWorktreeCleanupGuard(
    { isMainWorktree: false, path: '/tmp/wt' },
    devOnlyGit,
    'zh'
  )
  assert.equal(devEn.allowed, false)
  assert.equal(devZh.allowed, false)
  if (!devEn.allowed && !devZh.allowed) {
    assert.ok(devEn.message.includes('only merged into develop'))
    assert.equal(cjkRe.test(devEn.message), false)
    assert.ok(devZh.message.includes('仅合入 develop'))
  }

  // 2) aggregateBoard localizes snapshot.locale, zombieReason, latestProgress waiting prefix, and shipped status
  const baseAggInput = {
    worktrees: [
      {
        id: 'r1::/wt/clean',
        repoId: 'r1',
        repoName: 'web-app',
        path: '/wt/clean',
        branch: 'DEMO-801',
        displayName: 'DEMO-801',
        isMainWorktree: false,
        workspaceStatus: 'in-progress',
        comment: '',
        parentWorktreeId: null,
        childWorktreeIds: [],
        jiraKeys: ['DEMO-801'],
        lastActivityAt: 1000,
        gitState: {
          dirtyCount: 0,
          unpushedCount: 0,
          mergedToMainRef: 'main',
          mergedToDevelop: false,
          noOwnCommitsBaseRef: null,
          behindMainCount: 0,
          hasUpstream: true,
          checked: true
        }
      },
      {
        id: 'r1::/wt/wait',
        repoId: 'r1',
        repoName: 'web-app',
        path: '/wt/wait',
        branch: 'DEMO-802',
        displayName: 'DEMO-802',
        isMainWorktree: false,
        workspaceStatus: 'waiting-backend',
        comment: '',
        parentWorktreeId: null,
        childWorktreeIds: [],
        jiraKeys: ['DEMO-802'],
        lastActivityAt: 1200
      }
    ],
    agents: [],
    runs: [],
    jiraIssues: [],
    localNotes: [],
    repos: [],
    metas: {
      'DEMO-801': { key: 'DEMO-801', shippedMarked: true, shippedAt: 2000, updatedAt: 2000 },
      'DEMO-802': {
        key: 'DEMO-802',
        columnOverride: 'waiting' as const,
        handoff: {
          summary: 'UI complete',
          blockedBy: 'Auth API',
          mocked: '',
          nextStep: '',
          updatedAt: 2100
        },
        updatedAt: 2100
      },
      'LOCAL-SHIPPED': {
        key: 'LOCAL-SHIPPED',
        title: 'Shipped local mission',
        isCustomCampaign: true,
        shippedMarked: true,
        shippedAt: 2200,
        updatedAt: 2200
      }
    },
    conventions: DEFAULT_REPO_CONVENTIONS,
    showMainWorktrees: false,
    diagnostics: {
      orcaCliAvailable: true,
      jiraEnabled: false,
      jiraConnected: false,
      jiraIssueCount: 0,
      localNoteCount: 0,
      notesDir: '/notes',
      hasFolderWorkspace: false,
      warnings: []
    }
  }

  const enSnap = aggregateBoard({ ...baseAggInput, locale: 'en' })
  assert.equal(enSnap.locale, 'en')
  const enCleanup = enSnap.missions.find((m) => m.key === 'DEMO-801')
  const enWaiting = enSnap.missions.find((m) => m.key === 'DEMO-802')
  assert.ok(enCleanup?.zombieReason.includes('Marked shipped'))
  assert.ok(enCleanup?.zombieReason.includes('Merged to main and clean'))
  assert.equal(cjkRe.test(enCleanup?.zombieReason ?? ''), false)
  assert.ok(enWaiting?.latestProgress.startsWith('Blocked: Auth API'))
  assert.equal(cjkRe.test(enWaiting?.latestProgress ?? ''), false)
  assert.equal(enSnap.closedIssues?.find((c) => c.key === 'LOCAL-SHIPPED')?.status, 'Shipped')

  const zhSnap = aggregateBoard({ ...baseAggInput, locale: 'zh' })
  assert.equal(zhSnap.locale, 'zh')
  const zhCleanup = zhSnap.missions.find((m) => m.key === 'DEMO-801')
  const zhWaiting = zhSnap.missions.find((m) => m.key === 'DEMO-802')
  assert.ok(zhCleanup?.zombieReason.includes('已标记上线'))
  assert.ok(zhCleanup?.zombieReason.includes('可安全清理'))
  assert.ok(zhWaiting?.latestProgress.startsWith('等：Auth API'))
  assert.equal(zhSnap.closedIssues?.find((c) => c.key === 'LOCAL-SHIPPED')?.status, '已标记上线')

  // 3) Jira JQL failure warning and note errors respect locale
  clearJiraCache()
  const failCli = async <T,>(args: string[]): Promise<T | null> => {
    if (args[0] === 'jira' && args[1] === 'connection') {
      return { connected: true, sites: [{ id: 's1', url: 'https://jira.example.com' }] } as T
    }
    return null
  }
  const jiraWarnEn = await fetchJiraSnapshot({ enabled: true, locale: 'en', force: true, runCli: failCli })
  assert.ok(jiraWarnEn.warning?.includes('Jira JQL query failed'))
  assert.equal(cjkRe.test(jiraWarnEn.warning ?? ''), false)
  const jiraWarnZh = await fetchJiraSnapshot({ enabled: true, locale: 'zh', force: true, runCli: failCli })
  assert.ok(jiraWarnZh.warning?.includes('Jira JQL 查询失败'))
  clearJiraCache()

  const invalidNoteEn = await saveMissionNote('/tmp/unused', { missionKey: '../bad', notes: 'x', promptBlocks: [] }, 'en')
  assert.equal(invalidNoteEn.ok, false)
  assert.equal(cjkRe.test(invalidNoteEn.message ?? ''), false)
  const invalidNoteZh = await saveMissionNote('/tmp/unused', { missionKey: '../bad', notes: 'x', promptBlocks: [] }, 'zh')
  assert.equal(invalidNoteZh.ok, false)
  assert.ok(invalidNoteZh.message?.includes('无效的任务 Key'))

  // 4) Worker resolves locale from settings.language and updates statusBar + diagnostics.hasFolderWorkspace
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-locale-worker-'))
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [] } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { agents: [] } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )
  process.env.ORCA_CLI_COMMAND = fakeCli

  try {
    const host = mockHost({
      settings: {
        language: 'en',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('board.getSnapshot', { force: true })
    assert.equal(snap.locale, 'en')
    assert.equal(snap.diagnostics.hasFolderWorkspace, false)

    const statusCalls = host.callsOf('statusBar.update')
    assert.ok(statusCalls.length > 0)
    const lastStatus = statusCalls[statusCalls.length - 1] as { text?: string; tooltip?: string }
    assert.equal(cjkRe.test(lastStatus.text ?? ''), false)
    assert.equal(cjkRe.test(lastStatus.tooltip ?? ''), false)

    const cleanupNotFoundEn = await worker.request('mission.cleanupWorktree', { worktreeId: 'missing-wt' })
    assert.equal(cleanupNotFoundEn.ok, false)
    assert.equal(cjkRe.test(cleanupNotFoundEn.message), false)

    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('board.openFullView auto-bootstraps ~/.mission-board folder workspace via orca repo add and degrades gracefully when CLI fails', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-bootstrap-board-'))
  const fakeHome = path.join(tmpDir, 'home')
  const expectedBoardDir = path.join(fakeHome, '.mission-board')
  const cliLogPath = path.join(tmpDir, 'cli-calls.jsonl')
  const modePath = path.join(tmpDir, 'mode.txt')
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND
  const prevHome = process.env.HOME

  await fs.mkdir(fakeHome, { recursive: true })
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
import * as fs from 'node:fs'
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(cliLogPath)}, JSON.stringify(args) + '\\n')
const mode = fs.readFileSync(${JSON.stringify(modePath)}, 'utf8').trim()
if (args[0] === 'repo' && args[1] === 'add') {
  if (mode === 'fail') {
    console.log(JSON.stringify({ ok: false, error: { code: 'cli_error', message: 'daemon offline' } }))
    process.exit(0)
  }
  console.log(JSON.stringify({ ok: true, result: { id: 'folder-auto-1', kind: 'folder' } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [] } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { agents: [] } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )

  process.env.ORCA_CLI_COMMAND = fakeCli
  process.env.HOME = fakeHome

  try {
    // 1) Success path: even when unrelated user folder workspaces exist (e.g. "empty"),
    //    default mode does NOT hijack them; it bootstraps dedicated ~/.mission-board via CLI
    const unrelatedFolderDir = path.join(tmpDir, 'empty')
    await fs.mkdir(unrelatedFolderDir, { recursive: true })
    await fs.writeFile(modePath, 'ok', 'utf8')
    await fs.writeFile(cliLogPath, '', 'utf8')
    const cliLogExistsRepoAdd = async () => {
      const raw = await fs.readFile(cliLogPath, 'utf8').catch(() => '')
      return raw.includes('"repo","add"')
    }
    const hostDynamic = mockHost({
      settings: {
        language: 'en',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': async () => {
          const base = [
            {
              id: 'wt-only-1',
              kind: 'worktree',
              name: 'main',
              project: 'web-app',
              projectId: 'p1',
              path: path.join(tmpDir, 'web-app'),
              branch: 'main',
              hostId: 'local'
            },
            {
              id: 'ws-unrelated-empty',
              kind: 'folder',
              name: 'empty',
              project: 'empty',
              projectId: 'p-empty',
              path: unrelatedFolderDir,
              branch: null,
              hostId: 'local'
            }
          ]
          if (await cliLogExistsRepoAdd()) {
            return {
              workspaces: [
                ...base,
                {
                  id: 'ws-mission-board-folder',
                  kind: 'folder',
                  name: '.mission-board',
                  project: '.mission-board',
                  projectId: 'p-mb',
                  path: expectedBoardDir,
                  branch: null,
                  hostId: 'local'
                }
              ],
              truncated: false
            }
          }
          return {
            workspaces: base,
            truncated: false
          }
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'notifications.show': { ok: true }
      }
    })

    const workerOk = await mountWorker(main, { host: hostDynamic })
    const openRes = await workerOk.request('board.openFullView', {})
    assert.equal(openRes.opened, true)

    // Verify ~/.mission-board directory and Mission Board.mission-board file were created,
    // while unrelated folder workspace was never polluted
    await fs.access(path.join(expectedBoardDir, 'Mission Board.mission-board'))
    await assert.rejects(fs.access(path.join(unrelatedFolderDir, 'Mission Board.mission-board')))

    // Verify `orca repo add --path <dir> --kind folder --json` was invoked
    const cliLines: string[][] = String(await fs.readFile(cliLogPath, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l: string) => JSON.parse(l) as string[])
    const repoAddCall = cliLines.find((c: string[]) => c[0] === 'repo' && c[1] === 'add')
    assert.deepEqual(repoAddCall, [
      'repo',
      'add',
      '--path',
      expectedBoardDir,
      '--kind',
      'folder',
      '--json'
    ])

    // Verify workspace.open and editor.open were called on the bootstrapped folder workspace
    assert.deepEqual(hostDynamic.callsOf('workspace.open'), [
      { workspaceId: 'ws-mission-board-folder' }
    ])
    assert.deepEqual(hostDynamic.callsOf('editor.open'), [
      { workspaceId: 'ws-mission-board-folder', path: 'Mission Board.mission-board' }
    ])
    assert.equal(hostDynamic.callsOf('notifications.show').length, 0)
    await workerOk.deactivate()

    // 1b) Explicit boardWorkspaceName honors the configured folder workspace and rejects missing ones without hijacking
    await fs.writeFile(cliLogPath, '', 'utf8')
    const hostConfigured = mockHost({
      settings: {
        language: 'en',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: 'empty',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-unrelated-empty',
              kind: 'folder',
              name: 'empty',
              project: 'empty',
              projectId: 'p-empty',
              path: unrelatedFolderDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'workspace.open': { opened: true },
        'editor.open': { opened: true },
        'notifications.show': { ok: true }
      }
    })
    const workerConfigured = await mountWorker(main, { host: hostConfigured })
    const configuredRes = await workerConfigured.request('board.openFullView', {})
    assert.equal(configuredRes.opened, true)
    assert.deepEqual(hostConfigured.callsOf('workspace.open'), [
      { workspaceId: 'ws-unrelated-empty' }
    ])
    assert.equal(await cliLogExistsRepoAdd(), false)
    await workerConfigured.deactivate()

    const hostMissingConfigured = mockHost({
      settings: {
        language: 'zh',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: 'non-existent-folder',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-unrelated-empty',
              kind: 'folder',
              name: 'empty',
              project: 'empty',
              projectId: 'p-empty',
              path: unrelatedFolderDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'notifications.show': { ok: true }
      }
    })
    const workerMissingConfigured = await mountWorker(main, { host: hostMissingConfigured })
    const missingRes = await workerMissingConfigured.request('board.openFullView', {})
    assert.equal(missingRes.opened, false)
    assert.ok(missingRes.message?.includes('non-existent-folder'))
    assert.equal(hostMissingConfigured.callsOf('workspace.open').length, 0)
    assert.equal(hostMissingConfigured.callsOf('notifications.show').length, 1)
    assert.equal(await cliLogExistsRepoAdd(), false)
    await workerMissingConfigured.deactivate()

    // 2) Graceful fallback path: CLI fails -> shows localized notification and returns opened: false
    await fs.writeFile(modePath, 'fail', 'utf8')
    const hostFail = mockHost({
      settings: {
        language: 'zh',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true },
        'notifications.show': { ok: true }
      }
    })

    const workerFail = await mountWorker(main, { host: hostFail })
    const failRes = await workerFail.request('board.openFullView', {})
    assert.equal(failRes.opened, false)
    assert.ok(failRes.message?.includes('~/.mission-board'))
    assert.ok(failRes.message?.includes('失败'))
    assert.equal(hostFail.callsOf('notifications.show').length, 1)
    await workerFail.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('parseAppleLanguages, detectSystemLocale, and resolveEffectiveLocale handle macOS/Linux/Windows auto locale detection and precedence', async () => {
  // 1) parseAppleLanguages: quoted, multi-entry, unquoted, whitespace, empty/garbage
  assert.equal(main.parseAppleLanguages('(\n    "zh-Hans-CN"\n)'), 'zh-Hans-CN')
  assert.equal(
    main.parseAppleLanguages('(\n    "zh-Hans-CN",\n    "en-CN"\n)'),
    'zh-Hans-CN'
  )
  assert.equal(
    main.parseAppleLanguages('(\n    "en-US",\n    "zh-Hans-CN"\n)'),
    'en-US'
  )
  assert.equal(main.parseAppleLanguages('(\n    en\n)'), 'en')
  assert.equal(main.parseAppleLanguages('(  en-US , zh-Hans-CN )'), 'en-US')
  assert.equal(main.parseAppleLanguages('(\n    "",\n    "zh-Hant-TW"\n)'), 'zh-Hant-TW')
  assert.equal(main.parseAppleLanguages(''), null)
  assert.equal(main.parseAppleLanguages('   \n  '), null)
  assert.equal(main.parseAppleLanguages('(\n)'), null)
  assert.equal(main.parseAppleLanguages('()'), null)
  assert.equal(main.parseAppleLanguages('not a plist at all'), null)
  assert.equal(main.parseAppleLanguages('(garbage value)'), null)
  assert.equal(main.parseAppleLanguages('(12345)'), null)

  // 2) detectSystemLocale across darwin, linux, and win32
  const darwinCalls: string[] = []
  assert.equal(
    await main.detectSystemLocale({
      platform: 'darwin',
      readMacDefault: async (key) => {
        darwinCalls.push(key)
        return key === 'AppleLanguages' ? '(\n    "zh-Hans-CN",\n    "en-US"\n)\n' : 'en_US\n'
      }
    }),
    'zh-Hans-CN'
  )
  assert.deepEqual(darwinCalls, ['AppleLanguages'])

  // darwin fallback to AppleLocale when AppleLanguages is empty/fails
  const fallbackCalls: string[] = []
  assert.equal(
    await main.detectSystemLocale({
      platform: 'darwin',
      readMacDefault: async (key) => {
        fallbackCalls.push(key)
        return key === 'AppleLanguages' ? null : 'zh_CN\n'
      }
    }),
    'zh-CN'
  )
  assert.deepEqual(fallbackCalls, ['AppleLanguages', 'AppleLocale'])

  // darwin returns undefined when both defaults calls fail
  assert.equal(
    await main.detectSystemLocale({
      platform: 'darwin',
      readMacDefault: async () => null
    }),
    undefined
  )

  // linux: LC_ALL > LC_MESSAGES > LANG, ignoring C / POSIX
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }
    }),
    'zh-CN'
  )
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LC_MESSAGES: 'zh_TW.UTF-8', LANG: 'en_US.UTF-8' }
    }),
    'zh-TW'
  )
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LANG: 'en_US.UTF-8' }
    }),
    'en-US'
  )
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LANG: 'C' }
    }),
    undefined
  )
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LANG: 'POSIX' }
    }),
    undefined
  )
  assert.equal(
    await main.detectSystemLocale({
      platform: 'linux',
      env: { LANG: 'C.UTF-8' }
    }),
    undefined
  )

  // win32: returns undefined (Intl handles Win32 user locale natively) without spawning defaults
  let winReaderCalled = false
  assert.equal(
    await main.detectSystemLocale({
      platform: 'win32',
      readMacDefault: async () => {
        winReaderCalled = true
        return '("zh-Hans-CN")'
      }
    }),
    undefined
  )
  assert.equal(winReaderCalled, false)

  // 3) resolveEffectiveLocale precedence: explicit en/zh beats OS locale with 0 subprocess calls
  let explicitSubprocessCalls = 0
  const macChineseDeps: main.DetectSystemLocaleDeps = {
    platform: 'darwin',
    readMacDefault: async (key) => {
      explicitSubprocessCalls += 1
      return key === 'AppleLanguages' ? '(\n    "zh-Hans-CN"\n)' : 'zh_CN'
    }
  }
  const macEnglishDeps: main.DetectSystemLocaleDeps = {
    platform: 'darwin',
    readMacDefault: async (key) => {
      explicitSubprocessCalls += 1
      return key === 'AppleLanguages' ? '(\n    "en-US"\n)' : 'en_US'
    }
  }

  assert.equal(await main.resolveEffectiveLocale('en', macChineseDeps), 'en')
  assert.equal(await main.resolveEffectiveLocale('zh', macEnglishDeps), 'zh')
  assert.equal(explicitSubprocessCalls, 0)

  // 'auto' and omitted setting use detected macOS locale
  assert.equal(await main.resolveEffectiveLocale('auto', macChineseDeps), 'zh')
  assert.equal(await main.resolveEffectiveLocale(undefined, macChineseDeps), 'zh')
  assert.equal(await main.resolveEffectiveLocale('auto', macEnglishDeps), 'en')

  // 'auto' on macOS falls back to AppleLocale when AppleLanguages fails
  assert.equal(
    await main.resolveEffectiveLocale('auto', {
      platform: 'darwin',
      readMacDefault: async (key) => (key === 'AppleLocale' ? 'zh_CN\n' : null)
    }),
    'zh'
  )
  assert.equal(
    await main.resolveEffectiveLocale('auto', {
      platform: 'darwin',
      readMacDefault: async (key) => (key === 'AppleLocale' ? 'en_US\n' : null)
    }),
    'en'
  )

  // 'auto' on linux uses env locale
  assert.equal(
    await main.resolveEffectiveLocale('auto', {
      platform: 'linux',
      env: { LANG: 'zh_CN.UTF-8' }
    }),
    'zh'
  )
  assert.equal(
    await main.resolveEffectiveLocale('auto', {
      platform: 'linux',
      env: { LANG: 'en_US.UTF-8' }
    }),
    'en'
  )

  // 4) Cache reset smoke check + live mountWorker('auto') consistency
  main.clearSystemLocaleCache()
  const expectedAutoLocale = await main.resolveEffectiveLocale('auto')
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-auto-locale-worker-'))
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND
  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [] } }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { agents: [] } }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )
  process.env.ORCA_CLI_COMMAND = fakeCli
  try {
    const host = mockHost({
      settings: {
        language: 'auto',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: '',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': { workspaces: [], truncated: false },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })
    const worker = await mountWorker(main, { host })
    const snap = await worker.request('board.getSnapshot', { force: true })
    assert.equal(snap.locale, expectedAutoLocale)
    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})

test('i18n EN and ZH dictionaries maintain 1:1 key parity with zero CJK in EN', () => {
  const enKeys = Object.keys(MESSAGES.en).sort()
  const zhKeys = Object.keys(MESSAGES.zh).sort()
  assert.deepEqual(enKeys, zhKeys)
  const cjkRe = /[\u4e00-\u9fff]/
  for (const key of enKeys) {
    const val = MESSAGES.en[key as keyof typeof MESSAGES.en]
    assert.equal(cjkRe.test(val), false, `EN i18n key "${key}" contains CJK: ${val}`)
  }
})

test('buildBoardFingerprint ignores noisy shell title and timestamp churn while summarizeBoardChanges reports real updates', () => {
  const makeSnap = (overrides?: Partial<BoardSnapshot>): BoardSnapshot => ({
    generatedAt: 1000,
    locale: 'en',
    defaultAgent: 'claude',
    availableAgents: ['claude', 'codex'],
    missions: [
      {
        key: 'DEMO-101',
        title: 'Refresh UX',
        source: 'jira',
        column: 'doing',
        priority: 'P1',
        jiraUrl: 'https://jira.example.com/browse/DEMO-101',
        docUrl: '',
        issueStatus: 'In Progress',
        issueStatusCategory: 'indeterminate',
        issueType: 'Story',
        issueDescription: '',
        hasLocalNote: false,
        notes: '',
        promptBlocks: [],
        worktrees: [
          {
            id: 'r1::/wt/101',
            repoId: 'r1',
            repoName: 'web-app',
            path: '/wt/101',
            branch: 'feat/DEMO-101',
            displayName: 'DEMO-101',
            isMainWorktree: false,
            workspaceStatus: 'in-progress',
            comment: '',
            parentWorktreeId: null,
            childWorktreeIds: [],
            jiraKeys: ['DEMO-101'],
            lastActivityAt: 1000,
            gitState: {
              dirtyCount: 0,
              unpushedCount: 0,
              mergedToMainRef: null,
              mergedToDevelop: false,
              noOwnCommitsBaseRef: null,
              behindMainCount: 0,
              hasUpstream: true,
              checked: true
            },
            plainTerminals: [
              {
                handle: 'term-1',
                terminalId: 'pty-1',
                title: 'zsh',
                worktreeId: 'r1::/wt/101',
                repoName: 'web-app',
                lastOutputAt: 1000
              }
            ]
          }
        ],
        agents: [
          {
            sessionId: 'sess-1',
            kind: 'terminal',
            agent: 'claude',
            state: 'working',
            worktreeId: 'r1::/wt/101',
            repoName: 'web-app',
            title: 'Working on refresh',
            lastMessage: 'Step 1',
            updatedAt: 1000,
            isMainSession: true,
            terminalId: 'pty-agent-1',
            terminalHandle: 'term-agent-1'
          }
        ],
        runs: [],
        handoff: {
          summary: 'In progress',
          blockedBy: '',
          mocked: '',
          nextStep: 'Ship it',
          updatedAt: 1000
        },
        isZombie: false,
        zombieReason: '',
        jiraClosedWorkPending: false,
        shippedMarked: false,
        allWorktreesMerged: false,
        hasDirtyWorktree: false,
        activeAgentCount: 1,
        waitingAgentCount: 0,
        unreadDoneAgentCount: 0,
        openDoneAgentCount: 0,
        openAgentCount: 1,
        mainSessionCount: 1,
        latestMainSessionAt: 1000,
        latestProgress: 'Step 1',
        updatedAt: 1000
      }
    ],
    repos: [],
    conventions: [],
    stats: {
      totalMissions: 1,
      todo: 0,
      doing: 1,
      waiting: 0,
      testing: 0,
      cleanup: 0,
      activeAgents: 1,
      waitingAgents: 0,
      openAgents: 1,
      totalWorktrees: 1
    },
    diagnostics: {
      orcaCliAvailable: true,
      jiraEnabled: true,
      jiraConnected: true,
      jiraIssueCount: 1,
      localNoteCount: 0,
      notesDir: '/notes',
      hasFolderWorkspace: true,
      warnings: []
    },
    ...overrides
  })

  const base = makeSnap()
  const noisy = makeSnap({
    generatedAt: 9999,
    missions: [
      {
        ...base.missions[0],
        latestMainSessionAt: 9999,
        updatedAt: 9999,
        handoff: {
          ...base.missions[0].handoff!,
          updatedAt: 9999
        },
        agents: [
          {
            ...base.missions[0].agents[0],
            title: 'Dynamic title churn #2',
            lastMessage: 'Streaming chunk',
            updatedAt: 9999
          }
        ],
        worktrees: [
          {
            ...base.missions[0].worktrees[0],
            lastActivityAt: 9999,
            plainTerminals: [
              {
                ...base.missions[0].worktrees[0].plainTerminals![0],
                title: 'npm run test — ~/repo',
                lastOutputAt: 9999
              }
            ]
          }
        ]
      }
    ]
  })

  // Noisy fields must produce identical fingerprint and undefined summary
  assert.equal(main.buildBoardFingerprint(base), main.buildBoardFingerprint(noisy))
  assert.equal(main.summarizeBoardChanges(base, noisy, 'en'), undefined)

  // Real agent state change changes fingerprint and produces localized changeSummary
  const waitingSnap = makeSnap({
    generatedAt: 2000,
    missions: [
      {
        ...base.missions[0],
        activeAgentCount: 0,
        waitingAgentCount: 1,
        agents: [{ ...base.missions[0].agents[0], state: 'waiting' }]
      }
    ],
    stats: { ...base.stats, activeAgents: 0, waitingAgents: 1 }
  })
  assert.notEqual(main.buildBoardFingerprint(base), main.buildBoardFingerprint(waitingSnap))
  assert.equal(main.summarizeBoardChanges(base, waitingSnap, 'en'), '1 update: DEMO-101')
  assert.equal(main.summarizeBoardChanges(base, waitingSnap, 'zh'), '1 项变更：DEMO-101')

  // Multiple mission changes (2 and >3) format cleanly in EN and ZH
  const m2 = { ...base.missions[0], key: 'DEMO-102', column: 'testing' as const }
  const m3 = { ...base.missions[0], key: 'DEMO-103', column: 'todo' as const }
  const m4 = { ...base.missions[0], key: 'DEMO-104', column: 'cleanup' as const }
  const twoChanged = makeSnap({
    missions: [{ ...base.missions[0], column: 'testing' }, m2]
  })
  assert.equal(
    main.summarizeBoardChanges(base, twoChanged, 'en'),
    '2 updates: DEMO-101, DEMO-102'
  )
  assert.equal(
    main.summarizeBoardChanges(base, twoChanged, 'zh'),
    '2 项变更：DEMO-101、DEMO-102'
  )

  const fourChanged = makeSnap({
    missions: [{ ...base.missions[0], column: 'testing' }, m2, m3, m4]
  })
  assert.equal(
    main.summarizeBoardChanges(base, fourChanged, 'en'),
    '4 updates: DEMO-101, DEMO-102, DEMO-103 (+1)'
  )
  assert.equal(
    main.summarizeBoardChanges(base, fourChanged, 'zh'),
    '4 项变更：DEMO-101、DEMO-102、DEMO-103 等'
  )

  // Adding a plain terminal handle DOES change fingerprint
  const addedTerm = makeSnap({
    missions: [
      {
        ...base.missions[0],
        worktrees: [
          {
            ...base.missions[0].worktrees[0],
            plainTerminals: [
              ...base.missions[0].worktrees[0].plainTerminals!,
              {
                handle: 'term-2',
                terminalId: 'pty-2',
                title: 'zsh',
                worktreeId: 'r1::/wt/101',
                repoName: 'web-app',
                lastOutputAt: 2000
              }
            ]
          }
        ]
      }
    ]
  })
  assert.notEqual(main.buildBoardFingerprint(base), main.buildBoardFingerprint(addedTerm))

  // Non-mission diagnostics delta
  const jiraDisconnected = makeSnap({
    diagnostics: { ...base.diagnostics, jiraConnected: false, jiraIssueCount: 0 }
  })
  assert.equal(
    main.summarizeBoardChanges(base, jiraDisconnected, 'en'),
    'Jira disconnected · Jira -1'
  )
  assert.equal(
    main.summarizeBoardChanges(base, jiraDisconnected, 'zh'),
    'Jira 已断开 · Jira -1'
  )
})

test('worker ignores shell terminal title churn and broadcasts board.updated with changeSummary on real state transitions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mb-refresh-noise-'))
  const stateFile = path.join(tmpDir, 'cli-state.json')
  const fakeCli = path.join(tmpDir, 'fake-orca.mjs')
  const prevCliCmd = process.env.ORCA_CLI_COMMAND

  const writeCliState = async (s: {
    shellTitle: string
    agentTitle: string
    agentState: string
    agentUpdatedAt: number
    extraTerminal?: boolean
  }) => {
    await fs.writeFile(stateFile, JSON.stringify(s), 'utf8')
  }

  await writeCliState({
    shellTitle: 'zsh',
    agentTitle: 'Session Turn 1',
    agentState: 'working',
    agentUpdatedAt: 1700000001000
  })

  await fs.writeFile(
    fakeCli,
    `#!/usr/bin/env node
import * as fs from 'node:fs'
const args = process.argv.slice(2)
const st = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'))
if (args[0] === 'agent' && args[1] === 'installed') {
  console.log(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', default: true }] } }))
  process.exit(0)
}
if (args[0] === 'worktree' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      worktrees: [
        {
          id: 'repo-1::/tmp/ws/demo-901',
          repoId: 'repo-1',
          projectId: 'git:team/web-app',
          path: '/tmp/ws/demo-901',
          branch: 'refs/heads/feat/DEMO-901',
          displayName: 'DEMO-901',
          workspaceStatus: 'in-progress',
          lastActivityAt: st.agentUpdatedAt,
          linkedWorkItem: { jiraIdentifier: 'DEMO-901' },
          git: { isMainWorktree: false, branch: 'refs/heads/feat/DEMO-901' }
        }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'agent' && args[1] === 'list') {
  console.log(JSON.stringify({
    ok: true,
    result: {
      agents: [
        {
          orcaSessionId: 'sess-901',
          kind: 'terminal',
          agent: 'claude',
          state: st.agentState,
          worktreeId: 'repo-1::/tmp/ws/demo-901',
          repo: 'web-app',
          paneKey: 'tab-1:leaf-1',
          title: st.agentTitle,
          updatedAt: st.agentUpdatedAt
        }
      ]
    }
  }))
  process.exit(0)
}
if (args[0] === 'terminal' && args[1] === 'list') {
  const terminals = [
    {
      handle: 'term_shell_1',
      ptyId: 'pty_shell_1',
      worktreeId: 'repo-1::/tmp/ws/demo-901',
      worktreePath: '/tmp/ws/demo-901',
      tabId: 'tab-2',
      leafId: 'leaf-2',
      title: st.shellTitle,
      verdict: 'live',
      lastOutputAt: st.agentUpdatedAt
    }
  ]
  if (st.extraTerminal) {
    terminals.push({
      handle: 'term_shell_2',
      ptyId: 'pty_shell_2',
      worktreeId: 'repo-1::/tmp/ws/demo-901',
      worktreePath: '/tmp/ws/demo-901',
      tabId: 'tab-3',
      leafId: 'leaf-3',
      title: 'zsh',
      verdict: 'live',
      lastOutputAt: st.agentUpdatedAt
    })
  }
  console.log(JSON.stringify({ ok: true, result: { terminals } }))
  process.exit(0)
}
if (args[0] === 'orchestration' && args[1] === 'run-list') {
  console.log(JSON.stringify({ ok: true, result: { runs: [] } }))
  process.exit(0)
}
console.log(JSON.stringify({ ok: true, result: {} }))
`,
    { mode: 0o755 }
  )

  process.env.ORCA_CLI_COMMAND = fakeCli
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  try {
    const host = mockHost({
      settings: {
        language: 'en',
        jiraEnabled: false,
        jiraJql: '',
        notesDir: path.join(tmpDir, 'notes'),
        boardWorkspaceName: '',
        defaultAgent: 'claude',
        showMainWorktrees: false
      },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-demo-901',
              kind: 'worktree',
              name: 'DEMO-901',
              project: 'web-app',
              projectId: 'repo-1',
              path: '/tmp/ws/demo-901',
              branch: 'feat/DEMO-901',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'project.list': { projects: [], truncated: false },
        'agent.listSessions': { sessions: [], truncated: false },
        'statusBar.update': { ok: true }
      }
    })

    const worker = await mountWorker(main, { host })
    await worker.request('board.getSnapshot', { force: true })
    const initialPosts = worker.posts.length

    // 1) Shell terminal title changes on workspace.changed must NOT schedule or broadcast updates
    await worker.emit('workspace.changed', {
      context: {
        workspaceId: 'ws-demo-901',
        branch: 'feat/DEMO-901',
        displayName: 'DEMO-901',
        terminals: [{ id: 'pty_shell_1', title: 'zsh' }]
      }
    })
    await writeCliState({
      shellTitle: 'git diff --stat',
      agentTitle: 'Session Turn 2 (renamed)',
      agentState: 'working',
      agentUpdatedAt: 1700000009000
    })
    await worker.emit('workspace.changed', {
      context: {
        workspaceId: 'ws-demo-901',
        branch: 'feat/DEMO-901',
        displayName: 'DEMO-901',
        terminals: [{ id: 'pty_shell_1', title: 'git diff --stat' }]
      }
    })
    // Even if agent.status.changed triggers a refresh while only noisy fields changed, no board.updated is posted
    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-demo-901',
      paneKey: 'tab-1:leaf-1',
      state: 'working',
      receivedAt: 1700000009000
    })
    await sleep(1050)
    assert.equal(worker.posts.length, initialPosts)

    // 2) Real agent state transition ('working' -> 'waiting') MUST broadcast board.updated with changeSummary
    await writeCliState({
      shellTitle: 'git diff --stat',
      agentTitle: 'Session Turn 2 (renamed)',
      agentState: 'waiting',
      agentUpdatedAt: 1700000020000
    })
    await worker.emit('agent.status.changed', {
      workspaceId: 'ws-demo-901',
      paneKey: 'tab-1:leaf-1',
      state: 'waiting',
      receivedAt: 1700000020000
    })

    const deadline = Date.now() + 2500
    while (worker.posts.length === initialPosts && Date.now() < deadline) {
      await sleep(50)
    }

    assert.equal(worker.posts.length, initialPosts + 1)
    const updatePost = worker.posts[worker.posts.length - 1]
    assert.equal(updatePost.event, 'board.updated')
    const payload = updatePost.payload as {
      generatedAt: number
      stats: { waitingAgents: number }
      changeSummary?: string
    }
    assert.equal(payload.stats.waitingAgents, 1)
    assert.equal(payload.changeSummary, '1 update: DEMO-901')

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    if (prevCliCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCliCmd
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
})
