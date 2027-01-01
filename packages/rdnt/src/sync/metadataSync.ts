/** Repository description mirroring. */

import type { SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"

export async function syncDescription(
  source: SyncClient,
  target: SyncClient,
  options: { dryRun?: boolean; logger?: ScopedLogger } = {},
): Promise<{ updated: boolean }> {
  const [sourceInfo, targetInfo] = await Promise.all([
    source.getRepoInfo(),
    target.getRepoInfo(),
  ])
  const desired = sourceInfo.description?.trim() ?? ""
  const current = targetInfo.description?.trim() ?? ""
  if (desired === current || desired.length === 0) {
    return { updated: false }
  }
  if (options.dryRun) {
    options.logger?.info(`[dry-run] would update target description`)
    return { updated: true }
  }
  await target.updateDescription(desired)
  options.logger?.info(`updated target description`)
  return { updated: true }
}
