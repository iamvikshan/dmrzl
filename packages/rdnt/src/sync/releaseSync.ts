/** Release mirroring with fail-closed draft filtering. */

import type { Release, ReleaseConfig, SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern } from "../config/schema"
import { emptyStepResult, type SyncStepResult } from "./types"

function shouldSkipRelease(release: Release, config: ReleaseConfig): boolean {
  if (config.skipDrafts && release.draft) return true
  if (config.skipPreReleases && release.prerelease) return true
  return !matchBranchPattern(release.tag, config.pattern)
}

function recordError(
  result: SyncStepResult,
  label: string,
  error: unknown,
  logger?: ScopedLogger,
): void {
  const message = error instanceof Error ? error.message : String(error)
  logger?.error(`failed to sync ${label}: ${message}`)
  result.errors.push(`${label}: ${message}`)
}

async function syncExistingRelease(
  target: SyncClient,
  release: Release,
  existing: Release,
  result: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<void> {
  if (existing.name === release.name && existing.body === release.body) {
    result.skipped += 1
    return
  }
  if (options.dryRun) {
    result.updated += 1
    return
  }
  try {
    await target.updateRelease({ ...release, id: existing.id })
    result.updated += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordError(result, `release "${release.tag}"`, error, options.logger)
  }
}

async function syncNewRelease(
  target: SyncClient,
  release: Release,
  config: ReleaseConfig,
  result: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<void> {
  if (config.divergentCommitStrategy === "skip" && release.commitSha) {
    const existsOnTarget = await target.commitExists(release.commitSha)
    if (!existsOnTarget) {
      options.logger?.warning(
        `skipping release "${release.tag}": commit ${release.commitSha} not found on target`,
      )
      result.skipped += 1
      return
    }
  }
  if (options.dryRun) {
    result.created += 1
    return
  }
  try {
    await target.createRelease(release)
    result.created += 1
  } catch (error) {
    // INTENTIONAL: logged via scoped logger and recorded in result.errors
    recordError(result, `release "${release.tag}"`, error, options.logger)
  }
}

export async function syncReleases(
  source: SyncClient,
  target: SyncClient,
  config: ReleaseConfig,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<SyncStepResult> {
  const result = emptyStepResult()
  if (!config.enabled) return result

  const [sourceReleases, targetReleases] = await Promise.all([
    source.fetchReleases(),
    target.fetchReleases(),
  ])
  const targetByTag = new Map<string, Release>(
    targetReleases.map((release) => [release.tag, release]),
  )

  for (const release of sourceReleases) {
    if (shouldSkipRelease(release, config)) {
      result.skipped += 1
      continue
    }
    const existing = targetByTag.get(release.tag)
    if (existing) {
      await syncExistingRelease(target, release, existing, result, options)
    } else {
      await syncNewRelease(target, release, config, result, options)
    }
  }

  return result
}
