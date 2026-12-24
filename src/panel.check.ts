import { defineCheck, hostError } from 'orca/testing'
import type { BoardSnapshot } from './protocol'

const SAMPLE_SNAPSHOT: BoardSnapshot = {
  generatedAt: 1797400000000,
  locale: 'en',
  defaultAgent: 'claude',
  availableAgents: ['claude', 'codex', 'antigravity'],
  missions: [
    {
      key: 'DEMO-101',
      title: 'Checkout Flow Refactor - Multi-Repo Sync',
      source: 'jira',
      column: 'waiting',
      priority: 'High',
      jiraUrl: 'https://jira.example.com/browse/DEMO-101',
      docUrl: 'https://docs.example.com/prd/demo-101',
      issueStatus: 'In Progress',
      issueStatusCategory: 'indeterminate',
      issueType: 'Story',
      issueDescription: 'Align checkout error handling across web-app and mobile-app.',
      hasLocalNote: true,
      noteFilePath: '/home/dev/.mission-board/notes/DEMO-101.md',
      noteFileName: 'DEMO-101.md',
      notes: 'UI states completed across both repos; waiting on backend API enum contract.',
      promptBlocks: [
        {
          id: 'prompt-1',
          title: 'API Integration Verification',
          preview: '1. Verify backend enum values and replace mock fixtures',
          content: '1. Verify backend enum values and replace mock fixtures\n2. Run regression tests'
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
          comment: 'Waiting on backend /api/checkout enum contract',
          parentWorktreeId: null,
          childWorktreeIds: [],
          jiraKeys: ['DEMO-101'],
          lastActivityAt: 1797400000000,
          gitState: {
            dirtyCount: 2,
            unpushedCount: 1,
            mergedToMainRef: null,
            mergedToDevelop: true,
            noOwnCommitsBaseRef: null,
            behindMainCount: 0,
            hasUpstream: true,
            checked: true
          }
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
          lastActivityAt: 1797395000000
        }
      ],
      agents: [
        {
          sessionId: 'sess-live-1',
          kind: 'terminal',
          agent: 'claude',
          state: 'waiting',
          worktreeId: 'r1::/wt/web-app',
          repoName: 'web-app',
          title: 'DEMO-101 checkout integration prep',
          lastMessage: 'Completed checkout card states; waiting on backend filter enum',
          updatedAt: 1797400000000,
          isMainSession: true,
          terminalId: 'pty-1',
          terminalHandle: 'term-1'
        }
      ],
      runs: [],
      handoff: {
        summary: 'Checkout UI and error states finished',
        blockedBy: 'Backend /api/checkout enum API',
        mocked: 'Mocked 3 payment error fixtures',
        nextStep: 'Replace mock fixtures and run regression tests',
        updatedAt: 1797400000000
      },
      isZombie: false,
      zombieReason: '',
      jiraClosedWorkPending: false,
      shippedMarked: false,
      allWorktreesMerged: false,
      hasDirtyWorktree: true,
      activeAgentCount: 0,
      waitingAgentCount: 1,
      unreadDoneAgentCount: 0,
      openDoneAgentCount: 0,
      openAgentCount: 1,
      mainSessionCount: 1,
      latestMainSessionAt: 1797400000000,
      latestProgress: 'Waiting: Backend /api/checkout enum API · Checkout UI finished',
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
    waitingAgents: 1,
    openAgents: 1,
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

export default defineCheck({
  empty: {
    requests: {
      'board.getSnapshot': () => ({
        ...SAMPLE_SNAPSHOT,
        missions: [],
        stats: {
          totalMissions: 0,
          todo: 0,
          doing: 0,
          waiting: 0,
          testing: 0,
          cleanup: 0,
          activeAgents: 0,
          waitingAgents: 0,
          openAgents: 0,
          totalWorktrees: 0
        }
      })
    }
  },
  populated: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: [{ id: 'pty-1', title: 'claude' }]
      }
    },
    requests: {
      'board.getSnapshot': () => SAMPLE_SNAPSHOT
    }
  },
  populatedZh: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: [{ id: 'pty-1', title: 'claude' }]
      }
    },
    requests: {
      'board.getSnapshot': () => ({
        ...SAMPLE_SNAPSHOT,
        locale: 'zh'
      })
    }
  },
  unlinkedEn: {
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-unlinked',
        branch: 'scratch/local',
        displayName: 'sandbox',
        terminals: []
      }
    },
    requests: {
      'board.getSnapshot': () => SAMPLE_SNAPSHOT
    }
  },
  notesTab: {
    persisted: {
      plugin: {
        'sidebar.viewMode': 'current',
        'sidebar.currentTab': 'notes'
      }
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'feat/DEMO-101',
        displayName: 'DEMO-101',
        terminals: [{ id: 'pty-1', title: 'claude' }]
      }
    },
    requests: {
      'board.getSnapshot': () => SAMPLE_SNAPSHOT
    }
  },
  allMissions: {
    persisted: {
      plugin: {
        'sidebar.viewMode': 'all',
        'sidebar.tab': 'focus'
      }
    },
    requests: {
      'board.getSnapshot': () => SAMPLE_SNAPSHOT
    }
  },
  error: {
    requests: {
      'board.getSnapshot': () => {
        throw hostError('unavailable', 'Worker temporarily unavailable')
      }
    }
  }
})
