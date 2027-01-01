/** Tag parity mirroring respecting pattern filters and divergence strategy. */

import type { SyncClient, Tag, TagConfig } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern } from "../config/schema"
import { emptyStepResult, type SyncStepResult } from "./types"

export async function syncTags(
  source: SyncClient,
  target: SyncClient,
  config: TagConfig,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<SyncStepResult> {
  const result = emptyStepResult()
  if (!config.enabled) return result

  const [sourceTags, targetTags] = await Promise.all([
    source.fetchTags(),
    target.fetchTags(),
  ])
  const targetByName = new Map<string, Tag>(
    targetTags.map((tag) => [tag.name, tag]),
  )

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

    if (config.divergentCommitStrategy === "skip") {
      const existsOnTarget = await target.commitExists(tag.commitSha)
      if (!existsOnTarget) {
        options.logger?.warning(
          `skipping tag "${tag.name}": commit ${tag.commitSha} not found on target`,
        )
        result.skipped += 1
        continue
      }
    }

    if (options.dryRun) {
      result.created += 1
      continue
    }

    try {
      await target.createTag(tag)
      result.created += 1
    } catch (error) {
      // INTENTIONAL: logged via scoped logger and recorded in result.errors
      const message = error instanceof Error ? error.message : String(error)
      options.logger?.error(`failed to create tag "${tag.name}": ${message}`)
      result.errors.push(`tag "${tag.name}": ${message}`)
    }
  }

  return result
}
