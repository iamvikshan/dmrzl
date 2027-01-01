/**
 * Branch mirroring using git push with explicit --force-with-lease expected
 * SHAs.
 */

import type { Branch, BranchConfig, SyncClient } from "#types/rdnt"

import { buildGitAuthEnv, execGit } from "../config/git"
import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern } from "../config/schema"
import { emptyStepResult, type SyncStepResult } from "./types"

export type BranchSyncOptions = {
  sourceClient: SyncClient
  targetClient: SyncClient
  sourceRemoteUrl: string
  targetRemoteUrl: string
  sourceToken?: string | undefined
  targetToken?: string | undefined
  config: BranchConfig
  cwd: string
  gitEnv?: Record<string, string | undefined>
  dryRun?: boolean
  logger?: ScopedLogger
}

type PushContext = {
  options: BranchSyncOptions
  baseEnv: Record<string, string | undefined>
  targetAuthEnv: Record<string, string | undefined>
  secrets: string[]
  botStrategy: "skip" | "sync" | "delete-orphaned"
}

function isBotBranch(name: string, config: BranchConfig): boolean {
  const patterns = config.botBranches?.patterns ?? []
  return patterns.some((pattern) => matchBranchPattern(name, pattern))
}

function buildAuthUsername(platform: "github" | "gitlab"): string {
  return platform === "github" ? "x-access-token" : "oauth2"
}

function recordBranchError(
  result: SyncStepResult,
  label: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to ${label}: ${message}`)
  result.errors.push(`${label}: ${message}`)
}

async function pushOneBranch(
  branch: Branch,
  existing: Branch | undefined,
  ctx: PushContext,
  result: SyncStepResult,
): Promise<void> {
  const { options, baseEnv, targetAuthEnv, secrets, botStrategy } = ctx
  if (isBotBranch(branch.name, options.config) && botStrategy === "skip") {
    result.skipped += 1
    return
  }
  if (existing?.sha === branch.sha) {
    result.skipped += 1
    return
  }
  if (existing?.protected) {
    options.logger?.warning(`skipping protected target branch "${branch.name}"`)
    result.skipped += 1
    return
  }
  if (options.dryRun) {
    if (existing) result.updated += 1
    else result.created += 1
    return
  }

  try {
    const refSpec = `refs/remotes/rdnt-source/${branch.name}:refs/heads/${branch.name}`
    const args = existing
      ? // Explicit expected remote SHA prevents clobbering concurrent target updates
        [
          "push",
          `--force-with-lease=refs/heads/${branch.name}:${existing.sha}`,
          options.targetRemoteUrl,
          refSpec,
        ]
      : ["push", options.targetRemoteUrl, refSpec]
    await execGit(args, {
      cwd: options.cwd,
      env: { ...baseEnv, ...targetAuthEnv },
      secrets,
    })
    if (existing) result.updated += 1
    else result.created += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordBranchError(result, `branch "${branch.name}"`, error, options.logger)
  }
}

async function deleteOrphanedBotBranches(
  targetBranches: readonly Branch[],
  sourceNames: Set<string>,
  options: BranchSyncOptions,
  result: SyncStepResult,
): Promise<void> {
  for (const targetBranch of targetBranches) {
    if (sourceNames.has(targetBranch.name) || targetBranch.protected) continue
    if (!isBotBranch(targetBranch.name, options.config)) continue
    if (options.dryRun) {
      result.deleted += 1
      continue
    }
    try {
      await options.targetClient.deleteBranch(targetBranch.name)
      result.deleted += 1
    } catch (error) {
      // INTENTIONAL: logged via scoped logger and recorded in result.errors
      recordBranchError(
        result,
        `delete "${targetBranch.name}"`,
        error,
        options.logger,
      )
    }
  }
}

export async function syncBranches(
  options: BranchSyncOptions,
): Promise<SyncStepResult> {
  const result = emptyStepResult()
  if (!options.config.enabled) return result

  const [sourceBranches, targetBranches] = await Promise.all([
    options.sourceClient.fetchBranches({
      includeProtected: options.config.protected,
      pattern: options.config.pattern,
    }),
    // Always load target protection flags so protected target branches are skipped even when config.protected is false
    options.targetClient.fetchBranches({
      includeProtected: true,
      pattern: options.config.pattern,
    }),
  ])

  const targetByName = new Map<string, Branch>(
    targetBranches.map((branch) => [branch.name, branch]),
  )
  const botStrategy = options.config.botBranches?.strategy ?? "delete-orphaned"
  const sourceNamesSource =
    botStrategy === "delete-orphaned" && !options.config.protected
      ? await options.sourceClient.fetchBranches({
          includeProtected: true,
          pattern: options.config.pattern,
        })
      : sourceBranches
  const sourceNames = new Set(sourceNamesSource.map((b) => b.name))
  const secrets = [options.sourceToken, options.targetToken].filter(
    (token): token is string => Boolean(token),
  )
  const baseEnv: Record<string, string | undefined> = options.gitEnv
    ? { ...options.gitEnv }
    : { ...process.env }

  const sourceAuthEnv = buildGitAuthEnv(
    options.sourceRemoteUrl,
    buildAuthUsername(options.sourceClient.platform),
    options.sourceToken,
    options.logger,
    baseEnv,
  )
  const targetAuthEnv = buildGitAuthEnv(
    options.targetRemoteUrl,
    buildAuthUsername(options.targetClient.platform),
    options.targetToken,
    options.logger,
    baseEnv,
  )

  if (!options.dryRun) {
    await execGit(
      [
        "fetch",
        "--prune",
        options.sourceRemoteUrl,
        "+refs/heads/*:refs/remotes/rdnt-source/*",
      ],
      { cwd: options.cwd, env: { ...baseEnv, ...sourceAuthEnv }, secrets },
    )
  }

  const ctx: PushContext = {
    options,
    baseEnv,
    targetAuthEnv,
    secrets,
    botStrategy,
  }

  for (const branch of sourceBranches) {
    await pushOneBranch(branch, targetByName.get(branch.name), ctx, result)
  }

  if (botStrategy === "delete-orphaned") {
    await deleteOrphanedBotBranches(
      targetBranches,
      sourceNames,
      options,
      result,
    )
  }

  return result
}
