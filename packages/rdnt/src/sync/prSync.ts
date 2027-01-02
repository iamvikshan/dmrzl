/**
 * Pull/merge request mirroring with branch-existence checks and gitsync:meta
 * matching.
 */

import type { PullRequest, PullRequestConfig, SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { areLabelsEqual, combineLabels } from "../utils/labels"
import { neutralizeGitLabQuickActions } from "../utils/markdown"
import { appendSyncMeta, parseSyncMeta } from "../utils/syncMetadata"
import { syncComments } from "./socialSync"
import { emptyStepResult, type SyncStepResult } from "./types"

function formatPrBody(
  body: string,
  source: SyncClient,
  target: SyncClient,
  sourceNumber: number,
): string {
  const safeBody =
    target.platform === "gitlab" ? neutralizeGitLabQuickActions(body) : body
  return appendSyncMeta(safeBody, {
    platform: source.platform,
    type: "pr",
    id: sourceNumber,
  })
}

function desiredPrState(
  source: PullRequest,
  existing: PullRequest | undefined,
): "open" | "closed" | undefined {
  if (existing?.state === "merged") return undefined
  if (source.state === "merged") return "closed"
  return source.state ?? "open"
}

function recordPrError(
  result: SyncStepResult,
  label: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to sync ${label}: ${message}`)
  result.errors.push(`${label}: ${message}`)
}

async function updateExistingPr(
  target: SyncClient,
  pr: PullRequest,
  existing: PullRequest,
  desiredBody: string,
  desiredLabels: string[],
  state: "open" | "closed" | undefined,
  prResult: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<number> {
  const unchanged =
    existing.title === pr.title &&
    existing.description === desiredBody &&
    (state === undefined || existing.state === state) &&
    areLabelsEqual(existing.labels, desiredLabels)
  if (unchanged) {
    prResult.skipped += 1
    return existing.number
  }
  if (options.dryRun) {
    prResult.updated += 1
    return existing.number
  }
  try {
    const { state: _sourceState, ...prWithoutState } = pr
    await target.updatePullRequest(existing.number, {
      ...prWithoutState,
      description: desiredBody,
      labels: desiredLabels,
      ...(state ? { state } : {}),
    })
    prResult.updated += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordPrError(prResult, `PR #${existing.number}`, error, options.logger)
  }
  return existing.number
}

async function createNewPr(
  target: SyncClient,
  pr: PullRequest,
  desiredBody: string,
  desiredLabels: string[],
  state: "open" | "closed" | undefined,
  targetBranchNames: Set<string>,
  prResult: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<number | undefined> {
  if (
    !targetBranchNames.has(pr.sourceBranch) ||
    !targetBranchNames.has(pr.targetBranch)
  ) {
    options.logger?.warning(
      `skipping PR #${pr.number}: branch ${pr.sourceBranch} -> ${pr.targetBranch} missing on target`,
    )
    prResult.skipped += 1
    return undefined
  }
  if (options.dryRun) {
    prResult.created += 1
    // Placeholder target number after branch check so dry-run counts pending comment creations
    return 0
  }
  try {
    const { state: _sourceState, ...prWithoutState } = pr
    const createdNumber = await target.createPullRequest({
      ...prWithoutState,
      description: desiredBody,
      labels: desiredLabels,
      ...(state ? { state } : {}),
    })
    prResult.created += 1
    if (state === "closed") {
      try {
        await target.updatePullRequest(createdNumber, {
          ...prWithoutState,
          description: desiredBody,
          labels: desiredLabels,
          state: "closed",
        })
      } catch (error) {
        // INTENTIONAL: creation succeeded; record close failure and still return createdNumber
        recordPrError(
          prResult,
          `PR #${createdNumber} (close after create)`,
          error,
          options.logger,
        )
      }
    }
    return createdNumber
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordPrError(prResult, `PR #${pr.number}`, error, options.logger)
    return undefined
  }
}

export async function syncPullRequests(
  source: SyncClient,
  target: SyncClient,
  config: PullRequestConfig,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<{ pullRequests: SyncStepResult; comments: SyncStepResult }> {
  const prResult = emptyStepResult()
  const commentsResult = emptyStepResult()
  if (!config.enabled) {
    return { pullRequests: prResult, comments: commentsResult }
  }

  const includeComments = config.comments.enabled
  const [sourcePrs, targetPrs, targetBranches] = await Promise.all([
    source.fetchPullRequests({ includeComments }),
    target.fetchPullRequests({ includeComments }),
    target.fetchBranches({ includeProtected: true }),
  ])

  const targetBranchNames = new Set(targetBranches.map((b) => b.name))
  const targetBySourceId = new Map<number, PullRequest>()
  for (const existing of targetPrs) {
    const meta = parseSyncMeta(existing.description, {
      platform: source.platform,
      type: "pr",
    })
    if (meta) {
      targetBySourceId.set(meta.id, existing)
    }
  }

  for (const pr of sourcePrs) {
    if (
      parseSyncMeta(pr.description, { platform: target.platform, type: "pr" })
    ) {
      prResult.skipped += 1
      continue
    }

    const existing = targetBySourceId.get(pr.number)
    const desiredBody = formatPrBody(pr.description, source, target, pr.number)
    const desiredLabels = combineLabels(pr.labels)
    const state = desiredPrState(pr, existing)
    const targetNumber = existing
      ? await updateExistingPr(
          target,
          pr,
          existing,
          desiredBody,
          desiredLabels,
          state,
          prResult,
          options,
        )
      : await createNewPr(
          target,
          pr,
          desiredBody,
          desiredLabels,
          state,
          targetBranchNames,
          prResult,
          options,
        )

    if (includeComments && targetNumber !== undefined) {
      const synced = await syncComments({
        sourceComments: pr.comments ?? [],
        targetComments: existing?.comments ?? [],
        sourcePlatform: source.platform,
        targetPlatform: target.platform,
        targetItemNumber: targetNumber,
        config: config.comments,
        createComment: (num, body) => target.addPullRequestComment(num, body),
        updateComment: (num, id, body) =>
          target.updatePullRequestComment(num, id, body),
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.logger ? { logger: options.logger } : {}),
      })
      commentsResult.created += synced.created
      commentsResult.updated += synced.updated
      commentsResult.skipped += synced.skipped
      commentsResult.errors.push(...synced.errors)
    }
  }

  return { pullRequests: prResult, comments: commentsResult }
}
