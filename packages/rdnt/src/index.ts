/** @dmrzl/rdnt — Bun-native, GraphQL-first GitHub/GitLab sync engine. */

export type { UpdateBranchOptions } from "#types/rdnt"

export { GitHubClient, type GitHubClientOptions } from "./clients/github"
export { GitLabClient, type GitLabClientOptions } from "./clients/gitlab"
export {
  ApiError,
  type FetchLike,
  type GraphQLPage,
  HttpClient,
  type HttpClientOptions,
} from "./clients/http"
export {
  assertSafeEndpointUrl,
  buildGitAuthEnv,
  buildGitHubRemoteUrl,
  buildGitLabRemoteUrl,
  execGit,
  formatGitLabHost,
  redactSecrets,
} from "./config/git"
export {
  loadConfig,
  type LoadConfigOptions,
  parseYamlConfig,
} from "./config/loader"
export { createLogger, type ScopedLogger } from "./config/logger"
export {
  BOT_BRANCH_DEFAULTS,
  ConfigSchema,
  getDefaultConfig,
  matchBranchPattern,
  PROTECTED_BRANCHES,
  validateBranchPattern,
} from "./config/schema"
export {
  runSync,
  type RunSyncOptions,
  syncBranches,
  syncComments,
  syncDescription,
  syncIssues,
  syncPullRequests,
  syncReleases,
  syncTags,
  type SyncReport,
  type SyncStepResult,
} from "./sync"
export { formatSyncedComment } from "./utils/comments"
export { mapWithConcurrency } from "./utils/concurrency"
export { areLabelsEqual, combineLabels } from "./utils/labels"
export {
  closeUnclosedCodeFence,
  neutralizeGitLabQuickActions,
} from "./utils/markdown"
export {
  appendSyncMeta,
  formatSyncMeta,
  parseSyncMeta,
  stripSyncMetaLines,
  type SyncEntityType,
  type SyncMeta,
  type SyncPlatform,
} from "./utils/syncMetadata"
