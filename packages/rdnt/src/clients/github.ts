/** GraphQL-first GitHub client (REST for writes only). */

import type {
  Branch,
  BranchFilterOptions,
  Comment,
  Issue,
  PullRequest,
  Release,
  ReleaseAsset,
  Repository,
  SyncClient,
  Tag,
  UpdateBranchOptions,
  Visibility,
} from "#types/rdnt"

import { assertSafeEndpointUrl } from "../config/git"
import { createLogger, type ScopedLogger } from "../config/logger"
import { matchBranchPattern } from "../config/schema"
import { type FetchLike, type GraphQLPage, HttpClient } from "./http"

export type GitHubClientOptions = {
  token: string
  repo: Repository
  apiBaseUrl?: string
  uploadsBaseUrl?: string
  graphqlUrl?: string
  fetchFn?: FetchLike
  logger?: ScopedLogger
}

type GhRepoQuery = {
  repository: {
    description: string | null
    isPrivate: boolean
    url: string
    defaultBranchRef?: { name: string } | null
  } | null
}

type GhBranchNode = {
  name: string
  branchProtectionRule: { id: string } | null
  target: { oid?: string; committedDate?: string } | null
}

type GhBranchesQuery = {
  repository: { refs: GraphQLPage<GhBranchNode> } | null
}

type GhTagNode = {
  name: string
  target: {
    oid?: string
    committedDate?: string
    target?: { oid?: string; committedDate?: string }
  } | null
}

type GhTagsQuery = { repository: { refs: GraphQLPage<GhTagNode> } | null }

type GhAssetNode = {
  name: string
  downloadUrl: string
  size: number
  contentType: string
}

type GhReleaseNode = {
  databaseId: number | null
  id: string
  tagName: string
  name: string | null
  description: string | null
  isDraft: boolean
  isPrerelease: boolean
  createdAt: string
  publishedAt: string | null
  tagCommit: { oid: string } | null
  releaseAssets: GraphQLPage<GhAssetNode>
}

type GhReleasesQuery = {
  repository: { releases: GraphQLPage<GhReleaseNode> } | null
}

type GhCommentNode = {
  databaseId: number | null
  body: string
  createdAt: string
  updatedAt: string
  url: string
  author: { login: string } | null
}

type GhLabelNode = { name: string }

type GhIssueNode = {
  id: string
  number: number
  title: string
  body: string
  state: "OPEN" | "CLOSED"
  labels: GraphQLPage<GhLabelNode>
  comments?: GraphQLPage<GhCommentNode>
}

type GhIssuesQuery = { repository: { issues: GraphQLPage<GhIssueNode> } | null }

type GhPrNode = {
  id: string
  databaseId: number | null
  number: number
  title: string
  body: string
  state: "OPEN" | "CLOSED" | "MERGED"
  headRefName: string
  baseRefName: string
  labels: GraphQLPage<GhLabelNode>
  comments?: GraphQLPage<GhCommentNode>
}

type GhPrsQuery = { repository: { pullRequests: GraphQLPage<GhPrNode> } | null }

type GhNodeQuery<T> = { node: T | null }

const COMMENT_FIELDS =
  "databaseId body createdAt updatedAt url author { login }"

function mapGhComment(node: GhCommentNode): Comment {
  return {
    ...(node.databaseId !== null ? { id: node.databaseId } : {}),
    body: node.body,
    ...(node.author?.login ? { author: node.author.login } : {}),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    sourceUrl: node.url,
  }
}

function deriveUploadsBaseUrl(apiBaseUrl: string): string {
  const parsed = assertSafeEndpointUrl(apiBaseUrl)
  if (parsed.hostname === "api.github.com") {
    return "https://uploads.github.com"
  }
  const trimmed = parsed.toString().replace(/\/+$/, "")
  return trimmed.endsWith("/api/v3")
    ? `${trimmed.slice(0, -"/api/v3".length)}/api/uploads`
    : trimmed
}

export class GitHubClient implements SyncClient {
  readonly platform = "github" as const
  readonly repo: Repository
  private readonly http: HttpClient
  private readonly uploadsBaseUrl: string
  private readonly log: ScopedLogger

  constructor(options: GitHubClientOptions) {
    if (!options.token) {
      throw new Error("GitHub token is required to initialize GitHubClient")
    }
    const apiBaseUrl = options.apiBaseUrl ?? "https://api.github.com"
    this.repo = options.repo
    this.log = options.logger ?? createLogger("github")
    this.uploadsBaseUrl = options.uploadsBaseUrl
      ? assertSafeEndpointUrl(options.uploadsBaseUrl)
          .toString()
          .replace(/\/+$/, "")
      : deriveUploadsBaseUrl(apiBaseUrl)
    this.http = new HttpClient({
      baseUrl: apiBaseUrl,
      graphqlUrl: options.graphqlUrl ?? "https://api.github.com/graphql",
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
    })
  }

  private repoPath(suffix = ""): string {
    const base = `repos/${encodeURIComponent(this.repo.owner)}/${encodeURIComponent(this.repo.repo)}`
    return suffix ? `${base}/${suffix.replace(/^\/+/, "")}` : base
  }

  private async paginateNodeField<TNode, TContainer>(
    nodeId: string,
    query: string,
    selectField: (
      data: GhNodeQuery<TContainer>,
    ) => GraphQLPage<TNode> | null | undefined,
    initialPage: GraphQLPage<TNode>,
  ): Promise<TNode[]> {
    if (!initialPage.pageInfo.hasNextPage) return initialPage.nodes
    const rest = await this.http.paginateGraphQL<
      GhNodeQuery<TContainer>,
      TNode
    >(query, { id: nodeId }, selectField, {
      initialCursor: initialPage.pageInfo.endCursor,
    })
    return [...initialPage.nodes, ...rest]
  }

  private fetchRemainingLabels(
    nodeId: string,
    typeName: "Issue" | "PullRequest",
    initialPage: GraphQLPage<GhLabelNode>,
  ): Promise<GhLabelNode[]> {
    return this.paginateNodeField<
      GhLabelNode,
      { labels?: GraphQLPage<GhLabelNode> }
    >(
      nodeId,
      `query($id: ID!, $cursor: String) {
        node(id: $id) {
          ... on ${typeName} {
            labels(first: 50, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { name }
            }
          }
        }
      }`,
      (data) => data.node?.labels,
      initialPage,
    )
  }

  private fetchRemainingComments(
    nodeId: string,
    typeName: "Issue" | "PullRequest",
    initialPage: GraphQLPage<GhCommentNode>,
  ): Promise<GhCommentNode[]> {
    return this.paginateNodeField<
      GhCommentNode,
      { comments?: GraphQLPage<GhCommentNode> }
    >(
      nodeId,
      `query($id: ID!, $cursor: String) {
        node(id: $id) {
          ... on ${typeName} {
            comments(first: 100, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { ${COMMENT_FIELDS} }
            }
          }
        }
      }`,
      (data) => data.node?.comments,
      initialPage,
    )
  }

  async setIssueLabels(
    number: number,
    labels: readonly string[],
  ): Promise<void> {
    await this.http.rest("PUT", this.repoPath(`issues/${number}/labels`), {
      labels,
    })
  }

  async getRepoInfo(): Promise<Repository> {
    const data = await this.http.graphql<GhRepoQuery>(
      `query($owner: String!, $repo: String!) {
        repository(owner: $owner, name: $repo) {
          description
          isPrivate
          url
          defaultBranchRef { name }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
    )
    const info = data.repository
    if (!info) {
      throw new Error(
        `GitHub repository ${this.repo.owner}/${this.repo.repo} not found; verify owner, repo, and token access.`,
      )
    }
    const defaultBranch = info.defaultBranchRef?.name
    return {
      ...this.repo,
      description: info.description,
      url: info.url,
      ...(defaultBranch ? { defaultBranch } : {}),
    }
  }

  async getVisibility(): Promise<Visibility> {
    try {
      const data = await this.http.graphql<GhRepoQuery>(
        `query($owner: String!, $repo: String!) {
          repository(owner: $owner, name: $repo) { isPrivate }
        }`,
        { owner: this.repo.owner, repo: this.repo.repo },
      )
      return data.repository?.isPrivate === false ? "public" : "private"
    } catch (error) {
      // INTENTIONAL: fail-closed to private visibility when GitHub API lookup fails
      this.log.warning(
        `failed to read GitHub visibility for ${this.repo.owner}/${this.repo.repo}, defaulting to private: ${error instanceof Error ? error.message : String(error)}`,
      )
      return "private"
    }
  }

  async updateDescription(description: string): Promise<void> {
    await this.http.rest("PATCH", this.repoPath(), { description })
  }

  async fetchBranches(filter?: BranchFilterOptions): Promise<Branch[]> {
    const nodes = await this.http.paginateGraphQL<
      GhBranchesQuery,
      GhBranchNode
    >(
      `query($owner: String!, $repo: String!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          refs(refPrefix: "refs/heads/", first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              name
              branchProtectionRule { id }
              target { ... on Commit { oid committedDate } }
            }
          }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
      (data) => data.repository?.refs,
    )

    const branches: Branch[] = []
    for (const node of nodes) {
      const isProtected = node.branchProtectionRule !== null
      if (filter?.includeProtected === false && isProtected) continue
      if (!matchBranchPattern(node.name, filter?.pattern)) continue
      branches.push({
        name: node.name,
        sha: node.target?.oid ?? "",
        protected: isProtected,
        ...(node.target?.committedDate
          ? { lastCommitDate: node.target.committedDate }
          : {}),
      })
    }
    return branches
  }

  async createBranch(name: string, sha: string): Promise<void> {
    await this.http.rest("POST", this.repoPath("git/refs"), {
      ref: `refs/heads/${name}`,
      sha,
    })
  }

  async updateBranch(
    name: string,
    sha: string,
    options?: UpdateBranchOptions,
  ): Promise<void> {
    await this.http.rest(
      "PATCH",
      this.repoPath(`git/refs/heads/${encodeURIComponent(name)}`),
      { sha, force: options?.force ?? false },
    )
  }

  async deleteBranch(name: string): Promise<void> {
    await this.http.rest(
      "DELETE",
      this.repoPath(`git/refs/heads/${encodeURIComponent(name)}`),
    )
  }

  async commitExists(sha: string): Promise<boolean> {
    const data = await this.http.graphql<{
      repository: { object: { oid: string } | null } | null
    }>(
      `query($owner: String!, $repo: String!, $sha: GitObjectID!) {
        repository(owner: $owner, name: $repo) {
          object(oid: $sha) { oid }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo, sha },
    )
    if (!data.repository) {
      throw new Error(
        `GitHub repository ${this.repo.owner}/${this.repo.repo} not found during commit lookup; verify repo and token access.`,
      )
    }
    return data.repository.object?.oid === sha
  }

  async fetchTags(): Promise<Tag[]> {
    const nodes = await this.http.paginateGraphQL<GhTagsQuery, GhTagNode>(
      `query($owner: String!, $repo: String!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          refs(refPrefix: "refs/tags/", first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              name
              target {
                ... on Commit { oid committedDate }
                ... on Tag { target { ... on Commit { oid committedDate } } }
              }
            }
          }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
      (data) => data.repository?.refs,
    )

    return nodes.map((node) => {
      const oid = node.target?.oid ?? node.target?.target?.oid ?? ""
      const createdAt =
        node.target?.committedDate ?? node.target?.target?.committedDate
      return {
        name: node.name,
        commitSha: oid,
        ...(createdAt ? { createdAt } : {}),
      }
    })
  }

  async createTag(tag: Tag): Promise<void> {
    await this.http.rest("POST", this.repoPath("git/refs"), {
      ref: `refs/tags/${tag.name}`,
      sha: tag.commitSha,
    })
  }

  async fetchReleases(): Promise<Release[]> {
    const nodes = await this.http.paginateGraphQL<
      GhReleasesQuery,
      GhReleaseNode
    >(
      `query($owner: String!, $repo: String!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          releases(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id databaseId tagName name description isDraft isPrerelease
              createdAt publishedAt
              tagCommit { oid }
              releaseAssets(first: 100) {
                pageInfo { hasNextPage endCursor }
                nodes { name downloadUrl size contentType }
              }
            }
          }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
      (data) => data.repository?.releases,
    )

    const releases: Release[] = []
    for (const node of nodes) {
      const assets = await this.paginateNodeField<
        GhAssetNode,
        { releaseAssets?: GraphQLPage<GhAssetNode> }
      >(
        node.id,
        `query($id: ID!, $cursor: String) {
          node(id: $id) {
            ... on Release {
              releaseAssets(first: 100, after: $cursor) {
                pageInfo { hasNextPage endCursor }
                nodes { name downloadUrl size contentType }
              }
            }
          }
        }`,
        (data) => data.node?.releaseAssets,
        node.releaseAssets,
      )
      releases.push({
        id: String(node.databaseId ?? node.id),
        tag: node.tagName,
        name: node.name ?? node.tagName,
        body: node.description ?? "",
        draft: node.isDraft,
        prerelease: node.isPrerelease,
        createdAt: node.createdAt,
        publishedAt: node.publishedAt,
        ...(node.tagCommit?.oid ? { commitSha: node.tagCommit.oid } : {}),
        assets: assets.map((asset) => ({
          name: asset.name,
          url: asset.downloadUrl,
          size: asset.size,
          contentType: asset.contentType,
        })),
      })
    }
    return releases
  }

  async createRelease(release: Release): Promise<Release> {
    const created = await this.http.rest<{ id: number; tag_name: string }>(
      "POST",
      this.repoPath("releases"),
      {
        tag_name: release.tag,
        name: release.name,
        body: release.body,
        draft: release.draft,
        prerelease: release.prerelease,
        ...(release.commitSha ? { target_commitish: release.commitSha } : {}),
      },
    )
    return { ...release, id: String(created.id) }
  }

  async updateRelease(release: Release): Promise<void> {
    await this.http.rest("PATCH", this.repoPath(`releases/${release.id}`), {
      tag_name: release.tag,
      name: release.name,
      body: release.body,
      draft: release.draft,
      prerelease: release.prerelease,
    })
  }

  async downloadReleaseAsset(asset: ReleaseAsset): Promise<Uint8Array> {
    return this.http.downloadBinary(asset.url, {
      Accept: "application/octet-stream",
    })
  }

  async uploadReleaseAsset(
    releaseId: string,
    asset: ReleaseAsset,
    content?: Uint8Array,
  ): Promise<void> {
    if (!content) {
      throw new Error(
        `Binary content is required to upload GitHub release asset "${asset.name}"`,
      )
    }
    const url = `${this.uploadsBaseUrl}/${this.repoPath(`releases/${encodeURIComponent(releaseId)}/assets`)}?name=${encodeURIComponent(asset.name)}`
    await this.http.uploadBinary(
      url,
      content,
      asset.contentType || "application/octet-stream",
    )
  }

  async fetchIssues(
    options: { includeComments?: boolean } = {},
  ): Promise<Issue[]> {
    const includeComments = options.includeComments ?? false
    const commentsFragment = includeComments
      ? `comments(first: 100) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } }`
      : ""

    const nodes = await this.http.paginateGraphQL<GhIssuesQuery, GhIssueNode>(
      `query($owner: String!, $repo: String!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          issues(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id number title body state
              labels(first: 50) { pageInfo { hasNextPage endCursor } nodes { name } }
              ${commentsFragment}
            }
          }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
      (data) => data.repository?.issues,
    )

    const issues: Issue[] = []
    for (const node of nodes) {
      const labels = await this.fetchRemainingLabels(
        node.id,
        "Issue",
        node.labels,
      )
      const comments =
        includeComments && node.comments
          ? (
              await this.fetchRemainingComments(node.id, "Issue", node.comments)
            ).map(mapGhComment)
          : undefined
      issues.push({
        number: node.number,
        title: node.title,
        body: node.body,
        state: node.state === "CLOSED" ? "closed" : "open",
        labels: labels.map((l) => l.name),
        ...(includeComments ? { comments: comments ?? [] } : {}),
      })
    }
    return issues
  }

  async createIssue(issue: Issue): Promise<number> {
    const created = await this.http.rest<{ number: number }>(
      "POST",
      this.repoPath("issues"),
      { title: issue.title, body: issue.body, labels: issue.labels },
    )
    return created.number
  }

  async updateIssue(number: number, issue: Issue): Promise<void> {
    await this.http.rest("PATCH", this.repoPath(`issues/${number}`), {
      title: issue.title,
      body: issue.body,
      labels: issue.labels,
      ...(issue.state ? { state: issue.state } : {}),
    })
  }

  async addIssueComment(issueNumber: number, body: string): Promise<number> {
    const created = await this.http.rest<{ id: number }>(
      "POST",
      this.repoPath(`issues/${issueNumber}/comments`),
      { body },
    )
    return created.id
  }

  async updateIssueComment(
    _issueNumber: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    await this.http.rest(
      "PATCH",
      this.repoPath(`issues/comments/${commentId}`),
      { body },
    )
  }

  async fetchPullRequests(
    options: { includeComments?: boolean } = {},
  ): Promise<PullRequest[]> {
    const includeComments = options.includeComments ?? false
    const commentsFragment = includeComments
      ? `comments(first: 100) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } }`
      : ""

    const nodes = await this.http.paginateGraphQL<GhPrsQuery, GhPrNode>(
      `query($owner: String!, $repo: String!, $cursor: String) {
        repository(owner: $owner, name: $repo) {
          pullRequests(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id databaseId number title body state headRefName baseRefName
              labels(first: 50) { pageInfo { hasNextPage endCursor } nodes { name } }
              ${commentsFragment}
            }
          }
        }
      }`,
      { owner: this.repo.owner, repo: this.repo.repo },
      (data) => data.repository?.pullRequests,
    )

    const prs: PullRequest[] = []
    for (const node of nodes) {
      const labels = await this.fetchRemainingLabels(
        node.id,
        "PullRequest",
        node.labels,
      )
      const comments =
        includeComments && node.comments
          ? (
              await this.fetchRemainingComments(
                node.id,
                "PullRequest",
                node.comments,
              )
            ).map(mapGhComment)
          : undefined
      prs.push({
        ...(node.databaseId !== null ? { id: node.databaseId } : {}),
        number: node.number,
        title: node.title,
        description: node.body,
        sourceBranch: node.headRefName,
        targetBranch: node.baseRefName,
        labels: labels.map((l) => l.name),
        state:
          node.state === "MERGED"
            ? "merged"
            : node.state === "CLOSED"
              ? "closed"
              : "open",
        ...(includeComments ? { comments: comments ?? [] } : {}),
      })
    }
    return prs
  }

  async createPullRequest(pr: PullRequest): Promise<number> {
    const created = await this.http.rest<{ number: number }>(
      "POST",
      this.repoPath("pulls"),
      {
        title: pr.title,
        body: pr.description,
        head: pr.sourceBranch,
        base: pr.targetBranch,
      },
    )
    if (pr.labels.length > 0) {
      try {
        await this.setIssueLabels(created.number, pr.labels)
      } catch (error) {
        throw new Error(
          `GitHub pull request #${created.number} was created, but setting labels failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
    }
    return created.number
  }

  async updatePullRequest(number: number, pr: PullRequest): Promise<void> {
    await this.http.rest("PATCH", this.repoPath(`pulls/${number}`), {
      title: pr.title,
      body: pr.description,
      ...(pr.state === "open" || pr.state === "closed"
        ? { state: pr.state }
        : {}),
    })
    await this.setIssueLabels(number, pr.labels)
  }

  async addPullRequestComment(prNumber: number, body: string): Promise<number> {
    return this.addIssueComment(prNumber, body)
  }

  async updatePullRequestComment(
    prNumber: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    return this.updateIssueComment(prNumber, commentId, body)
  }
}
