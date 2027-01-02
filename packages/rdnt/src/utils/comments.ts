/**
 * Attributed comment formatting with mention/ref escaping and quick-action
 * neutralization.
 */

import type { Comment, CommentSyncConfig } from "#types/rdnt"

import {
  closeUnclosedCodeFence,
  getCodeLines,
  neutralizeGitLabQuickActions,
} from "./markdown"
import { appendSyncMeta, type SyncPlatform } from "./syncMetadata"

function escapeProseSegment(segment: string): string {
  return segment.replaceAll(/@(\w+)/g, "\\@$1").replaceAll(/#(\d+)/g, "\\#$1")
}

/**
 * Escapes mentions and issue refs in prose while preserving inline code spans,
 * `<...>` autolinks, and inline link destinations.
 */
function escapeLinePreservingProtectedSpans(line: string): string {
  let out = ""
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === "`") {
      let tickEnd = i
      while (line[tickEnd] === "`") tickEnd += 1
      const fence = line.slice(i, tickEnd)
      const closeIdx = line.indexOf(fence, tickEnd)
      if (closeIdx !== -1) {
        out += line.slice(i, closeIdx + fence.length)
        i = closeIdx + fence.length
        continue
      }
      out += fence
      i = tickEnd
      continue
    }
    if (ch === "<") {
      const autolink = /^<(?:https?:\/\/|mailto:)[^>\s]+>/.exec(line.slice(i))
      if (autolink) {
        out += autolink[0]
        i += autolink[0].length
        continue
      }
    }
    if (ch === "]" && line[i + 1] === "(") {
      const dest = /^\]\((?:[^()\s]|\([^()]*\))*\)/.exec(line.slice(i))
      if (dest) {
        out += dest[0]
        i += dest[0].length
        continue
      }
    }
    const nextSpecial = line.slice(i + 1).search(/[`<\]]/)
    const end = nextSpecial === -1 ? line.length : i + 1 + nextSpecial
    out += escapeProseSegment(line.slice(i, end))
    i = end
  }
  return out
}

const REF_DEF_RE = /^[ ]{0,3}\[[^\]]+\]:[ \t]+/

function escapeMentionsAndRefs(body: string): string {
  if (!body) return body
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const codeLines = getCodeLines(normalized)
  return normalized
    .split("\n")
    .map((line, idx) =>
      codeLines.has(idx) || REF_DEF_RE.test(line)
        ? line
        : escapeLinePreservingProtectedSpans(line),
    )
    .join("\n")
}

function formatDateOnly(iso: string | undefined): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().split("T")[0] ?? null
}

function formatAuthorBadge(author: string | undefined): string {
  return `\`@${author ?? "unknown"}\``
}

function formatQuoted(
  comment: Comment,
  platformLabel: string,
  options: CommentSyncConfig,
): string {
  const author = options.attribution.includeAuthor
    ? formatAuthorBadge(comment.author)
    : "author"
  let header = `**Comment by ${author} on ${platformLabel}**`
  if (options.attribution.includeSourceLink && comment.sourceUrl) {
    header += ` ([original](${comment.sourceUrl}))`
  }

  const rawBody = options.preserveFormatting
    ? escapeMentionsAndRefs(comment.body)
    : comment.body
  const quotedBody = rawBody
    .replaceAll(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")

  const date = options.attribution.includeTimestamp
    ? formatDateOnly(comment.createdAt)
    : null
  const footer = date ? `\n\n*Synced from ${platformLabel} on ${date}*` : ""
  return `${header}\n\n${quotedBody}${footer}`
}

function formatInline(
  comment: Comment,
  platformLabel: string,
  options: CommentSyncConfig,
): string {
  const author = options.attribution.includeAuthor
    ? `**${formatAuthorBadge(comment.author)}** `
    : ""
  let prefix = `${author}(${platformLabel}): `
  if (options.attribution.includeSourceLink && comment.sourceUrl) {
    prefix += `([original](${comment.sourceUrl})) `
  }
  const body = options.preserveFormatting
    ? escapeMentionsAndRefs(comment.body)
    : comment.body
  return `${prefix}${body}`
}

function formatMinimal(comment: Comment, options: CommentSyncConfig): string {
  const body = options.preserveFormatting
    ? escapeMentionsAndRefs(comment.body)
    : comment.body
  const safeBody = closeUnclosedCodeFence(body)
  if (options.attribution.includeAuthor) {
    return `${safeBody}\n\n— ${formatAuthorBadge(comment.author)}`
  }
  return safeBody
}

export function formatSyncedComment(
  comment: Comment,
  sourcePlatform: SyncPlatform,
  options: CommentSyncConfig,
  neutralizeQuickActions = sourcePlatform === "github",
): string {
  const platformLabel = sourcePlatform === "github" ? "GitHub" : "GitLab"
  const safeComment: Comment = neutralizeQuickActions
    ? { ...comment, body: neutralizeGitLabQuickActions(comment.body) }
    : comment
  let formatted: string
  switch (options.attribution.format) {
    case "inline":
      formatted = formatInline(safeComment, platformLabel, options)
      break
    case "minimal":
      formatted = formatMinimal(safeComment, options)
      break
    default:
      formatted = formatQuoted(safeComment, platformLabel, options)
      break
  }

  if (safeComment.id !== undefined) {
    return appendSyncMeta(formatted, {
      platform: sourcePlatform,
      type: "comment",
      id: safeComment.id,
    })
  }
  return formatted
}
