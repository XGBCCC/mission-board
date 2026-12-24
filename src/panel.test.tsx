import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { BoardSnapshot } from './protocol'

const MOCK_SNAPSHOT: BoardSnapshot = {
  generatedAt: 1797400000000,
  locale: 'zh',
  defaultAgent: 'claude',
  availableAgents: ['claude', 'codex', 'antigravity'],
  missions: [
    {
      key: 'DEMO-101',
      title: 'Checkout Flow Refactor',
      source: 'jira',
      column: 'waiting',
      priority: 'High',
      jiraUrl: 'https://jira.example.com/browse/DEMO-101',
      docUrl: 'https://docs.example.com/prd/demo-101',
      issueStatus: 'In Progress',
      issueStatusCategory: 'indeterminate',
      issueType: 'Story',
      issueDescription: 'Update checkout API payload and align web-app + mobile-app error states.',
      hasLocalNote: true,
      noteFilePath: '/home/dev/.mission-board/notes/DEMO-101.md',
      noteFileName: 'DEMO-101.md',
      notes: 'Waiting on backend API enum confirmation before removing mock response.',
      promptBlocks: [
        {
          id: 'prompt-1',
          title: 'API Integration Check',
          preview: 'Verify checkout error codes and remove temporary mock fixtures',
          content: 'Verify checkout error codes and remove temporary mock fixtures.\nRun full unit test suite.'
        }
      ],
      worktrees: [
        {
          id: 'r1::/wt/web-app',
          workspaceListId: 'ws-1',
          repoId: 'r1',
          repoName: 'web-app',
          path: '/wt/web-app',
          branch: 'feat/DEMO-101',
          displayName: 'DEMO-101',
          isMainWorktree: false,
          workspaceStatus: 'waiting-backend',
          comment: 'Waiting on backend enum contract',
          parentWorktreeId: null,
          childWorktreeIds: [],
          jiraKeys: ['DEMO-101'],
          lastActivityAt: 1797400000000
        },
        {
          id: 'r2::/wt/mobile-app',
          workspaceListId: 'ws-2',
          repoId: 'r2',
          repoName: 'mobile-app',
          path: '/wt/mobile-app',
          branch: 'feat/DEMO-101',
          displayName: 'DEMO-101',
          isMainWorktree: false,
          workspaceStatus: 'waiting-backend',
          comment: '',
          parentWorktreeId: null,
          childWorktreeIds: [],
          jiraKeys: ['DEMO-101'],
          lastActivityAt: 1797400000000
        }
      ],
      agents: [],
      runs: [],
      handoff: {
        summary: 'UI states implemented across web and mobile',
        blockedBy: 'Backend checkout enum API',
        mocked: 'Mocked 3 payment error responses',
        nextStep: 'Switch to real API and run regression tests',
        updatedAt: 1797400000000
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
      latestProgress: 'Waiting: Backend checkout enum API · UI states implemented',
      updatedAt: 1797400000000
    }
  ],
  repos: [],
  conventions: [],
  stats: {
    totalMissions: 1,
    todo: 0,
    doing: 0,
    waiting: 1,
    testing: 0,
    cleanup: 0,
    activeAgents: 0,
    waitingAgents: 0,
    openAgents: 0,
    totalWorktrees: 2
  },
  diagnostics: {
    orcaCliAvailable: true,
    jiraEnabled: true,
    jiraConnected: true,
    jiraSiteUrl: 'https://jira.example.com',
    jiraIssueCount: 1,
    localNoteCount: 1,
    notesDir: '/home/dev/.mission-board/notes',
    hasFolderWorkspace: true,
    warnings: []
  }
}

test('follows focused workspace in current-mission mode without redundant badges or update loop', async () => {
  let fullOpened = false
  let openedWs = ''
  let snapshotCalls = 0
  let snapshotTs = MOCK_SNAPSHOT.generatedAt
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => {
        snapshotCalls += 1
        return { ...MOCK_SNAPSHOT, generatedAt: snapshotTs }
      },
      'board.openFullView': () => {
        fullOpened = true
        return { opened: true }
      },
      'worktree.open': ({ workspaceId }: { workspaceId: string }) => {
        openedWs = workspaceId
        return { opened: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '当前所在' }))
  assert.equal(view.find({ text: '2 仓' }), null)
  assert.equal(view.find({ text: '主会话 0' }), null)
  assert.equal(view.find({ text: '有更新' }), null)

  // Switch directly to the sibling repo worktree in the same Jira mission
  await view.press({ text: '切换到此仓' })
  assert.equal(openedWs, 'ws-2')

  // Compact icon button still opens the full-width board
  await view.press({ label: '打开全宽看板' })
  assert.equal(fullOpened, true)

  // Stale or same-timestamp board.updated is ignored
  const callsBeforeStale = snapshotCalls
  await view.post('board.updated', {
    generatedAt: snapshotTs,
    stats: MOCK_SNAPSHOT.stats
  })
  assert.equal(snapshotCalls, callsBeforeStale)

  // Newer board.updated silently refreshes cache without leaving a sticky update badge
  snapshotTs += 5000
  await view.post('board.updated', {
    generatedAt: snapshotTs,
    stats: MOCK_SNAPSHOT.stats
  })
  assert.equal(snapshotCalls, callsBeforeStale + 1)
  assert.equal(view.find({ text: '有更新' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('strips raw markdown markers in session previews and avoids duplicate WT header noise', async () => {
  const {
    noteFilePath: _noteFilePath,
    noteFileName: _noteFileName,
    ...baseMission
  } = MOCK_SNAPSHOT.missions[0]
  const orphanSnap: BoardSnapshot = {
    ...MOCK_SNAPSHOT,
    missions: [
      {
        ...baseMission,
        key: 'WT:docs-site/main',
        title: 'main',
        source: 'orphan',
        issueStatus: '',
        issueStatusCategory: '',
        issueType: '',
        issueDescription: '',
        hasLocalNote: false,
        notes: '',
        promptBlocks: [],
        jiraUrl: '',
        docUrl: '',
        handoff: null,
        worktrees: [
          {
            ...MOCK_SNAPSHOT.missions[0].worktrees[0],
            id: 'r-docs::/wt/docs-site',
            workspaceListId: 'ws-docs',
            repoName: 'docs-site',
            branch: 'main',
            displayName: 'main'
          }
        ],
        agents: [
          {
            sessionId: 'sess-1',
            kind: 'terminal',
            agent: 'claude',
            state: 'done',
            worktreeId: 'r-docs::/wt/docs-site',
            repoName: 'docs-site',
            title: 'API Docs Pipeline Cleanup',
            lastMessage: '#### Summary Updated **3 packages** (`docs-site`)',
            updatedAt: 1797400000000,
            isMainSession: true,
            terminalHandle: 'term-1'
          }
        ],
        mainSessionCount: 28
      }
    ]
  }

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-docs',
        branch: 'main',
        displayName: 'main',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => orphanSnap
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'docs-site' }))
  assert.equal(view.find({ text: 'WT:docs-site/main' }), null)

  await view.select({ label: '当前任务详情' }, 'sessions')
  assert.ok(view.find({ text: /Summary Updated 3 packages \(docs-site\)/ }))
  assert.equal(view.find({ text: /####/ }), null)
  assert.ok(view.find({ text: /仅展示最近 1 条，共 28 条/ }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('supports sidebar focus-on-board, quick resume, shipped toggle, and skips refresh while hidden', async () => {
  let focusedKey: string | undefined
  let resumedKey = ''
  let shippedArgs: { missionKey: string; shipped: boolean } | null = null
  let snapshotCalls = 0
  let snapshotTs = MOCK_SNAPSHOT.generatedAt

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => {
        snapshotCalls += 1
        return { ...MOCK_SNAPSHOT, generatedAt: snapshotTs }
      },
      'board.openFullView': (input?: { focusKey?: string }) => {
        focusedKey = input?.focusKey
        return { opened: true }
      },
      'mission.resume': (input: { missionKey: string }) => {
        resumedKey = input.missionKey
        return { ok: true }
      },
      'mission.toggleShipped': (input: { missionKey: string; shipped: boolean }) => {
        shippedArgs = input
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host, visible: false })

  // While hidden, newer board.updated must NOT trigger a background snapshot fetch
  const callsWhileHidden = snapshotCalls
  snapshotTs += 5000
  await view.post('board.updated', {
    generatedAt: snapshotTs,
    stats: MOCK_SNAPSHOT.stats
  })
  assert.equal(snapshotCalls, callsWhileHidden)

  // Clicking "看板定位" passes focusKey to openFullView
  await view.press({ text: '看板定位' })
  assert.equal(focusedKey, 'DEMO-101')

  // Waiting mission exposes quick resume button directly in sidebar
  await view.press({ text: '唤醒续做' })
  assert.equal(resumedKey, 'DEMO-101')

  // Shipped toggle works directly from sidebar
  await view.press({ text: '标已上线' })
  assert.deepEqual(shippedArgs, { missionKey: 'DEMO-101', shipped: true })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('renders local notes preview, sends prompt block, opens local note file, and jumps to board for editing', async () => {
  let sentPrompt: { missionKey: string; worktreeId: string; agent?: string; prompt: string } | null =
    null
  let openedNoteArgs: { missionKey: string; createIfMissing?: boolean } | null = null
  let focusedBoardKey: string | undefined

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => MOCK_SNAPSHOT,
      'mission.sendPrompt': (input: {
        missionKey: string
        worktreeId: string
        agent?: string
        prompt: string
      }) => {
        sentPrompt = input
        return { ok: true, terminalId: 'pty-5' }
      },
      'mission.openNoteFile': (input: { missionKey: string; createIfMissing?: boolean }) => {
        openedNoteArgs = input
        return {
          ok: true,
          filePath: '/home/dev/.mission-board/notes/DEMO-101.md',
          method: 'orca-editor'
        }
      },
      'board.openFullView': (input?: { focusKey?: string }) => {
        focusedBoardKey = input?.focusKey
        return { opened: true }
      }
    }
  })

  const view = await mount(panel, { host })

  // Header shows Jira, PRD, and local note buttons (no legacy external note app button)
  assert.ok(view.find({ text: 'Jira' }))
  assert.ok(view.find({ text: 'PRD' }))
  assert.ok(view.find({ text: '笔记 .md' }))

  await view.select({ label: '当前任务详情' }, 'notes')
  assert.ok(view.find({ text: /Waiting on backend API enum confirmation/ }))
  assert.ok(view.find({ label: 'API Integration Check' }))

  await view.press({ text: '发送到当前工作区 Agent' })
  assert.deepEqual(sentPrompt, {
    missionKey: 'DEMO-101',
    worktreeId: 'ws-1',
    agent: 'claude',
    prompt: 'Verify checkout error codes and remove temporary mock fixtures.\nRun full unit test suite.'
  })

  await view.press({ text: '打开 .md' })
  assert.deepEqual(openedNoteArgs, { missionKey: 'DEMO-101', createIfMissing: false })

  await view.press({ text: '在全宽看板中编辑笔记' })
  assert.equal(focusedBoardKey, 'DEMO-101')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows warning badge when Jira is closed before local work finishes and allows reopening closed issues from search', async () => {
  let movedArgs: { missionKey: string; column: string } | null = null
  const pendingSnap: BoardSnapshot = {
    ...MOCK_SNAPSHOT,
    missions: [
      {
        ...MOCK_SNAPSHOT.missions[0],
        column: 'doing',
        issueStatus: 'Done',
        issueStatusCategory: 'done',
        jiraClosedWorkPending: true
      }
    ],
    closedIssues: [
      {
        key: 'DEMO-205',
        summary: 'Backend shipped before client worktree was created',
        status: 'Done',
        statusCategoryKey: 'done',
        priority: 'Medium',
        jiraUrl: 'https://jira.example.com/browse/DEMO-205',
        docUrl: '',
        hasLocalNote: false,
        updatedAt: 1797400000000
      }
    ]
  }

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => pendingSnap,
      'mission.moveColumn': (input: { missionKey: string; column: string }) => {
        movedArgs = input
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Jira Done · 未合主干' }))

  await view.select({ label: '侧边栏模式' }, 'all')
  await view.type({ label: '搜索任务' }, 'DEMO-205')
  assert.ok(view.find({ text: 'DEMO-205' }))
  await view.press({ text: '拉回待开发' })
  assert.deepEqual(movedArgs, { missionKey: 'DEMO-205', column: 'todo' })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('launches new session directly for single-repo cards and opens board drawer for multi-repo cards', async () => {
  const launchedCalls: { missionKey?: string; worktreeId: string }[] = []
  const openBoardCalls: { focusKey?: string; openNewSession?: boolean }[] = []
  const multiAndSingleSnap: BoardSnapshot = {
    ...MOCK_SNAPSHOT,
    missions: [
      MOCK_SNAPSHOT.missions[0], // 2 worktrees: DEMO-101
      {
        ...MOCK_SNAPSHOT.missions[0],
        key: 'DEMO-102',
        title: 'Single-repo settings page',
        column: 'doing',
        worktrees: [
          {
            ...MOCK_SNAPSHOT.missions[0].worktrees[0],
            id: 'r1::/wt/single',
            workspaceListId: 'ws-single',
            repoName: 'admin-web',
            branch: 'feat/DEMO-102'
          }
        ]
      }
    ]
  }

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => multiAndSingleSnap,
      'mission.newSession': (input: { missionKey?: string; worktreeId: string }) => {
        launchedCalls.push(input)
        return { ok: true, workspaceId: input.worktreeId, agent: 'claude', terminalId: 'pty-9' }
      },
      'board.openFullView': (input?: { focusKey?: string; openNewSession?: boolean }) => {
        openBoardCalls.push(input ?? {})
        return { opened: true }
      }
    }
  })

  const view = await mount(panel, { host })

  // Current mission sessions tab directly starts a fresh session in the active worktree (ws-1)
  await view.select({ label: '当前任务详情' }, 'sessions')
  await view.press({ text: '在 web-app 新开会话' })
  assert.deepEqual(launchedCalls[0], { missionKey: 'DEMO-101', worktreeId: 'ws-1' })

  // Switch to all-missions mode and filter to single-repo mission -> direct launch
  await view.select({ label: '侧边栏模式' }, 'all')
  await view.type({ label: '搜索任务' }, 'DEMO-102')
  await view.press({ text: '新会话' })
  assert.deepEqual(launchedCalls[1], { missionKey: 'DEMO-102', worktreeId: 'ws-single' })

  // Filter to multi-repo mission -> opens full board with new-session form focused
  await view.type({ label: '搜索任务' }, 'DEMO-101', { replace: true })
  await view.press({ text: '新会话' })
  assert.deepEqual(openBoardCalls[0], { focusKey: 'DEMO-101', openNewSession: true })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('renders English UI cleanly across current-mission tabs with zero Chinese text', async () => {
  let sentPrompt: { missionKey: string; worktreeId: string; agent?: string; prompt: string } | null =
    null
  let fullOpenedKey: string | undefined

  const enSnapshot: BoardSnapshot = {
    ...MOCK_SNAPSHOT,
    locale: 'en',
    missions: [
      {
        ...MOCK_SNAPSHOT.missions[0],
        agents: [
          {
            sessionId: 'sess-en-1',
            kind: 'terminal',
            agent: 'claude',
            state: 'working',
            worktreeId: 'r1::/wt/web-app',
            repoName: 'web-app',
            title: 'Refactor checkout validation',
            lastMessage: 'Updated **checkout** schema (`web-app`)',
            updatedAt: 1797400000000,
            isMainSession: true,
            terminalId: 'pty-1',
            terminalHandle: 'term-1'
          }
        ],
        activeAgentCount: 1,
        openAgentCount: 1,
        mainSessionCount: 1
      }
    ]
  }

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => enSnapshot,
      'board.openFullView': (input?: { focusKey?: string }) => {
        fullOpenedKey = input?.focusKey
        return { opened: true }
      },
      'mission.sendPrompt': (input: {
        missionKey: string
        worktreeId: string
        agent?: string
        prompt: string
      }) => {
        sentPrompt = input
        return { ok: true, terminalId: 'pty-1' }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Locate on Board' }))
  assert.ok(view.find({ text: 'Resume' }))
  assert.ok(view.find({ text: 'Mark Shipped' }))
  assert.ok(view.find({ text: 'Switch Here' }))
  assert.equal(view.find({ text: /[\u4e00-\u9fff]/ }), null)

  await view.select({ label: 'Current mission details' }, 'sessions')
  assert.ok(view.find({ text: 'New Session in web-app' }))
  assert.ok(view.find({ text: 'Focus Terminal' }))
  assert.equal(view.find({ text: /[\u4e00-\u9fff]/ }), null)

  await view.select({ label: 'Current mission details' }, 'notes')
  assert.ok(view.find({ text: 'Edit Notes on Full Board' }))
  assert.ok(view.find({ text: 'Open .md' }))
  assert.equal(view.find({ text: /[\u4e00-\u9fff]/ }), null)

  await view.press({ text: 'Send to Current Workspace Agent' })
  assert.deepEqual(sentPrompt, {
    missionKey: 'DEMO-101',
    worktreeId: 'ws-1',
    agent: 'claude',
    prompt: 'Verify checkout error codes and remove temporary mock fixtures.\nRun full unit test suite.'
  })

  await view.press({ text: 'Edit Notes on Full Board' })
  assert.equal(fullOpenedKey, 'DEMO-101')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('exposes direct Open Full Mission Board action when workspace has no linked mission and supports English all-missions search', async () => {
  let openedBoard = false
  let reopenedArgs: { missionKey: string; column: string } | null = null

  const enSnapshot: BoardSnapshot = {
    ...MOCK_SNAPSHOT,
    locale: 'en',
    closedIssues: [
      {
        key: 'DEMO-309',
        summary: 'Legacy payment retry cleanup',
        status: 'Done',
        statusCategoryKey: 'done',
        priority: 'Low',
        jiraUrl: 'https://jira.example.com/browse/DEMO-309',
        docUrl: '',
        hasLocalNote: false,
        updatedAt: 1797400000000
      }
    ]
  }

  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-unlinked',
        branch: 'scratch/experiment',
        displayName: 'sandbox',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => enSnapshot,
      'board.openFullView': () => {
        openedBoard = true
        return { opened: true }
      },
      'mission.moveColumn': (input: { missionKey: string; column: string }) => {
        reopenedArgs = input
        return { ok: true }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Open Full Mission Board' }))
  assert.equal(view.find({ text: /[\u4e00-\u9fff]/ }), null)

  await view.press({ text: 'Open Full Mission Board' })
  assert.equal(openedBoard, true)

  await view.select({ label: 'Sidebar mode' }, 'all')
  await view.type({ label: 'Search missions' }, 'DEMO-309')
  assert.ok(view.find({ text: 'DEMO-309' }))
  assert.equal(view.find({ text: /[\u4e00-\u9fff]/ }), null)

  await view.press({ text: 'Move to To Do' })
  assert.deepEqual(reopenedArgs, { missionKey: 'DEMO-309', column: 'todo' })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
