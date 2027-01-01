/** Top-level sync orchestrator returning structured counts and errors. */

import type { SyncClient, SyncConfig } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { syncBranches } from "./branchSync"
import { syncIssues } from "./issueSync"
import { syncDescription } from "./metadataSync"
import { syncPullRequests } from "./prSync"
import { syncReleases } from "./releaseSync"
import { syncTags } from "./tagSync"
import { emptyStepResult, type SyncReport } from "./types"

export type RunSyncOptions = {
  sourceClient: SyncClient
  targetClient: SyncClient
  sourceRemoteUrl: string
  targetRemoteUrl: string
  sourceToken?: string | undefined
  targetToken?: string | undefined
  config: SyncConfig
  cwd: string
  gitEnv?: Record<string, string | undefined>
  dryRun?: boolean
  logger?: ScopedLogger
}

export async function runSync(options: RunSyncOptions): Promise<SyncReport> {
  const stepOpts = {
    ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  }

  const description = await syncDescription(
    options.sourceClient,
    options.targetClient,
    stepOpts,
  )
  const branches = await syncBranches({
    sourceClient: options.sourceClient,
    targetClient: options.targetClient,
    sourceRemoteUrl: options.sourceRemoteUrl,
    targetRemoteUrl: options.targetRemoteUrl,
    sourceToken: options.sourceToken,
    targetToken: options.targetToken,
    config: options.config.branches,
    cwd: options.cwd,
    ...(options.gitEnv ? { gitEnv: options.gitEnv } : {}),
    ...stepOpts,
  })
  const tags = await syncTags(
    options.sourceClient,
    options.targetClient,
    options.config.tags,
    stepOpts,
  )
  const releases = await syncReleases(
    options.sourceClient,
    options.targetClient,
    options.config.releases,
    stepOpts,
  )
  const issueOut = await syncIssues(
    options.sourceClient,
    options.targetClient,
    options.config.issues,
    stepOpts,
  )
  const prOut = await syncPullRequests(
    options.sourceClient,
    options.targetClient,
    options.config.pullRequests,
    stepOpts,
  )

  const comments = emptyStepResult()
  comments.created = issueOut.comments.created + prOut.comments.created
  comments.updated = issueOut.comments.updated + prOut.comments.updated
  comments.deleted = issueOut.comments.deleted + prOut.comments.deleted
  comments.skipped = issueOut.comments.skipped + prOut.comments.skipped
  comments.errors.push(...issueOut.comments.errors, ...prOut.comments.errors)

  return {
    descriptionUpdated: description.updated,
    branches,
    tags,
    releases,
    issues: issueOut.issues,
    pullRequests: prOut.pullRequests,
    comments,
  }
}

export { syncBranches } from "./branchSync"
export { syncIssues } from "./issueSync"
export { syncDescription } from "./metadataSync"
export { syncPullRequests } from "./prSync"
export { syncReleases } from "./releaseSync"
export { syncComments } from "./socialSync"
export { syncTags } from "./tagSync"
export type { SyncReport, SyncStepResult } from "./types"
