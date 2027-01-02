/** Idempotent `<!-- gitsync:meta ... -->` marker formatting and parsing. */

import { closeUnclosedCodeFence, getCodeLines } from "./markdown"

export type SyncPlatform = "github" | "gitlab"
export type SyncEntityType = "issue" | "pr" | "comment"

export type SyncMeta = {
  platform: SyncPlatform
  type: SyncEntityType
  id: number
}

const META_LINE_RE =
  /^[ \t]*<!--[ \t]*gitsync:meta[ \t]+platform=(github|gitlab)[ \t]+type=(issue|pr|comment)[ \t]+id=(\d+)[ \t]*-->[ \t]*$/

export function formatSyncMeta(meta: SyncMeta): string {
  return `<!-- gitsync:meta platform=${meta.platform} type=${meta.type} id=${meta.id} -->`
}

/**
 * Parses the first valid gitsync:meta marker outside fenced/indented code
 * blocks.
 */
export function parseSyncMeta(
  body: string,
  expected?: Partial<Pick<SyncMeta, "platform" | "type">>,
): SyncMeta | null {
  if (!body) return null
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const codeLines = getCodeLines(normalized)
  const lines = normalized.split("\n")

  for (let i = 0; i < lines.length; i++) {
    if (codeLines.has(i)) continue
    const match = META_LINE_RE.exec(lines[i] ?? "")
    if (!match) continue
    const platform = match[1] as SyncPlatform
    const type = match[2] as SyncEntityType
    const id = Number(match[3])
    if (expected?.platform && platform !== expected.platform) continue
    if (expected?.type && type !== expected.type) continue
    if (!Number.isInteger(id) || id < 0) continue
    return { platform, type, id }
  }
  return null
}

/**
 * Removes all gitsync:meta lines outside code blocks for idempotent equality
 * comparisons. Preserves trailing spaces inside content lines.
 */
export function stripSyncMetaLines(body: string): string {
  if (!body) return ""
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const codeLines = getCodeLines(normalized)
  return normalized
    .split("\n")
    .filter((line, idx) => codeLines.has(idx) || !META_LINE_RE.test(line))
    .join("\n")
    .replace(/\n+$/, "")
}

/**
 * Safely appends a gitsync:meta marker after closing any unclosed CommonMark
 * code fence.
 */
export function appendSyncMeta(body: string, meta: SyncMeta): string {
  const clean = stripSyncMetaLines(body)
  const safe = closeUnclosedCodeFence(clean)
  const marker = formatSyncMeta(meta)
  return safe.length > 0 ? `${safe}\n${marker}` : marker
}
