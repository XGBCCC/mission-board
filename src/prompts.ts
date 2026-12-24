import { t, type UiLocale } from './i18n.ts'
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
  card: Pick<MissionCard, 'key' | 'title' | 'worktrees'>,
  locale: UiLocale = 'en'
): string {
  const lines: string[] = [
    t(locale, 'prompt.context.header', { key: card.key, title: card.title })
  ]
  if (card.worktrees.length > 0) {
    lines.push('', t(locale, 'prompt.context.worktrees'))
    for (const wt of card.worktrees) {
      lines.push(`- ${wt.repoName} | branch: ${wt.branch} | path: ${wt.path}`)
    }
  }
  return lines.join('\n').trim()
}
