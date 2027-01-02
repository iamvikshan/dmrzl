/** Tag parity mirroring respecting pattern filters and divergence strategy. */

import type { SyncClient, Tag, TagConfig } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern, validateBranchPattern } from "../config/schema"
import { createTargetCommitResolver } from "./commitResolution"
import { emptyStepResult, type SyncStepResult } from "./types"

function recordTagError(
  result: SyncStepResult,
  tagName: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to sync tag "${tagName}": ${message}`)
  result.errors.push(`tag "${tagName}": ${message}`)
}

async function resolveTagCommit(
  tag: Tag,
  target: SyncClient,
  config: TagConfig,
  resolveLatestCommit: () => Promise<string | null>,
  logger?: ScopedLogger,
): Promise<string | null> {
  if (config.divergentCommitStrategy === "create-anyway") {
    return tag.commitSha
  }
  const existsOnTarget = await target.commitExists(tag.commitSha)
  if (existsOnTarget) return tag.commitSha

  if (config.divergentCommitStrategy === "skip") {
    logger?.warning(
      `skipping tag "${tag.name}": commit ${tag.commitSha} not found on target`,
    )
    return null
  }
  return resolveLatestCommit()
}

export async function syncTags(
  source: SyncClient,
  target: SyncClient,
  config: TagConfig,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<SyncStepResult> {
  const result = emptyStepResult()
  if (!config.enabled) return result

  const patternCheck = validateBranchPattern(config.pattern)
  if (!patternCheck.ok) {
    const message = `invalid tag pattern "${config.pattern}": ${patternCheck.message}`
    options.logger?.error(message)
    result.errors.push(message)
    return result
  }

  const [sourceTags, targetTags] = await Promise.all([
    source.fetchTags(),
    target.fetchTags(),
  ])
  const targetByName = new Map<string, Tag>(
    targetTags.map((tag) => [tag.name, tag]),
  )
  const resolveLatestCommit = createTargetCommitResolver(target, options.logger)

  for (const tag of sourceTags) {
    if (!matchBranchPattern(tag.name, config.pattern)) {
      result.skipped += 1
      continue
    }
    const existing = targetByName.get(tag.name)
    if (existing) {
      if (existing.commitSha !== tag.commitSha) {
        options.logger?.warning(
          `tag "${tag.name}" diverges between source (${tag.commitSha}) and target (${existing.commitSha}); skipping`,
        )
      }
      result.skipped += 1
      continue
    }

    try {
      const targetSha = await resolveTagCommit(
        tag,
        target,
        config,
        resolveLatestCommit,
        options.logger,
      )
      if (!targetSha) {
        result.skipped += 1
        continue
      }
      if (options.dryRun) {
        result.created += 1
        continue
      }
      await target.createTag({ ...tag, commitSha: targetSha })
      result.created += 1
    } catch (error) {
      // INTENTIONAL: logged via scoped logger and recorded in result.errors
      recordTagError(result, tag.name, error, options.logger)
    }
  }

  return result
}
