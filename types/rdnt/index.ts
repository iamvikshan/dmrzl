/** Shared rdnt types (GitHub/GitLab sync engine contracts). */

export type Visibility = "public" | "internal" | "private"

export type Repository = {
  owner: string
  repo: string
  description?: string | null
  url?: string
  defaultBranch?: string | undefined
}

export type Comment = {
  id?: number
  body: string
  author?: string
  createdAt?: string
  updatedAt?: string
  sourceUrl?: string
}

export type PullRequest = {
  id?: number
  number: number
  title: string
  description: string
  sourceBranch: string
  targetBranch: string
  labels: string[]
  state?: "open" | "closed" | "merged"
  comments?: Comment[]
}

export type Issue = {
  number: number
  title: string
  body: string
  state?: "open" | "closed"
  labels: string[]
  comments?: Comment[]
  confidential?: boolean
}

export type Branch = {
  name: string
  sha: string
  protected: boolean
  lastCommitDate?: string
}

export type Tag = { name: string; commitSha: string; createdAt?: string }

export type ReleaseAsset = {
  name: string
  url: string
  size: number
  contentType: string
}

export type Release = {
  id: string
  tag: string
  name: string
  body: string
  draft: boolean
  prerelease: boolean
  createdAt: string
  publishedAt: string | null
  commitSha?: string
  assets: ReleaseAsset[]
}

export type BranchFilterOptions = {
  includeProtected?: boolean
  pattern?: string
}

export type CommentAttributionConfig = {
  includeAuthor: boolean
  includeTimestamp: boolean
  includeSourceLink: boolean
  format: "quoted" | "inline" | "minimal"
}

export type CommentSyncConfig = {
  enabled: boolean
  attribution: CommentAttributionConfig
  handleUpdates: boolean
  preserveFormatting: boolean
  syncReplies: boolean
}

export type BotBranchConfig = {
  strategy: "delete-orphaned" | "sync" | "skip"
  patterns: string[]
}

export type HistorySyncConfig = {
  enabled: boolean
  strategy: "merge-timelines" | "skip-diverged" | "force-match"
  createMergeCommits: boolean
  mergeMessage: string
}

export type BranchConfig = {
  enabled: boolean
  protected: boolean
  pattern: string
  historySync?: HistorySyncConfig | undefined
  botBranches?: BotBranchConfig | undefined
}

export type PullRequestConfig = {
  enabled: boolean
  autoMerge: boolean
  comments: CommentSyncConfig
}

export type IssueConfig = { enabled: boolean; comments: CommentSyncConfig }

export type ReleaseConfig = {
  enabled: boolean
  divergentCommitStrategy: "skip" | "create-anyway" | "point-to-latest"
  latestReleaseStrategy: "skip" | "point-to-latest" | "create-anyway"
  skipDrafts: boolean
  skipPreReleases: boolean
  pattern: string
  includeAssets: boolean
}

export type TagConfig = {
  enabled: boolean
  divergentCommitStrategy: "skip" | "create-anyway" | "point-to-latest"
  pattern: string
}

export type SyncConfig = {
  branches: BranchConfig
  pullRequests: PullRequestConfig
  issues: IssueConfig
  releases: ReleaseConfig
  tags: TagConfig
}

export type PlatformConfig = {
  enabled: boolean
  token?: string | undefined
  owner?: string | undefined
  repo?: string | undefined
  sync?: SyncConfig | undefined
}

export type GitLabPlatformConfig = PlatformConfig & {
  host?: string | undefined
  projectId?: number | null | undefined
}

export type RdntConfig = {
  github: PlatformConfig
  gitlab: GitLabPlatformConfig
}

export type UpdateBranchOptions = { force?: boolean }

export type SyncClient = {
  readonly platform: "github" | "gitlab"
  readonly repo: Repository
  getRepoInfo(): Promise<Repository>
  getVisibility(): Promise<Visibility>
  updateDescription(description: string): Promise<void>
  fetchBranches(filter?: BranchFilterOptions): Promise<Branch[]>
  createBranch(name: string, sha: string): Promise<void>
  deleteBranch(name: string): Promise<void>
  commitExists(sha: string): Promise<boolean>
  fetchTags(): Promise<Tag[]>
  createTag(tag: Tag): Promise<void>
  fetchReleases(): Promise<Release[]>
  createRelease(release: Release): Promise<Release>
  updateRelease(release: Release): Promise<void>
  downloadReleaseAsset(asset: ReleaseAsset): Promise<Uint8Array>
  uploadReleaseAsset(
    releaseId: string,
    asset: ReleaseAsset,
    content?: Uint8Array,
  ): Promise<void>
  fetchIssues(options?: { includeComments?: boolean }): Promise<Issue[]>
  createIssue(issue: Issue): Promise<number>
  updateIssue(number: number, issue: Issue): Promise<void>
  addIssueComment(issueNumber: number, body: string): Promise<number>
  updateIssueComment(
    issueNumber: number,
    commentId: number,
    body: string,
  ): Promise<void>
  fetchPullRequests(options?: {
    includeComments?: boolean
  }): Promise<PullRequest[]>
  createPullRequest(pr: PullRequest): Promise<number>
  updatePullRequest(number: number, pr: PullRequest): Promise<void>
  addPullRequestComment(prNumber: number, body: string): Promise<number>
  updatePullRequestComment(
    prNumber: number,
    commentId: number,
    body: string,
  ): Promise<void>
}
