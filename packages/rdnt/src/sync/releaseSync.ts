/**
 * Release mirroring with fail-closed draft filtering, asset sync, and
 * latest-release strategy.
 */

import type {
  Release,
  ReleaseAsset,
  ReleaseConfig,
  SyncClient,
} from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"
import { matchBranchPattern, validateBranchPattern } from "../config/schema"
import { createTargetCommitResolver } from "./commitResolution"
import { emptyStepResult, type SyncStepResult } from "./types"

function shouldSkipRelease(release: Release, config: ReleaseConfig): boolean {
  if (config.skipDrafts && release.draft) return true
  if (config.skipPreReleases && release.prerelease) return true
  return !matchBranchPattern(release.tag, config.pattern)
}

function releaseTimestamp(release: Release): number {
  const created = Date.parse(release.createdAt)
  if (!Number.isNaN(created)) return created
  const published = release.publishedAt ? Date.parse(release.publishedAt) : NaN
  return Number.isNaN(published) ? 0 : published
}

function findLatestRelease(releases: Release[]): Release | undefined {
  let latest: Release | undefined
  let latestTs = -Infinity
  for (const release of releases) {
    const ts = releaseTimestamp(release)
    if (ts > latestTs) {
      latest = release
      latestTs = ts
    }
  }
  return latest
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

async function syncReleaseAssets(
  source: SyncClient,
  target: SyncClient,
  releaseId: string,
  releaseTag: string,
  assets: ReleaseAsset[],
  result: SyncStepResult,
  options: { logger?: ScopedLogger },
): Promise<number> {
  let uploaded = 0
  for (const asset of assets) {
    try {
      if (target.platform === "github") {
        const content = await source.downloadReleaseAsset(asset)
        await target.uploadReleaseAsset(releaseId, asset, content)
      } else {
        await target.uploadReleaseAsset(releaseId, asset)
      }
      uploaded += 1
    } catch (error) {
      // INTENTIONAL: isolate per-asset failures so remaining assets and releases still sync
      recordError(
        result,
        `release "${releaseTag}" asset "${asset.name}"`,
        error,
        options.logger,
      )
    }
  }
  return uploaded
}

async function syncExistingRelease(
  source: SyncClient,
  target: SyncClient,
  release: Release,
  existing: Release,
  config: ReleaseConfig,
  result: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<void> {
  const metadataUnchanged =
    existing.name === release.name && existing.body === release.body
  const stateUnchanged =
    target.platform !== "github" ||
    (existing.draft === release.draft &&
      existing.prerelease === release.prerelease)
  const existingAssetNames = new Set(existing.assets.map((a) => a.name))
  const missingAssets = config.includeAssets
    ? release.assets.filter((a) => !existingAssetNames.has(a.name))
    : []

  if (metadataUnchanged && stateUnchanged && missingAssets.length === 0) {
    result.skipped += 1
    return
  }
  if (options.dryRun) {
    result.updated += 1
    return
  }

  let changed = false
  if (!metadataUnchanged || !stateUnchanged) {
    try {
      await target.updateRelease({ ...release, id: existing.id })
      changed = true
    } catch (error) {
      // INTENTIONAL: logged via scoped logger and recorded in result.errors
      recordError(result, `release "${release.tag}"`, error, options.logger)
    }
  }

  if (missingAssets.length > 0) {
    const uploaded = await syncReleaseAssets(
      source,
      target,
      existing.id,
      release.tag,
      missingAssets,
      result,
      options,
    )
    if (uploaded > 0) changed = true
  }

  if (changed) result.updated += 1
}

async function resolveReleaseCommit(
  release: Release,
  target: SyncClient,
  config: ReleaseConfig,
  isLatest: boolean,
  resolveLatestCommit: () => Promise<string | null>,
  logger?: ScopedLogger,
): Promise<{ proceed: true; commitSha?: string } | { proceed: false }> {
  const strategy = isLatest
    ? config.latestReleaseStrategy
    : config.divergentCommitStrategy
  if (strategy === "create-anyway" || !release.commitSha) {
    return release.commitSha
      ? { proceed: true, commitSha: release.commitSha }
      : { proceed: true }
  }
  const existsOnTarget = await target.commitExists(release.commitSha)
  if (existsOnTarget) return { proceed: true, commitSha: release.commitSha }

  if (strategy === "skip") {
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
  source: SyncClient,
  target: SyncClient,
  release: Release,
  config: ReleaseConfig,
  isLatest: boolean,
  resolveLatestCommit: () => Promise<string | null>,
  result: SyncStepResult,
  options: { dryRun?: boolean; logger?: ScopedLogger },
): Promise<void> {
  try {
    const resolved = await resolveReleaseCommit(
      release,
      target,
      config,
      isLatest,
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
    const created = await target.createRelease(payload)
    result.created += 1
    if (config.includeAssets && release.assets.length > 0) {
      await syncReleaseAssets(
        source,
        target,
        created.id,
        release.tag,
        release.assets,
        result,
        options,
      )
    }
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

  const [sourceReleases, targetReleases] = await Promise.all([
    source.fetchReleases(),
    target.fetchReleases(),
  ])
  const targetByTag = new Map<string, Release>(
    targetReleases.map((release) => [release.tag, release]),
  )
  const resolveLatestCommit = createTargetCommitResolver(target, options.logger)

  const eligible: Release[] = []
  for (const release of sourceReleases) {
    if (shouldSkipRelease(release, config)) {
      result.skipped += 1
    } else {
      eligible.push(release)
    }
  }
  const latestRelease = findLatestRelease(eligible)

  for (const release of eligible) {
    const existing = targetByTag.get(release.tag)
    if (existing) {
      await syncExistingRelease(
        source,
        target,
        release,
        existing,
        config,
        result,
        options,
      )
    } else {
      await syncNewRelease(
        source,
        target,
        release,
        config,
        release === latestRelease,
        resolveLatestCommit,
        result,
        options,
      )
    }
  }

  return result
}
