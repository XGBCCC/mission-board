import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { t, type UiLocale } from './i18n.ts'
import { buildPromptPreview } from './prompts.ts'
import type {
  MissionNote,
  PromptBlock,
  SaveMissionNoteInput,
  SaveMissionNoteResult
} from './protocol'

const PROMPTS_HEADING_RE = /^##\s+Prompts[ \t]*$/m

export function resolveNotesDir(configuredDir?: string, homeDir: string = os.homedir()): string {
  const trimmed = (configuredDir ?? '').trim()
  if (!trimmed) {
    return path.join(homeDir, '.mission-board', 'notes')
  }
  if (trimmed === '~') {
    return homeDir
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2))
  }
  return path.resolve(trimmed)
}

export function toSafeNoteFileName(missionKey: string): string {
  const trimmed = missionKey.trim()
  if (!trimmed) return ''
  // Reject explicit traversal patterns outright
  if (trimmed.includes('..') || trimmed.includes('\0')) {
    return ''
  }
  const safeStem = trimmed
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
  if (!safeStem || safeStem === '.' || safeStem === '..') {
    return ''
  }
  return `${safeStem}.md`
}

export function resolveSafeNotePath(dirPath: string, fileName: string): string | null {
  if (!dirPath.trim() || !fileName.trim()) return null
  if (
    fileName.includes('..') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('\0') ||
    fileName.startsWith('.') ||
    !fileName.endsWith('.md') ||
    path.basename(fileName) !== fileName
  ) {
    return null
  }
  const resolvedDir = path.resolve(dirPath)
  const resolvedFile = path.resolve(resolvedDir, fileName)
  if (
    path.dirname(resolvedFile) !== resolvedDir ||
    !resolvedFile.startsWith(resolvedDir + path.sep)
  ) {
    return null
  }
  return resolvedFile
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string
      } catch {
        return trimmed.slice(1, -1)
      }
    }
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

function formatYamlValue(value: string): string {
  const clean = value.replace(/\r?\n/g, ' ').trim()
  if (!clean) return '""'
  if (/[:#"'`{}[\],&*?|>!%@\\\s]/.test(clean)) {
    return JSON.stringify(clean)
  }
  return clean
}

export function parseFrontmatter(content: string): {
  fields: Record<string, string>
  body: string
} {
  const normalized = content.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (!match) {
    return { fields: {}, body: normalized }
  }
  const raw = match[1]
  const body = normalized.slice(match[0].length)
  const fields: Record<string, string> = {}
  for (const line of raw.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const k = line.slice(0, colon).trim()
    const v = unquoteYamlValue(line.slice(colon + 1))
    if (k) fields[k] = v
  }
  return { fields, body }
}

function parsePromptSection(section: string): PromptBlock[] {
  const blocks: PromptBlock[] = []
  const lines = section.replace(/\r\n/g, '\n').split('\n')
  let pendingTitle: string | undefined
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const headingMatch = /^###\s+(.+?)\s*$/.exec(line)
    if (headingMatch) {
      pendingTitle = headingMatch[1].trim()
      i += 1
      continue
    }

    const fenceMatch = /^(`{3,})[^\n]*$/.exec(line.trimEnd())
    if (fenceMatch) {
      const fence = fenceMatch[1]
      const closeRe = new RegExp(`^${fence}[ \\t]*$`)
      const bodyLines: string[] = []
      i += 1
      while (i < lines.length && !closeRe.test(lines[i].trimEnd())) {
        bodyLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // skip closing fence
      const content = bodyLines.join('\n').trim()
      if (content) {
        const idx = blocks.length + 1
        blocks.push({
          id: `p${idx}`,
          ...(pendingTitle ? { title: pendingTitle } : {}),
          preview: buildPromptPreview(content),
          content
        })
      }
      pendingTitle = undefined
      continue
    }

    i += 1
  }

  return blocks
}

function pickFence(content: string): string {
  const matches = content.match(/`{3,}/g)
  const maxLen = matches ? Math.max(...matches.map((m) => m.length)) : 0
  return '`'.repeat(Math.max(3, maxLen + 1))
}

export function serializeMissionNote(note: {
  key: string
  docUrl?: string
  notes: string
  promptBlocks: Array<{ title?: string; content: string }>
  updatedAt: number
}): string {
  const fmLines = ['---', `key: ${formatYamlValue(note.key)}`]
  const cleanDocUrl = (note.docUrl ?? '').trim()
  if (cleanDocUrl) {
    fmLines.push(`docUrl: ${formatYamlValue(cleanDocUrl)}`)
  }
  fmLines.push(`updatedAt: ${new Date(note.updatedAt).toISOString()}`, '---')

  const sections: string[] = [fmLines.join('\n')]
  const cleanNotes = note.notes.replace(/\r\n/g, '\n').trim()
  if (cleanNotes) {
    sections.push(cleanNotes)
  }

  const validBlocks = note.promptBlocks
    .map((b) => ({
      title: b.title?.trim() || undefined,
      content: b.content.replace(/\r\n/g, '\n').trim()
    }))
    .filter((b) => b.content.length > 0)

  if (validBlocks.length > 0) {
    const promptParts: string[] = ['## Prompts']
    for (const block of validBlocks) {
      const fence = pickFence(block.content)
      if (block.title) {
        promptParts.push(`### ${block.title}\n\n${fence}text\n${block.content}\n${fence}`)
      } else {
        promptParts.push(`${fence}text\n${block.content}\n${fence}`)
      }
    }
    sections.push(promptParts.join('\n\n'))
  }

  return `${sections.join('\n\n')}\n`
}

export function parseMissionNote(
  fileName: string,
  filePath: string,
  content: string,
  mtimeMs: number
): MissionNote | null {
  const { fields, body } = parseFrontmatter(content)
  const stem = fileName.replace(/\.md$/i, '').trim()
  const key = (fields.key || stem).trim()
  if (!key) return null

  const normalizedBody = body.replace(/\r\n/g, '\n')
  const headingMatch = PROMPTS_HEADING_RE.exec(normalizedBody)
  let notes = ''
  let promptBlocks: PromptBlock[] = []

  if (headingMatch) {
    notes = normalizedBody.slice(0, headingMatch.index).trim()
    const promptSection = normalizedBody.slice(headingMatch.index + headingMatch[0].length)
    promptBlocks = parsePromptSection(promptSection)
  } else {
    notes = normalizedBody.trim()
  }

  const parsedUpdatedAt = fields.updatedAt ? Date.parse(fields.updatedAt) : Number.NaN
  const updatedAt = Number.isFinite(parsedUpdatedAt) ? Math.max(parsedUpdatedAt, mtimeMs) : mtimeMs

  return {
    key,
    fileName,
    filePath,
    docUrl: (fields.docUrl || '').trim(),
    notes,
    promptBlocks,
    updatedAt
  }
}

interface CachedNoteEntry {
  mtimeMs: number
  size: number
  parsed: MissionNote | null
}

const noteCache = new Map<string, CachedNoteEntry>()

export function clearNotesCache(): void {
  noteCache.clear()
}

export async function scanMissionNotes(
  dirPath: string,
  locale: UiLocale = 'en'
): Promise<{ notes: MissionNote[]; warning?: string }> {
  const resolvedDir = path.resolve(dirPath)
  let entries: string[]
  try {
    entries = await fs.readdir(resolvedDir)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      return { notes: [] }
    }
    const msg = err instanceof Error ? err.message : String(err)
    return {
      notes: [],
      warning: t(locale, 'worker.notesReadFailed', { dir: resolvedDir, error: msg })
    }
  }

  const notes: MissionNote[] = []
  const seenPaths = new Set<string>()

  await Promise.all(
    entries
      .filter((name) => name.endsWith('.md') && !name.startsWith('.'))
      .map(async (fileName) => {
        const filePath = resolveSafeNotePath(resolvedDir, fileName)
        if (!filePath) return
        seenPaths.add(filePath)
        try {
          const stat = await fs.lstat(filePath)
          if (!stat.isFile() || stat.isSymbolicLink()) return
          const cached = noteCache.get(filePath)
          let parsed: MissionNote | null
          if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            parsed = cached.parsed
          } else {
            const content = await fs.readFile(filePath, 'utf8')
            parsed = parseMissionNote(fileName, filePath, content, stat.mtimeMs)
            noteCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, parsed })
          }
          if (parsed) notes.push(parsed)
        } catch {
          // Ignore single unreadable note file
        }
      })
  )

  for (const key of noteCache.keys()) {
    if (key.startsWith(resolvedDir + path.sep) && !seenPaths.has(key)) {
      noteCache.delete(key)
    }
  }

  notes.sort((a, b) => b.updatedAt - a.updatedAt)
  return { notes }
}

export async function saveMissionNote(
  dirPath: string,
  input: SaveMissionNoteInput,
  locale: UiLocale = 'en'
): Promise<SaveMissionNoteResult> {
  const missionKey = input.missionKey.trim()
  const fileName = toSafeNoteFileName(missionKey)
  if (!missionKey || !fileName) {
    return { ok: false, message: t(locale, 'note.invalidKey') }
  }

  const resolvedDir = path.resolve(dirPath)
  const filePath = resolveSafeNotePath(resolvedDir, fileName)
  if (!filePath) {
    return { ok: false, message: t(locale, 'note.invalidPath') }
  }

  const docUrl = (input.docUrl ?? '').trim()
  const notes = (input.notes ?? '').replace(/\r\n/g, '\n').trim()
  const cleanedBlocks: PromptBlock[] = (input.promptBlocks ?? [])
    .map((b, idx) => {
      const content = (b.content ?? '').replace(/\r\n/g, '\n').trim()
      const title = b.title?.trim() || undefined
      const id = b.id?.trim() || `p${idx + 1}`
      return {
        id,
        ...(title ? { title } : {}),
        preview: buildPromptPreview(content),
        content
      }
    })
    .filter((b) => b.content.length > 0)

  // Lazy-create rule: never write empty note files; delete existing file if all fields cleared
  if (!docUrl && !notes && cleanedBlocks.length === 0) {
    const del = await deleteMissionNote(resolvedDir, missionKey)
    return {
      ok: true,
      filePath,
      deleted: del.deleted,
      note: null,
      message: del.deleted ? t(locale, 'note.clearedDeleted') : t(locale, 'note.emptyNotCreated')
    }
  }

  const now = Date.now()
  const content = serializeMissionNote({
    key: missionKey,
    docUrl,
    notes,
    promptBlocks: cleanedBlocks,
    updatedAt: now
  })

  await fs.mkdir(resolvedDir, { recursive: true })
  try {
    const existing = await fs.lstat(filePath)
    if (existing.isSymbolicLink() || !existing.isFile()) {
      return { ok: false, filePath, message: t(locale, 'note.notRegularFile') }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    if (code !== 'ENOENT') {
      return {
        ok: false,
        filePath,
        message: t(locale, 'note.statFailed', {
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }
  }
  await fs.writeFile(filePath, content, 'utf8')
  const stat = await fs.lstat(filePath)
  const note: MissionNote = {
    key: missionKey,
    fileName,
    filePath,
    docUrl,
    notes,
    promptBlocks: cleanedBlocks,
    updatedAt: Math.max(now, stat.mtimeMs)
  }
  noteCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, parsed: note })

  return {
    ok: true,
    filePath,
    deleted: false,
    note,
    message: t(locale, 'note.saved')
  }
}

export async function ensureMissionNoteFile(
  dirPath: string,
  missionKey: string,
  createIfMissing: boolean,
  title?: string,
  locale: UiLocale = 'en'
): Promise<{ ok: boolean; exists: boolean; filePath?: string; message?: string }> {
  const cleanKey = missionKey.trim()
  const fileName = toSafeNoteFileName(cleanKey)
  if (!cleanKey || !fileName) {
    return { ok: false, exists: false, message: t(locale, 'note.invalidKey') }
  }

  const resolvedDir = path.resolve(dirPath)
  const filePath = resolveSafeNotePath(resolvedDir, fileName)
  if (!filePath) {
    return { ok: false, exists: false, message: t(locale, 'note.invalidPath') }
  }

  try {
    const stat = await fs.lstat(filePath)
    if (stat.isFile() && !stat.isSymbolicLink()) {
      return { ok: true, exists: true, filePath }
    }
    return { ok: false, exists: false, message: t(locale, 'note.notRegularFile') }
  } catch {
    if (!createIfMissing) {
      return { ok: false, exists: false, filePath, message: t(locale, 'note.missingFile') }
    }
  }

  const now = Date.now()
  const starterNotes = title?.trim() ? `# ${cleanKey} - ${title.trim()}` : `# ${cleanKey}`
  const content = serializeMissionNote({
    key: cleanKey,
    notes: starterNotes,
    promptBlocks: [],
    updatedAt: now
  })
  await fs.mkdir(resolvedDir, { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
  clearNotesCache()
  return { ok: true, exists: true, filePath }
}

export async function deleteMissionNote(
  dirPath: string,
  missionKey: string
): Promise<{ deleted: boolean; deletedFiles: string[] }> {
  const cleanKey = missionKey.trim()
  const canonicalName = toSafeNoteFileName(cleanKey)
  if (!cleanKey || !canonicalName) {
    return { deleted: false, deletedFiles: [] }
  }

  const resolvedDir = path.resolve(dirPath)
  let entries: string[]
  try {
    entries = await fs.readdir(resolvedDir)
  } catch {
    return { deleted: false, deletedFiles: [] }
  }

  const normalizedUpper = cleanKey.toUpperCase()
  const deletedFiles: string[] = []

  for (const fileName of entries) {
    const filePath = resolveSafeNotePath(resolvedDir, fileName)
    if (!filePath) continue

    try {
      const stat = await fs.lstat(filePath)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
    } catch {
      continue
    }

    let matched = fileName.toLowerCase() === canonicalName.toLowerCase()
    if (!matched) {
      try {
        const content = await fs.readFile(filePath, 'utf8')
        const { fields } = parseFrontmatter(content)
        if (fields.key && fields.key.trim().toUpperCase() === normalizedUpper) {
          matched = true
        }
      } catch {
        continue
      }
    }

    if (!matched) continue

    try {
      await fs.unlink(filePath)
      noteCache.delete(filePath)
      deletedFiles.push(fileName)
    } catch {
      // ignore concurrent unlink
    }
  }

  return {
    deleted: deletedFiles.length > 0,
    deletedFiles
  }
}
