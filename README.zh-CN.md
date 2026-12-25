[English](./README.md) | **简体中文**

# Mission Board for Orca

适用于 [Orca](https://orca.so)（`>=1.4.300`）的全宽多仓任务看板与 Worktree 生命周期管理插件。

Mission Board 将你的 Jira 任务、本地自定义任务、跨仓库 Git Worktree、活跃 Coding Agent 会话、可编辑本地 Markdown 笔记 / Prompt 块以及挂起 / 唤醒交接流程整合到同一个全宽工作区标签页与紧凑右侧边栏中，原生支持简体中文与英文双语界面（`zh` / `en`）。

![Mission Board 全宽看板总览](./docs/screenshots/board-overview-zh.png)

## 核心特性

- **全宽 5 列任务看板**：以 `.mission-board` 自定义编辑器标签页打开（`待开发 / 开发中 / 等后端 / 挂起 / 联调 / 测试中 / 待清理`），并配合右侧 **Mission Board** 侧边栏快速筛选、切仓与派发 Prompt。拖拽卡片到其他列会固定手动列覆盖，后续 Jira 同步不会将其弹回原列。
- **原生中英双语界面（`en` + `zh`）**：通过 `language` 设置自动跟随系统语言（`auto`），或手动锁定为 `English` / `简体中文`，完整覆盖全宽看板、侧边栏、状态栏、安全清理守卫提示以及 Agent 上下文/唤醒 Prompt。
- **零摩擦全宽看板宿主自动初始化**：开箱即用——插件默认自动创建并注册专用的 `~/.mission-board` 文件夹工作区（通过 `orca repo add --kind folder`）来承载 `.mission-board` 标签页，不污染 Git 仓库，也不侵占你已有的其他普通文件夹工作区。
- **非侵入式新手引导与 `?` 快捷键弹窗**：内置可一键永久关闭的 3 步快速上手引导条、可点击提示的「Jira 未连接」状态指示器，以及顶部 `?` 快捷键与使用说明弹窗（`Mod+Shift+B`、`Cmd/Ctrl+S`、`/`、`r`、`1–4`、`Esc`）。
- **Orca 原生 Jira 同步（零凭证存储）**：直接复用 Orca 内置的 Jira 连接（`orca jira`），无需在插件内配置或保存任何 API Token。支持自定义 JQL、按活跃工作区 Key 按需拉取、依据 Jira `status.categoryKey` 自动分列，并在未连接或关闭 Jira 时平滑降级为纯本地模式。
- **多仓 Worktree 编排与仓库规范一键填充**：按 Jira Key 或自定义任务 Key 自动聚合跨仓库 Worktree。在 **仓库规范** 弹窗中点击 **从 Orca 仓库一键填充**，即可为已有 Git 仓库自动生成基准分支与分支命名模板（支持 `{KEY}`、`{key}`、`{slug}`），创建 Worktree 时支持自动启动 Agent。
- **可编辑本地 Markdown 笔记与可复用 Prompt 块**：在任务抽屉中直接维护实施笔记、PRD/设计文档链接（`docUrl`）与结构化 Prompt 块，按需写入 `~/.mission-board/notes/` 下的纯文本 `.md` 文件（人和 Coding Agent 均可在外部编辑器直接读写），支持一键派发到指定工作区的 Agent。
- **挂起与唤醒交接（Park & Resume）**：记录结构化断点（*当前做到哪 / 阻塞原因 / 临时 Mock / 下一步*）到工作区元数据及可选 `HANDOFF.md`，后续恢复开发时自动将上下文注入全新 Agent 会话。
- **动态检测已安装 Agent**：通过 `orca agent installed` 自动发现本机可用的 Coding Agent，不硬编码固定列表。
- **Fail-Closed 安全清理雷达**：自动标记已合主干、已上线或已关闭任务的工作区；点击 Git 徽标即可查看未合提交与 Diff；清理 Worktree 前强制执行 Fail-Closed 安全核验（拦截未提交改动、未推送提交与未合主分支分支）。

![任务详情抽屉 — 笔记与 Prompt 块](./docs/screenshots/board-drawer-notes-en.png)

## 安装

通过 Orca CLI 直接从 GitHub 安装：

```bash
orca plugin install jibeoy/mission-board
```

由于 Mission Board 以 `trusted-worker` 模式运行并声明了工作区与 Agent 相关权限，首次安装时 Orca 会展示权限清单与内容指纹，按提示附带 `--approve <fingerprint>` 重新执行即可。

### 本地目录加载 / 开发模式

```bash
git clone https://github.com/jibeoy/mission-board.git
cd mission-board
orca plugin dev load . --json
```

## 快速上手

1. **打开全宽看板**：
   - 点击左下角状态栏的 **Mission Board**、按下 `Cmd+Shift+B`（macOS）/ `Ctrl+Shift+B`（Windows/Linux），或在命令面板执行 **Open Mission Board**。
   - 插件会自动创建并注册专用的 `~/.mission-board` 文件夹工作区作为 `.mission-board` 标签页宿主（不会改写你已有的其他普通文件夹或 Git 工作区）。
2. **选择 Jira 同步或纯本地模式**：
   - **连接 Jira**：在 Orca 设置中登录 Jira（确保 `orca jira connection --json` 返回 `"connected": true`），插件不保存任何 Jira 凭证。
   - **纯本地模式（无需 Jira）**：在插件设置中关闭 **Enable Jira Sync**（`jiraEnabled: false`），点击 **+ 新建任务** 即可管理本地多仓自定义任务。
3. **一键填充仓库规范**：
   - 点击顶栏 **仓库规范**，再点击 **从 Orca 仓库一键填充**，即可快速为你的 Git 仓库生成默认基准分支与 `{KEY}` 分支模板。
4. **善用快捷键与侧边栏**：
   - 随时点击顶栏 `?` 查看快捷键与操作技巧（`Mod+Shift+B` 打开看板、`Cmd/Ctrl+S` 保存笔记、`/` 搜索、`r` 刷新、`1–4` 快捷筛选、`Esc` 关闭抽屉或弹窗）。
   - 在 Orca 右侧边栏打开 **Mission Board**，即可查看当前工作区所属任务、快速切仓、发送 Prompt 或一键定位到全宽看板。

## 插件设置

在 Orca 插件设置中为 **Mission Board** 配置以下选项：

| 设置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `language` | `string`（`auto` \| `en` \| `zh`） | `"auto"` | 界面显示语言（`Auto (System)`、`English`、`简体中文`）。`auto` 自动跟随系统语言，非中文环境默认显示英文。 |
| `jiraEnabled` | `boolean` | `true` | 通过 Orca 内置 Jira 集成同步任务（本插件不存储 Jira 凭证）。关闭后进入纯本地模式。 |
| `jiraJql` | `string` | `assignee = currentUser() AND (statusCategory != Done OR updated >= -60d) ORDER BY updated DESC` | 通过 `orca jira search` 执行的 JQL 查询语句，可按团队自定义字段或时间范围调整。 |
| `notesDir` | `string` | `""` | 存放各任务 Markdown 笔记与可复用 Prompt 块的目录。留空默认使用 `~/.mission-board/notes`。 |
| `boardWorkspaceName` | `string` | `""` | 可选，用于承载 `.mission-board` 全宽标签页的非 Git 文件夹工作区名称。留空则默认使用专用的 `~/.mission-board` 文件夹工作区（首次打开自动创建并注册）。 |
| `defaultAgent` | `string` | `""` | 快捷启动与派发 Prompt 时优先使用的 Agent ID（如 `claude`、`codex`、`antigravity`）。留空则自动检测 Orca 默认已安装 Agent。 |
| `showMainWorktrees` | `boolean` | `false` | 是否在看板展示空闲的主分支工作区。关闭时仅显示 feature 工作区以及存在活跃 Agent 的主工作区。 |

## 实用工作流指南

### 1. 纯本地模式（无需 Jira）

即使团队不使用 Jira，也可以将 Mission Board 作为多仓库 Worktree 与 Coding Agent 编排中枢：

1. 在插件设置中将 `jiraEnabled` 设为 `false`（顶栏会显示简洁的 **纯本地模式** 标识）。
2. 点击 **+ 新建任务**，创建一个自定义任务（例如 Key 为 `PERF-OPT` 或 `AUTH-MIGRATION`）。
3. 打开 **仓库规范**，点击 **从 Orca 仓库一键填充**，按需微调分支模板（如 `feat/{KEY}`、`chore/{slug}`）。
4. 点击任务卡片为多个仓库创建 Worktree、编写笔记与 Prompt 块；临时切任务时使用 **挂起 / 交接** 写入断点与 `HANDOFF.md`，下次唤醒直接注入上下文续做。

### 2. 自定义 `jiraJql` 示例

可在插件设置中按团队习惯定制 `jiraJql`：

```jql
# 仅拉取指定项目中当前活跃 Sprint 的任务
project in (WEB, MOBILE) AND sprint in openSprints() AND assignee = currentUser() ORDER BY updated DESC

# 同时包含经办人或自定义协作字段指向自己的任务
(assignee = currentUser() OR "Frontend Owner" = currentUser()) AND (statusCategory != Done OR updated >= -30d) ORDER BY updated DESC

# 仅关注未关闭任务并按优先级排序
assignee = currentUser() AND statusCategory != Done ORDER BY priority DESC, updated DESC
```

### 3. 本地 `.md` 笔记格式（支持外部编辑器与 Agent 读写）

任务笔记按需保存在 `<notesDir>/<KEY>.md`（默认 `~/.mission-board/notes/<KEY>.md`），采用标准 YAML Frontmatter + Markdown 正文 + `## Prompts` 围栏代码块格式。你或 Coding Agent 可直接用外部编辑器修改，刷新看板后立即生效：

````markdown
---
key: DEMO-101
docUrl: https://docs.example.com/prd/demo-101
updatedAt: 2026-12-24T12:00:00.000Z
---
已完成 `web-app` 与 `mobile-app` 的结账态 UI 改造。
正在等待后端确认 `/api/checkout` 错误码枚举后再移除本地 Mock。

## Prompts

### 接口联调核验
```text
1. 对照最新文档核验后端 /api/checkout 错误码枚举。
2. 移除 web-app 与 mobile-app 中的临时 Mock 数据。
3. 运行回归测试并汇报接口差异。
```

### 提交前自检
```text
对照主分支检查当前分支 Diff，重点排查边界条件、异常态缺失与遗留 Mock。
```
````

- 代码块上方的 `### <标题>` 为可选 Prompt 标题。
- 若 Prompt 内容本身包含三反引号，保存时会自动选用更长的围栏（如四个反引号）确保解析无误。

## 常见问题（FAQ）

### 为什么顶栏显示「Jira 未连接」？

Mission Board 不保存任何 Jira 账号密码或 Token，完全复用 Orca 自身的 Jira 连接：
- **开启同步**：请在 Orca 设置中连接 Jira，确认 `orca jira connection --json` 返回 `"connected": true` 后点击 **刷新**。
- **无需 Jira**：在插件设置中关闭 **Enable Jira Sync**（`jiraEnabled: false`）即可切换为纯本地模式。

### 为什么点击「清理工作区」会被拦截？

为避免误删未保存代码，清理工作区采用 **Fail-Closed（宁可拦截也不误删）** Git 安全守卫。遇到以下任一情况均会拒绝清理：
- 存在 **未提交改动** 或 **未推送提交**；
- 分支 **尚未合并到 `main` / `master`**（仅合并到 `develop` 同样会被拦截）；
- 目标是 **主分支工作区**（主工作区永不允许被看板移除）；
- Git 状态核验命令失败或超时。

你可以点击任务抽屉或侧边栏中的 Git 状态徽标（如「未合主分支」「已合 develop」「未提交」「未推送」），直接展开提交明细并在 Orca 中打开 Diff。

### 全宽看板的宿主工作区是如何工作的？什么时候需要配置 `boardWorkspaceName`？

全宽 `.mission-board` 标签页需要依托于 Orca 中的一个非 Git 文件夹工作区：
- **默认专用宿主**：`boardWorkspaceName` 留空时，插件始终使用专用的 `~/.mission-board` 文件夹工作区（首次打开自动创建并调用 `orca repo add --path ~/.mission-board --kind folder --json` 注册），绝不侵占你已有的其他普通文件夹工作区。
- **手动指定宿主**：如果你希望把 `Mission Board.mission-board` 放在某个指定的文件夹工作区内，将 `boardWorkspaceName` 设为该工作区名称即可。
- **CLI 不可用降级**：若 `orca` CLI 未加入 `PATH` 导致自动注册失败，可在 Orca 中手动添加 `~/.mission-board` 为本地文件夹工作区、配置 `boardWorkspaceName`，或先使用右侧边栏面板。

## 安全与最小权限设计

Mission Board 遵循最小权限原则：

- **零 Jira 凭证存储**：所有 Jira 访问均委托给 Orca 已鉴权的 `orca jira` CLI。
- **不申请 `terminal:send` 权限**：插件不会向已有终端注入任意 shell 按键指令。
- **Fail-Closed 清理守卫**：Git 核验失败或存在未提交/未推送/未合主干改动时一律拦截删除，且绝不删除主工作区。
- **本地笔记防路径穿越**：所有笔记的读写删操作均严格限制在解析后的 `notesDir` 目录内。
- **仅删除本地数据**：删除本地任务记录仅清理本地元数据、本地 `.md` 笔记及用户勾选的 feature 工作区，绝不修改或删除远端 Jira 单据。

`orca-plugin.json` 中声明的 9 项能力权限：

| 权限 | 用途 |
| --- | --- |
| `workspace:read` | 读取项目、工作区、分支、Agent 状态与终端列表。 |
| `workspace:write` | 切换工作区、聚焦终端、在 Orca 中打开文件与执行内置命令。 |
| `workspace:create` | 按仓库规范创建新的 Git Worktree。 |
| `agent:read` | 订阅 `agent.status.changed` 状态变更事件。 |
| `agent:launch` | 携带上下文或 Prompt 块启动/恢复 Coding Agent 会话。 |
| `history:read` | 展示各工作区最近的 Agent 会话历史。 |
| `storage:own` | 持久化看板元数据（列覆盖、交接断点、自定义任务、仓库规范）。 |
| `settings:own` | 读取插件设置项。 |
| `notifications:show` | 展示看板操作结果与错误提示通知。 |

## 本地开发与校验

```bash
# 校验清单、大小限制与声明文件
orca plugin validate . --json

# 检查贡献点、权限清单与内容哈希
orca plugin inspect . --json

# 运行单元测试与侧边栏组件测试
orca plugin test . --json

# 运行静态检查与侧边栏渲染核验
orca plugin check . --json

# 加载到正在运行的本地 Orca 实例进行联调
orca plugin dev load . --json
```

## 更新日志

查看 [CHANGELOG.md](./CHANGELOG.md) 了解版本变更历史。

## 开源协议

[MIT](./LICENSE)
