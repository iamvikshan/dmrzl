/** Release mirroring with fail-closed draft filtering. */

import type { Release, ReleaseConfig, SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import {
  DEFAULT_LATEST_RELEASE_STRATEGY,
  matchBranchPattern,
  validateBranchPattern,
} from "../config/schema"
import { createTargetCommitResolver } from "./commitResolution"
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
  const metadataUnchanged =
    existing.name === release.name && existing.body === release.body
  const stateUnchanged =
    target.platform !== "github" ||
    (existing.draft === release.draft &&
      existing.prerelease === release.prerelease)
  if (metadataUnchanged && stateUnchanged) {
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

async function resolveReleaseCommit(
  release: Release,
  target: SyncClient,
  config: ReleaseConfig,
  resolveLatestCommit: () => Promise<string | null>,
  logger?: ScopedLogger,
): Promise<{ proceed: true; commitSha?: string } | { proceed: false }> {
  if (
    config.divergentCommitStrategy === "create-anyway" ||
    !release.commitSha
  ) {
    return release.commitSha
      ? { proceed: true, commitSha: release.commitSha }
      : { proceed: true }
  }
  const existsOnTarget = await target.commitExists(release.commitSha)
  if (existsOnTarget) return { proceed: true, commitSha: release.commitSha }

  if (config.divergentCommitStrategy === "skip") {
    logger?.warning(
      `skipping release "${release.tag}": commit ${release.commitSha} not found on target`,
    )
    return { proceed: false }
  }
  const latestSha = await resolveLatestCommit()
  return latestSha
    ? { proceed: true, commitSha: latestSha }
    : { proceed: false }
}

async function syncNewRelease(
  target: SyncClient,
  release: Release,
  config: ReleaseConfig,
  resolveLatestCommit: () => Promise<string | null>,
  result: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<void> {
  try {
    const resolved = await resolveReleaseCommit(
      release,
      target,
      config,
      resolveLatestCommit,
      options.logger,
    )
    if (!resolved.proceed) {
      result.skipped += 1
      return
    }
    if (options.dryRun) {
      result.created += 1
      return
    }
    const payload: Release = resolved.commitSha
      ? { ...release, commitSha: resolved.commitSha }
      : release
    await target.createRelease(payload)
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

  const patternCheck = validateBranchPattern(config.pattern)
  if (!patternCheck.ok) {
    const message = `invalid release pattern "${config.pattern}": ${patternCheck.message}`
    options.logger?.error(message)
    result.errors.push(message)
    return result
  }

  if (config.latestReleaseStrategy !== DEFAULT_LATEST_RELEASE_STRATEGY) {
    options.logger?.warning(
      `releases.latestReleaseStrategy="${config.latestReleaseStrategy}" is not implemented yet; deferred to PR 4`,
    )
  }

  const [sourceReleases, targetReleases] = await Promise.all([
    source.fetchReleases(),
    target.fetchReleases(),
  ])
  const targetByTag = new Map<string, Release>(
    targetReleases.map((release) => [release.tag, release]),
  )
  const resolveLatestCommit = createTargetCommitResolver(target, options.logger)

  for (const release of sourceReleases) {
    if (shouldSkipRelease(release, config)) {
      result.skipped += 1
      continue
    }
    const existing = targetByTag.get(release.tag)
    if (existing) {
      await syncExistingRelease(target, release, existing, result, options)
    } else {
      await syncNewRelease(
        target,
        release,
        config,
        resolveLatestCommit,
        result,
        options,
      )
    }
  }

  return result
}
