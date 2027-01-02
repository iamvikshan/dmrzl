/**
 * Shared target commit resolution for `divergentCommitStrategy:
 * "point-to-latest"`.
 */

import type { SyncClient } from "#types/rdnt"

import type { ScopedLogger } from "../config/logger"

/**
 * Resolves the target repository's default branch head SHA once per sync run.
 * Strict fail-closed policy: returns `null` (caller warns and skips) when
 * `defaultBranch` is missing from `getRepoInfo()` or not found in target
 * branches.
 */
export function createTargetCommitResolver(
  target: SyncClient,
  logger?: ScopedLogger,
): () => Promise<string | null> {
  let cached: Promise<string | null> | undefined

  return () => {
    cached ??= (async () => {
      const info = await target.getRepoInfo()
      const defaultBranch = info.defaultBranch?.trim()
      if (!defaultBranch) {
        logger?.warning(
          `cannot resolve point-to-latest target commit: defaultBranch missing on target repo`,
        )
        return null
      }
      const branches = await target.fetchBranches({ includeProtected: true })
      const match = branches.find((branch) => branch.name === defaultBranch)
      if (!match?.sha) {
        logger?.warning(
          `cannot resolve point-to-latest target commit: default branch "${defaultBranch}" not found or has no SHA on target`,
        )
        return null
      }
      return match.sha
    })().catch((error: unknown) => {
      cached = undefined
      throw error
    })
    return cached
  }
}
