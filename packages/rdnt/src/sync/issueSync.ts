/**
 * Issue mirroring with fail-closed confidential exclusion and gitsync:meta
 * matching.
 */

import type { Issue, IssueConfig, SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { areLabelsEqual, combineLabels } from "../utils/labels"
import { neutralizeGitLabQuickActions } from "../utils/markdown"
import { appendSyncMeta, parseSyncMeta } from "../utils/syncMetadata"
import { syncComments } from "./socialSync"
import { emptyStepResult, type SyncStepResult } from "./types"

function formatIssueBody(
  body: string,
  source: SyncClient,
  target: SyncClient,
  sourceNumber: number,
): string {
  const safeBody =
    target.platform === "gitlab" ? neutralizeGitLabQuickActions(body) : body
  return appendSyncMeta(safeBody, {
    platform: source.platform,
    type: "issue",
    id: sourceNumber,
  })
}

function recordIssueError(
  result: SyncStepResult,
  label: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to sync ${label}: ${message}`)
  result.errors.push(`${label}: ${message}`)
}

async function upsertIssue(
  source: SyncClient,
  target: SyncClient,
  issue: Issue,
  existing: Issue | undefined,
  issuesResult: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<number | undefined> {
  const desiredBody = formatIssueBody(issue.body, source, target, issue.number)
  const desiredLabels = combineLabels(issue.labels)
  const desiredState = issue.state ?? "open"

  if (existing) {
    const unchanged =
      existing.title === issue.title &&
      existing.body === desiredBody &&
      (existing.state ?? "open") === desiredState &&
      areLabelsEqual(existing.labels, desiredLabels)
    if (unchanged) {
      issuesResult.skipped += 1
      return existing.number
    }
    if (options.dryRun) {
      issuesResult.updated += 1
      return existing.number
    }
    try {
      await target.updateIssue(existing.number, {
        ...issue,
        body: desiredBody,
        labels: desiredLabels,
        state: desiredState,
      })
      issuesResult.updated += 1
    } catch (error) {
      // INTENTIONAL: logged via scoped logger and recorded in result.errors
      recordIssueError(
        issuesResult,
        `issue #${existing.number}`,
        error,
        options.logger,
      )
    }
    return existing.number
  }

  if (options.dryRun) {
    issuesResult.created += 1
    // Placeholder target number so dry-run still counts pending comment creations
    return 0
  }
  try {
    const createdNumber = await target.createIssue({
      ...issue,
      body: desiredBody,
      labels: desiredLabels,
      state: desiredState,
    })
    issuesResult.created += 1
    if (desiredState === "closed") {
      try {
        await target.updateIssue(createdNumber, {
          ...issue,
          body: desiredBody,
          labels: desiredLabels,
          state: "closed",
        })
      } catch (error) {
        // INTENTIONAL: creation succeeded; record close failure and still return createdNumber
        recordIssueError(
          issuesResult,
          `issue #${createdNumber} (close after create)`,
          error,
          options.logger,
        )
      }
    }
    return createdNumber
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordIssueError(
      issuesResult,
      `issue #${issue.number}`,
      error,
      options.logger,
    )
    return undefined
  }
}

export async function syncIssues(
  source: SyncClient,
  target: SyncClient,
  config: IssueConfig,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<{ issues: SyncStepResult; comments: SyncStepResult }> {
  const issuesResult = emptyStepResult()
  const commentsResult = emptyStepResult()
  if (!config.enabled) {
    return { issues: issuesResult, comments: commentsResult }
  }

  const includeComments = config.comments.enabled
  const [sourceIssues, targetIssues] = await Promise.all([
    source.fetchIssues({ includeComments }),
    target.fetchIssues({ includeComments }),
  ])

  const targetBySourceId = new Map<number, Issue>()
  for (const existing of targetIssues) {
    const meta = parseSyncMeta(existing.body, {
      platform: source.platform,
      type: "issue",
    })
    if (meta) {
      targetBySourceId.set(meta.id, existing)
    }
  }

  for (const issue of sourceIssues) {
    // Fail-closed: never mirror confidential GitLab issues
    if (
      issue.confidential ||
      parseSyncMeta(issue.body, { platform: target.platform, type: "issue" })
    ) {
      issuesResult.skipped += 1
      continue
    }

    const existing = targetBySourceId.get(issue.number)
    const targetNumber = await upsertIssue(
      source,
      target,
      issue,
      existing,
      issuesResult,
      options,
    )

    if (includeComments && targetNumber !== undefined) {
      const synced = await syncComments({
        sourceComments: issue.comments ?? [],
        targetComments: existing?.comments ?? [],
        sourcePlatform: source.platform,
        targetPlatform: target.platform,
        targetItemNumber: targetNumber,
        config: config.comments,
        createComment: (num, body) => target.addIssueComment(num, body),
        updateComment: (num, id, body) =>
          target.updateIssueComment(num, id, body),
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.logger ? { logger: options.logger } : {}),
      })
      commentsResult.created += synced.created
      commentsResult.updated += synced.updated
      commentsResult.skipped += synced.skipped
      commentsResult.errors.push(...synced.errors)
    }
  }

  return { issues: issuesResult, comments: commentsResult }
}
