/**
 * Branch mirroring using git push with explicit --force-with-lease expected
 * SHAs.
 */

import type { Branch, BranchConfig, SyncClient } from "#types/rdnt"

import { buildGitAuthEnv, execGit } from "../config/git"
import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern, PROTECTED_BRANCHES } from "../config/schema"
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
  historyStrategy: "merge-timelines" | "skip-diverged" | "force-match"
}

function isBotBranch(name: string, config: BranchConfig): boolean {
  if (PROTECTED_BRANCHES.includes(name)) return false
  const patterns = config.botBranches?.patterns ?? []
  return patterns.some((pattern) => matchBranchPattern(name, pattern))
}

function buildAuthUsername(platform: "github" | "gitlab"): string {
  return platform === "github" ? "x-access-token" : "oauth2"
}

function isNonFastForwardRejection(message: string): boolean {
  return /\[rejected\].*(?:non-fast-forward|fetch first)/i.test(message)
}

function shouldUseForceWithLease(
  ctx: PushContext,
  existing: Branch | undefined,
): boolean {
  if (existing?.protected) return false
  return (
    ctx.options.config.historySync?.enabled !== false ||
    ctx.historyStrategy === "force-match"
  )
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

async function isDivergentFromTarget(
  branchName: string,
  ctx: PushContext,
): Promise<boolean> {
  if (
    ctx.options.config.historySync?.enabled === false ||
    ctx.historyStrategy === "force-match"
  ) {
    return false
  }
  const targetRef = `refs/remotes/rdnt-target/${branchName}`
  const sourceRef = `refs/remotes/rdnt-source/${branchName}`
  const env = { ...ctx.baseEnv, ...ctx.targetAuthEnv }
  await execGit(
    [
      "fetch",
      ctx.options.targetRemoteUrl,
      `+refs/heads/${branchName}:${targetRef}`,
    ],
    { cwd: ctx.options.cwd, env, secrets: ctx.secrets },
  )
  try {
    await execGit(["merge-base", "--is-ancestor", targetRef, sourceRef], {
      cwd: ctx.options.cwd,
      env: ctx.baseEnv,
      secrets: ctx.secrets,
    })
    return false
  } catch (error) {
    // INTENTIONAL: exit code 1 from merge-base --is-ancestor means divergent; rethrow operational errors
    const message = error instanceof Error ? error.message : String(error)
    if (!/failed with exit code 1(?::|;)/.test(message)) {
      throw error
    }
    ctx.options.logger?.warning(
      `branch "${branchName}" diverged on target (strategy=${ctx.historyStrategy}): ${message}`,
    )
    return true
  }
}

async function executeBranchPush(
  branchName: string,
  existing: Branch | undefined,
  ctx: PushContext,
  result: SyncStepResult,
): Promise<void> {
  const { options, baseEnv, targetAuthEnv, secrets } = ctx
  const useForceWithLease = Boolean(
    existing && shouldUseForceWithLease(ctx, existing),
  )
  const refSpec = `refs/remotes/rdnt-source/${branchName}:refs/heads/${branchName}`
  const args =
    useForceWithLease && existing
      ? // Explicit expected remote SHA prevents clobbering concurrent target updates
        [
          "push",
          `--force-with-lease=refs/heads/${branchName}:${existing.sha}`,
          options.targetRemoteUrl,
          refSpec,
        ]
      : ["push", options.targetRemoteUrl, refSpec]

  try {
    await execGit(args, {
      cwd: options.cwd,
      env: { ...baseEnv, ...targetAuthEnv },
      secrets,
    })
  } catch (pushError) {
    // INTENTIONAL: classify fast-forward-only rejection as skipped when historySync is disabled
    const message =
      pushError instanceof Error ? pushError.message : String(pushError)
    if (existing && !useForceWithLease && isNonFastForwardRejection(message)) {
      const reason = existing.protected
        ? "protected target branch"
        : "historySync disabled"
      options.logger?.warning(
        `skipping non-fast-forward update for "${branchName}" (${reason}): ${message}`,
      )
      result.skipped += 1
      return
    }
    throw pushError
  }
  if (existing) result.updated += 1
  else result.created += 1
}

async function pushOneBranch(
  branch: Branch,
  existing: Branch | undefined,
  ctx: PushContext,
  result: SyncStepResult,
): Promise<void> {
  const { options, botStrategy } = ctx
  const skipBot =
    isBotBranch(branch.name, options.config) && botStrategy !== "sync"
  if (skipBot || existing?.sha === branch.sha) {
    result.skipped += 1
    return
  }
  if (existing?.protected && !options.config.protected) {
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
    if (existing && (await isDivergentFromTarget(branch.name, ctx))) {
      result.skipped += 1
      return
    }
    await executeBranchPush(branch.name, existing, ctx, result)
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordBranchError(result, `branch "${branch.name}"`, error, options.logger)
  }
}

async function deleteOrphanedBotBranches(
  targetBranches: readonly Branch[],
  sourceNames: Set<string>,
  ctx: PushContext,
  result: SyncStepResult,
): Promise<void> {
  const { options, baseEnv, targetAuthEnv, secrets } = ctx
  for (const targetBranch of targetBranches) {
    if (sourceNames.has(targetBranch.name) || targetBranch.protected) continue
    if (!isBotBranch(targetBranch.name, options.config)) continue
    if (options.dryRun) {
      result.deleted += 1
      continue
    }
    try {
      // Fail-closed lease deletion: never fall back to unconditional deleteBranch API
      await execGit(
        [
          "push",
          `--force-with-lease=refs/heads/${targetBranch.name}:${targetBranch.sha}`,
          options.targetRemoteUrl,
          `:refs/heads/${targetBranch.name}`,
        ],
        { cwd: options.cwd, env: { ...baseEnv, ...targetAuthEnv }, secrets },
      )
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
  const historyStrategy =
    options.config.historySync?.strategy ?? "merge-timelines"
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
    historyStrategy,
  }

  for (const branch of sourceBranches) {
    await pushOneBranch(branch, targetByName.get(branch.name), ctx, result)
  }

  if (botStrategy === "delete-orphaned") {
    await deleteOrphanedBotBranches(targetBranches, sourceNames, ctx, result)
  }

  return result
}
