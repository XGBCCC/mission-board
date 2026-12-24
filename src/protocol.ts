import type { LanguageSetting, UiLocale } from './i18n'

export type { LanguageSetting, UiLocale }

export type MissionColumnId = 'todo' | 'doing' | 'waiting' | 'testing' | 'cleanup'

export type MissionSource = 'jira' | 'campaign' | 'orphan'

export interface RepoConvention {
  repoName: string
  baseBranch: string
  branchTemplate: string
  worktreeNameTemplate?: string
}

export interface HandoffNote {
  summary: string
  blockedBy: string
  mocked: string
  nextStep: string
  updatedAt: number
}

export interface MissionMeta {
  key: string
  title?: string
  columnOverride?: MissionColumnId | null
  handoff?: HandoffNote | null
  extraWorktreeIds?: string[]
  isCustomCampaign?: boolean
  shippedMarked?: boolean
  shippedAt?: number
  updatedAt: number
}

export interface PromptBlock {
  id: string
  title?: string
  preview: string
  content: string
}

export interface PromptBlockInput {
  id?: string
  title?: string
  content: string
}

export interface JiraIssueSummary {
  id: string
  key: string
  title: string
  description: string
  url: string
  project: string
  issueType: string
  statusName: string
  statusCategoryKey: string
  statusColorName?: string
  priority: string
  labels: string[]
  assignee: string
  reporter: string
  extractedDocUrl: string
  updatedAt: number
}

export interface MissionNote {
  key: string
  fileName: string
  filePath: string
  docUrl: string
  notes: string
  promptBlocks: PromptBlock[]
  updatedAt: number
}

export interface ClosedIssueRef {
  key: string
  summary: string
  status: string
  statusCategoryKey: string
  priority: string
  jiraUrl: string
  docUrl: string
  hasLocalNote: boolean
  noteFilePath?: string
  updatedAt: number
}

export interface WorktreeGitState {
  dirtyCount: number
  unpushedCount: number
  mergedToMainRef: string | null
  mergedToDevelop: boolean
  noOwnCommitsBaseRef: string | null
  behindMainCount: number
  hasUpstream: boolean
  checked: boolean
}

export interface WorktreeGitDetail {
  worktreeId: string
  repoName: string
  branch: string
  mainRef: string
  unmergedCommits: { sha: string; subject: string; date: string }[]
  unpushedCommits: { sha: string; subject: string }[]
  dirtyFiles: { status: string; path: string }[]
  developMergeLine: string
  mainMergeLine: string
}

export interface PlainTerminalInfo {
  handle: string
  terminalId?: string
  title: string
  worktreeId: string
  repoName: string
  lastOutputAt: number
}

export interface MissionWorktree {
  id: string
  workspaceListId?: string
  repoId: string
  repoName: string
  path: string
  branch: string
  displayName: string
  isMainWorktree: boolean
  workspaceStatus: string
  comment: string
  parentWorktreeId: string | null
  childWorktreeIds: string[]
  jiraKeys: string[]
  lastActivityAt: number
  isUnread?: boolean
  handoffFileSnippet?: string
  agentState?: string
  gitState?: WorktreeGitState
  plainTerminals?: PlainTerminalInfo[]
}

export interface MissionAgent {
  sessionId: string
  kind: 'chat' | 'terminal' | 'history'
  agent: string
  state: 'working' | 'blocked' | 'waiting' | 'done' | 'history'
  worktreeId: string
  repoName: string
  title: string
  lastMessage: string
  updatedAt: number
  isMainSession: boolean
  terminalId?: string
  terminalHandle?: string
}

export interface MissionRun {
  id: string
  objective: string
}

export interface MissionCard {
  key: string
  title: string
  source: MissionSource
  column: MissionColumnId
  priority: string
  jiraUrl: string
  docUrl: string
  issueStatus: string
  issueStatusCategory: string
  issueType: string
  issueDescription: string
  hasLocalNote: boolean
  noteFilePath?: string
  noteFileName?: string
  notes: string
  promptBlocks: PromptBlock[]
  worktrees: MissionWorktree[]
  agents: MissionAgent[]
  runs: MissionRun[]
  handoff: HandoffNote | null
  isZombie: boolean
  zombieReason: string
  jiraClosedWorkPending: boolean
  shippedMarked: boolean
  allWorktreesMerged: boolean
  hasDirtyWorktree: boolean
  activeAgentCount: number
  waitingAgentCount: number
  unreadDoneAgentCount: number
  openDoneAgentCount: number
  openAgentCount: number
  mainSessionCount: number
  latestMainSessionAt: number
  latestProgress: string
  updatedAt: number
}

export interface RepoOption {
  id: string
  name: string
  path: string
  kind: 'git' | 'folder'
  defaultBaseBranch: string
  branchTemplate: string
}

export interface BoardStats {
  totalMissions: number
  todo: number
  doing: number
  waiting: number
  testing: number
  cleanup: number
  activeAgents: number
  waitingAgents: number
  openAgents: number
  totalWorktrees: number
}

export interface BoardDiagnostics {
  orcaCliAvailable: boolean
  jiraEnabled: boolean
  jiraConnected: boolean
  jiraSiteUrl?: string
  jiraIssueCount: number
  localNoteCount: number
  notesDir: string
  hasFolderWorkspace: boolean
  warnings: string[]
}

export interface BoardSnapshot {
  generatedAt: number
  locale: UiLocale
  defaultAgent: string
  availableAgents: string[]
  focusMissionKey?: string
  focusOpenNewSession?: boolean
  missions: MissionCard[]
  closedIssues?: ClosedIssueRef[]
  repos: RepoOption[]
  conventions: RepoConvention[]
  stats: BoardStats
  diagnostics: BoardDiagnostics
}

export interface AddWorktreeInput {
  missionKey: string
  repoId: string
  repoName: string
  baseBranch: string
  branch: string
  name: string
  parentWorktreeId?: string
  launchAgent?: boolean
  agent?: string
  prompt?: string
}

export interface ParkMissionInput {
  missionKey: string
  summary: string
  blockedBy: string
  mocked: string
  nextStep: string
  writeHandoffFile?: boolean
}

export interface ResumeMissionInput {
  missionKey: string
  worktreeId?: string
  launchAgent?: boolean
  agent?: string
  extraNote?: string
}

export interface SendPromptInput {
  missionKey: string
  worktreeId: string
  agent?: string
  prompt: string
}

export interface NewSessionInput {
  missionKey?: string
  worktreeId: string
  agent?: string
  prompt?: string
}

export interface CreateCampaignInput {
  key: string
  title: string
  column?: MissionColumnId
  worktreeIds?: string[]
}

export interface SaveMissionNoteInput {
  missionKey: string
  docUrl?: string
  notes: string
  promptBlocks: PromptBlockInput[]
}

export interface SaveMissionNoteResult {
  ok: boolean
  filePath?: string
  deleted?: boolean
  note?: MissionNote | null
  message?: string
}

export interface OpenMissionNoteInput {
  missionKey: string
  createIfMissing?: boolean
}

export interface OpenMissionNoteResult {
  ok: boolean
  filePath?: string
  method?: 'orca-editor' | 'system-open' | 'none'
  message?: string
}

declare module 'orca' {
  interface PluginRequests {
    'board.getSnapshot': { input: { force?: boolean } | undefined; output: BoardSnapshot }
    'board.openFullView': {
      input: { focusKey?: string; openNewSession?: boolean } | undefined
      output: { opened: boolean; message?: string }
    }
    'worktree.open': { input: { workspaceId: string }; output: { opened: boolean } }
    'worktree.openChanges': {
      input: { worktreeId: string; filePath?: string }
      output: { ok: boolean; message: string }
    }
    'worktree.gitDetail': {
      input: { worktreeId: string }
      output: WorktreeGitDetail
    }
    'agent.focus': {
      input: {
        worktreeId: string
        sessionId?: string
        agent?: string
        terminalId?: string
        terminalHandle?: string
      }
      output: { ok: boolean; action: string }
    }
    'mission.addWorktree': {
      input: AddWorktreeInput
      output: { ok: boolean; worktreeId?: string; branch: string; message: string }
    }
    'mission.park': { input: ParkMissionInput; output: { ok: boolean; updatedCount: number } }
    'mission.resume': {
      input: ResumeMissionInput
      output: { ok: boolean; openedWorkspaceId?: string; launchedTerminalId?: string }
    }
    'mission.sendPrompt': {
      input: SendPromptInput
      output: { ok: boolean; terminalId?: string }
    }
    'mission.newSession': {
      input: NewSessionInput
      output: {
        ok: boolean
        workspaceId: string
        agent: string
        terminalId?: string
        message?: string
      }
    }
    'mission.moveColumn': {
      input: { missionKey: string; column: MissionColumnId }
      output: { ok: boolean }
    }
    'mission.toggleShipped': {
      input: { missionKey: string; shipped: boolean }
      output: { ok: boolean }
    }
    'mission.linkWorktree': {
      input: { worktreeId: string; missionKey: string }
      output: { ok: boolean }
    }
    'mission.cleanupWorktree': {
      input: { worktreeId: string }
      output: { ok: boolean; message: string; reason?: string; detail?: WorktreeGitDetail }
    }
    'mission.deleteLocal': {
      input: { missionKey: string; forceWorktrees?: boolean }
      output: {
        ok: boolean
        deletedNote: boolean
        removedWorktreeIds: string[]
        failedWorktrees: { id: string; repoName: string; message: string }[]
        skippedMainWorktrees: number
        message: string
      }
    }
    'mission.createCampaign': {
      input: CreateCampaignInput
      output: { ok: boolean; key: string }
    }
    'mission.saveNote': {
      input: SaveMissionNoteInput
      output: SaveMissionNoteResult
    }
    'mission.openNoteFile': {
      input: OpenMissionNoteInput
      output: OpenMissionNoteResult
    }
    'conventions.save': {
      input: { conventions: RepoConvention[] }
      output: { ok: boolean }
    }
  }
  interface PluginPanelEvents {
    'board.updated': { generatedAt: number; stats: BoardStats; changeSummary?: string }
    'board.focusMission': { key: string; openNewSession?: boolean }
  }
}
