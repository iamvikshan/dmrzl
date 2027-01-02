/** Comment mirroring matched idempotently by `gitsync:meta` markers. */

import type { Comment, CommentSyncConfig } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { formatSyncedComment } from "../utils/comments"
import { parseSyncMeta, type SyncPlatform } from "../utils/syncMetadata"
import { emptyStepResult, type SyncStepResult } from "./types"

export type SyncCommentsParams = {
  sourceComments: readonly Comment[]
  targetComments: readonly Comment[]
  sourcePlatform: SyncPlatform
  targetPlatform: SyncPlatform
  targetItemNumber: number
  config: CommentSyncConfig
  createComment: (itemNumber: number, body: string) => Promise<number>
  updateComment: (
    itemNumber: number,
    commentId: number,
    body: string,
  ) => Promise<void>
  dryRun?: boolean
  logger?: ScopedLogger
}

function recordCommentError(
  result: SyncStepResult,
  label: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to sync ${label}: ${message}`)
  result.errors.push(`${label}: ${message}`)
}

async function syncExistingComment(
  existing: Comment,
  formatted: string,
  params: SyncCommentsParams,
  result: SyncStepResult,
): Promise<void> {
  if (
    !params.config.handleUpdates ||
    existing.body === formatted ||
    existing.id === undefined
  ) {
    result.skipped += 1
    return
  }
  if (params.dryRun) {
    result.updated += 1
    return
  }
  try {
    await params.updateComment(params.targetItemNumber, existing.id, formatted)
    result.updated += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordCommentError(result, `comment ${existing.id}`, error, params.logger)
  }
}

async function syncNewComment(
  formatted: string,
  params: SyncCommentsParams,
  result: SyncStepResult,
): Promise<void> {
  if (params.dryRun) {
    result.created += 1
    return
  }
  try {
    await params.createComment(params.targetItemNumber, formatted)
    result.created += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordCommentError(
      result,
      `comment on #${params.targetItemNumber}`,
      error,
      params.logger,
    )
  }
}

export async function syncComments(
  params: SyncCommentsParams,
): Promise<SyncStepResult> {
  const result = emptyStepResult()
  if (!params.config.enabled) return result

  const targetBySourceId = new Map<number, Comment>()
  for (const existing of params.targetComments) {
    const meta = parseSyncMeta(existing.body, {
      platform: params.sourcePlatform,
      type: "comment",
    })
    if (meta) {
      targetBySourceId.set(meta.id, existing)
    }
  }

  const neutralize = params.targetPlatform === "gitlab"

  for (const comment of params.sourceComments) {
    // Skip comments that originated on the target to prevent echo loops
    if (
      parseSyncMeta(comment.body, {
        platform: params.targetPlatform,
        type: "comment",
      })
    ) {
      result.skipped += 1
      continue
    }

    const formatted = formatSyncedComment(
      comment,
      params.sourcePlatform,
      params.config,
      neutralize,
    )
    if (comment.id === undefined) {
      params.logger?.warning(
        `skipping comment on #${params.targetItemNumber}: missing source comment id`,
      )
      result.skipped += 1
      continue
    }

    const existing = targetBySourceId.get(comment.id)

    if (existing) {
      await syncExistingComment(existing, formatted, params, result)
    } else {
      await syncNewComment(formatted, params, result)
    }
  }

  return result
}
