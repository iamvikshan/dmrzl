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

function escapeMentionsAndRefs(body: string): string {
  if (!body) return body
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const codeLines = getCodeLines(normalized)
  return normalized
    .split("\n")
    .map((line, idx) =>
      codeLines.has(idx)
        ? line
        : line.replaceAll(/@(\w+)/g, "\\@$1").replaceAll(/#(\d+)/g, "\\#$1"),
    )
    .join("\n")
}

function formatDateOnly(iso: string | undefined): string | null {
  if (!iso) return null
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString().split("T")[0] ?? null
}

function formatQuoted(
  comment: Comment,
  platformLabel: string,
  options: CommentSyncConfig,
): string {
  const author = options.attribution.includeAuthor
    ? `@${comment.author ?? "unknown"}`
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
    ? `**@${comment.author ?? "unknown"}** `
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
    return `${safeBody}\n\n— @${comment.author ?? "unknown"}`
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
