import type { MissionCard } from './protocol'

export function buildPromptPreview(content: string, maxLength = 90): string {
  const firstLine =
    content
      .replace(/\r\n/g, '\n')
      .split('\n')
      .find((line) => line.trim().length > 0) ?? content
  return firstLine.trim().slice(0, maxLength)
}

export function buildNewSessionContextPrompt(
  card: Pick<MissionCard, 'key' | 'title' | 'worktrees'>
): string {
  const lines: string[] = [`【任务背景：${card.key}】${card.title}`]
  if (card.worktrees.length > 0) {
    lines.push('', '关联工作区：')
    for (const wt of card.worktrees) {
      lines.push(`- ${wt.repoName} | branch: ${wt.branch} | path: ${wt.path}`)
    }
  }
  return lines.join('\n').trim()
}
