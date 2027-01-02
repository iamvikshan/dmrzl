/** GraphQL-first GitLab client (REST for writes and branch protection reads). */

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
  Visibility,
} from "#types/rdnt"

import { assertSafeEndpointUrl, formatGitLabHost } from "../config/git"
import { createLogger, type ScopedLogger } from "../config/logger"
import { matchBranchPattern } from "../config/schema"
import { ApiError, type FetchLike, type GraphQLPage, HttpClient } from "./http"

export type GitLabClientOptions = {
  token: string
  repo: Repository
  host?: string
  projectId?: number | null
  resolveVisibility?: () => Promise<Visibility>
  fetchFn?: FetchLike
  logger?: ScopedLogger
}

type GlProjectQuery = {
  project: {
    id: string
    fullPath: string
    webUrl: string
    description: string | null
    visibility: string | null
    repository?: { rootRef: string | null } | null
  } | null
}

type GlNoteNode = {
  id: string
  body: string
  system: boolean
  internal: boolean
  createdAt: string
  updatedAt: string
  url: string
  author: { username: string } | null
}

type GlLabelNode = { title: string }

type GlIssueNode = {
  iid: string
  title: string
  description: string | null
  state: string
  confidential: boolean
  labels: GraphQLPage<GlLabelNode>
  notes?: GraphQLPage<GlNoteNode>
}

type GlIssuesQuery = { project: { issues: GraphQLPage<GlIssueNode> } | null }

type GlMrNode = {
  iid: string
  title: string
  description: string | null
  state: string
  sourceBranch: string
  targetBranch: string
  labels: GraphQLPage<GlLabelNode>
  notes?: GraphQLPage<GlNoteNode>
}

type GlMrsQuery = { project: { mergeRequests: GraphQLPage<GlMrNode> } | null }

type GlLinkNode = { name: string; url: string }

type GlReleaseNode = {
  tagName: string
  name: string | null
  description: string | null
  createdAt: string
  releasedAt: string | null
  commit: { sha: string } | null
  assets: { links: GraphQLPage<GlLinkNode> }
}

type GlReleasesQuery = {
  project: { releases: GraphQLPage<GlReleaseNode> } | null
}

type GlBranchRest = {
  name: string
  protected: boolean
  commit: { id: string; committed_date?: string }
}

type GlTagRest = {
  name: string
  commit: { id: string; committed_date?: string }
}

type GlNamespaceRest = { id: number; path: string; full_path: string }

const NOTE_FIELDS =
  "id body system internal createdAt updatedAt url author { username }"

function parseGidNumber(gid: string): number | undefined {
  const match = /(\d+)$/.exec(gid)
  return match ? Number(match[1]) : undefined
}

function mapGlNotes(nodes: readonly GlNoteNode[]): Comment[] {
  const comments: Comment[] = []
  for (const node of nodes) {
    // fail-closed: never mirror GitLab internal notes or system activity notes
    if (node.internal || node.system) continue
    const id = parseGidNumber(node.id)
    comments.push({
      ...(id !== undefined ? { id } : {}),
      body: node.body,
      ...(node.author?.username ? { author: node.author.username } : {}),
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      sourceUrl: node.url,
    })
  }
  return comments
}

function mapGlVisibility(raw: string | null | undefined): Visibility {
  if (raw === "public") return "public"
  if (raw === "internal") return "internal"
  return "private"
}

export class GitLabClient implements SyncClient {
  readonly platform = "gitlab" as const
  readonly repo: Repository
  private readonly host: string
  private readonly http: HttpClient
  private readonly log: ScopedLogger
  private readonly resolveVisibility: (() => Promise<Visibility>) | undefined
  private projectId: number | null
  private fullPath: string

  constructor(options: GitLabClientOptions) {
    if (!options.token) {
      throw new Error("GitLab token is required to initialize GitLabClient")
    }
    this.repo = options.repo
    this.host = formatGitLabHost(options.host)
    this.projectId = options.projectId ?? null
    this.fullPath = `${options.repo.owner}/${options.repo.repo}`
    this.resolveVisibility = options.resolveVisibility
    this.log = options.logger ?? createLogger("gitlab")
    this.http = new HttpClient({
      baseUrl: `${this.host}/api/v4`,
      graphqlUrl: `${this.host}/api/graphql`,
      headers: { "PRIVATE-TOKEN": options.token },
      ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
    })
  }

  private projectRef(): string {
    return this.projectId !== null
      ? String(this.projectId)
      : encodeURIComponent(this.fullPath)
  }

  private async paginateNested<TPage, TNode>(
    query: string,
    variables: Record<string, unknown>,
    selectPage: (data: TPage) => GraphQLPage<TNode> | null | undefined,
    initialPage: GraphQLPage<TNode>,
  ): Promise<TNode[]> {
    if (!initialPage.pageInfo.hasNextPage) return initialPage.nodes
    const rest = await this.http.paginateGraphQL<TPage, TNode>(
      query,
      variables,
      selectPage,
      { initialCursor: initialPage.pageInfo.endCursor },
    )
    return [...initialPage.nodes, ...rest]
  }

  private fetchRemainingLabels(
    entityField: "issue" | "mergeRequest",
    iid: string,
    initialPage: GraphQLPage<GlLabelNode>,
  ): Promise<GlLabelNode[]> {
    return this.paginateNested<
      {
        project: Record<
          string,
          { labels?: GraphQLPage<GlLabelNode> } | null
        > | null
      },
      GlLabelNode
    >(
      `query($fullPath: ID!, $iid: String!, $cursor: String) {
        project(fullPath: $fullPath) {
          ${entityField}(iid: $iid) {
            labels(first: 50, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { title }
            }
          }
        }
      }`,
      { fullPath: this.fullPath, iid },
      (data) => data.project?.[entityField]?.labels,
      initialPage,
    )
  }

  private fetchRemainingNotes(
    entityField: "issue" | "mergeRequest",
    iid: string,
    initialPage: GraphQLPage<GlNoteNode>,
  ): Promise<GlNoteNode[]> {
    return this.paginateNested<
      {
        project: Record<
          string,
          { notes?: GraphQLPage<GlNoteNode> } | null
        > | null
      },
      GlNoteNode
    >(
      `query($fullPath: ID!, $iid: String!, $cursor: String) {
        project(fullPath: $fullPath) {
          ${entityField}(iid: $iid) {
            notes(first: 100, after: $cursor) {
              pageInfo { hasNextPage endCursor }
              nodes { ${NOTE_FIELDS} }
            }
          }
        }
      }`,
      { fullPath: this.fullPath, iid },
      (data) => data.project?.[entityField]?.notes,
      initialPage,
    )
  }

  private async resolveNamespaceId(owner: string): Promise<number> {
    const ns = await this.http.rest<GlNamespaceRest>(
      "GET",
      `namespaces/${encodeURIComponent(owner)}`,
    )
    return ns.id
  }

  async ensureProject(): Promise<number> {
    if (this.projectId !== null) return this.projectId

    try {
      const existing = await this.http.rest<{
        id: number
        path_with_namespace: string
      }>("GET", `projects/${encodeURIComponent(this.fullPath)}`)
      this.projectId = existing.id
      this.fullPath = existing.path_with_namespace || this.fullPath
      return this.projectId
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) {
        throw error
      }
    }

    const namespaceId = await this.resolveNamespaceId(this.repo.owner)
    const visibility: Visibility = this.resolveVisibility
      ? await this.resolveVisibility()
      : "private"
    const created = await this.http.rest<{
      id: number
      path_with_namespace: string
    }>("POST", "projects", {
      name: this.repo.repo,
      path: this.repo.repo,
      namespace_id: namespaceId,
      visibility,
      initialize_with_readme: false,
    })
    this.projectId = created.id
    this.fullPath = created.path_with_namespace || this.fullPath
    this.log.info(
      `created empty GitLab project ${this.fullPath} (visibility: ${visibility})`,
    )
    return this.projectId
  }

  async getRepoInfo(): Promise<Repository> {
    const data = await this.http.graphql<GlProjectQuery>(
      `query($fullPath: ID!) {
        project(fullPath: $fullPath) {
          id fullPath webUrl description visibility
          repository { rootRef }
        }
      }`,
      { fullPath: this.fullPath },
    )
    const project = data.project
    if (!project) {
      throw new Error(
        `GitLab project ${this.fullPath} not found; verify host, namespace, and token access.`,
      )
    }
    const parsedId = parseGidNumber(project.id)
    if (parsedId !== undefined) this.projectId = parsedId
    this.fullPath = project.fullPath
    const defaultBranch = project.repository?.rootRef ?? undefined
    return {
      ...this.repo,
      description: project.description,
      url: project.webUrl,
      ...(defaultBranch ? { defaultBranch } : {}),
    }
  }

  async getVisibility(): Promise<Visibility> {
    try {
      const data = await this.http.graphql<GlProjectQuery>(
        `query($fullPath: ID!) {
          project(fullPath: $fullPath) { visibility }
        }`,
        { fullPath: this.fullPath },
      )
      return mapGlVisibility(data.project?.visibility)
    } catch (error) {
      // INTENTIONAL: fail-closed to private visibility when GitLab API lookup fails
      this.log.warning(
        `failed to read GitLab visibility for ${this.fullPath}, defaulting to private: ${error instanceof Error ? error.message : String(error)}`,
      )
      return "private"
    }
  }

  async updateDescription(description: string): Promise<void> {
    await this.http.rest("PUT", `projects/${this.projectRef()}`, {
      description,
    })
  }

  async fetchBranches(filter?: BranchFilterOptions): Promise<Branch[]> {
    const raw = await this.http.paginateRest<GlBranchRest>(
      `projects/${this.projectRef()}/repository/branches`,
    )
    const branches: Branch[] = []
    for (const item of raw) {
      if (filter?.includeProtected === false && item.protected) continue
      if (!matchBranchPattern(item.name, filter?.pattern)) continue
      branches.push({
        name: item.name,
        sha: item.commit.id,
        protected: item.protected,
        ...(item.commit.committed_date
          ? { lastCommitDate: item.commit.committed_date }
          : {}),
      })
    }
    return branches
  }

  async createBranch(name: string, sha: string): Promise<void> {
    await this.http.rest(
      "POST",
      `projects/${this.projectRef()}/repository/branches`,
      { branch: name, ref: sha },
    )
  }

  async deleteBranch(name: string): Promise<void> {
    await this.http.rest(
      "DELETE",
      `projects/${this.projectRef()}/repository/branches/${encodeURIComponent(name)}`,
    )
  }

  async commitExists(sha: string): Promise<boolean> {
    try {
      await this.http.rest(
        "GET",
        `projects/${this.projectRef()}/repository/commits/${encodeURIComponent(sha)}`,
      )
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false
      throw error
    }
  }

  async fetchTags(): Promise<Tag[]> {
    const raw = await this.http.paginateRest<GlTagRest>(
      `projects/${this.projectRef()}/repository/tags`,
    )
    return raw.map((item) => ({
      name: item.name,
      commitSha: item.commit.id,
      ...(item.commit.committed_date
        ? { createdAt: item.commit.committed_date }
        : {}),
    }))
  }

  async createTag(tag: Tag): Promise<void> {
    await this.http.rest(
      "POST",
      `projects/${this.projectRef()}/repository/tags`,
      { tag_name: tag.name, ref: tag.commitSha },
    )
  }

  async fetchReleases(): Promise<Release[]> {
    const nodes = await this.http.paginateGraphQL<
      GlReleasesQuery,
      GlReleaseNode
    >(
      `query($fullPath: ID!, $cursor: String) {
        project(fullPath: $fullPath) {
          releases(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              tagName name description createdAt releasedAt
              commit { sha }
              assets {
                links(first: 100) {
                  pageInfo { hasNextPage endCursor }
                  nodes { name url }
                }
              }
            }
          }
        }
      }`,
      { fullPath: this.fullPath },
      (data) => data.project?.releases,
    )

    const releases: Release[] = []
    for (const node of nodes) {
      const links = await this.paginateNested<
        {
          project: {
            release: { assets: { links: GraphQLPage<GlLinkNode> } } | null
          } | null
        },
        GlLinkNode
      >(
        `query($fullPath: ID!, $tagName: String!, $cursor: String) {
          project(fullPath: $fullPath) {
            release(tagName: $tagName) {
              assets {
                links(first: 100, after: $cursor) {
                  pageInfo { hasNextPage endCursor }
                  nodes { name url }
                }
              }
            }
          }
        }`,
        { fullPath: this.fullPath, tagName: node.tagName },
        (data) => data.project?.release?.assets.links,
        node.assets.links,
      )
      releases.push({
        id: node.tagName,
        tag: node.tagName,
        name: node.name ?? node.tagName,
        body: node.description ?? "",
        draft: false,
        prerelease: false,
        createdAt: node.createdAt,
        publishedAt: node.releasedAt,
        ...(node.commit?.sha ? { commitSha: node.commit.sha } : {}),
        assets: links.map((link) => ({
          name: link.name,
          url: link.url,
          size: 0,
          contentType: "application/octet-stream",
        })),
      })
    }
    return releases
  }

  async createRelease(release: Release): Promise<Release> {
    await this.http.rest("POST", `projects/${this.projectRef()}/releases`, {
      tag_name: release.tag,
      name: release.name,
      description: release.body,
      ...(release.commitSha ? { ref: release.commitSha } : {}),
    })
    return { ...release, id: release.tag }
  }

  async updateRelease(release: Release): Promise<void> {
    await this.http.rest(
      "PUT",
      `projects/${this.projectRef()}/releases/${encodeURIComponent(release.tag)}`,
      { name: release.name, description: release.body },
    )
  }

  async downloadReleaseAsset(asset: ReleaseAsset): Promise<Uint8Array> {
    return this.http.downloadBinary(asset.url)
  }

  async uploadReleaseAsset(
    releaseId: string,
    asset: ReleaseAsset,
  ): Promise<void> {
    assertSafeEndpointUrl(asset.url)
    const linkType = asset.contentType.startsWith("image/")
      ? "image"
      : "package"
    await this.http.rest(
      "POST",
      `projects/${this.projectRef()}/releases/${encodeURIComponent(releaseId)}/assets/links`,
      { name: asset.name, url: asset.url, link_type: linkType },
    )
  }

  async fetchIssues(
    options: { includeComments?: boolean } = {},
  ): Promise<Issue[]> {
    const includeComments = options.includeComments ?? false
    const notesFragment = includeComments
      ? `notes(first: 100) { pageInfo { hasNextPage endCursor } nodes { ${NOTE_FIELDS} } }`
      : ""

    const nodes = await this.http.paginateGraphQL<GlIssuesQuery, GlIssueNode>(
      `query($fullPath: ID!, $cursor: String) {
        project(fullPath: $fullPath) {
          issues(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              iid title description state confidential
              labels(first: 50) { pageInfo { hasNextPage endCursor } nodes { title } }
              ${notesFragment}
            }
          }
        }
      }`,
      { fullPath: this.fullPath },
      (data) => data.project?.issues,
    )

    const issues: Issue[] = []
    for (const node of nodes) {
      // fail-closed: never mirror confidential GitLab issues
      if (node.confidential) continue
      const labels = await this.fetchRemainingLabels(
        "issue",
        node.iid,
        node.labels,
      )
      const comments =
        includeComments && node.notes
          ? mapGlNotes(
              await this.fetchRemainingNotes("issue", node.iid, node.notes),
            )
          : undefined
      issues.push({
        number: Number(node.iid),
        title: node.title,
        body: node.description ?? "",
        state: node.state === "closed" ? "closed" : "open",
        labels: labels.map((l) => l.title),
        confidential: false,
        ...(includeComments ? { comments: comments ?? [] } : {}),
      })
    }
    return issues
  }

  async createIssue(issue: Issue): Promise<number> {
    const created = await this.http.rest<{ iid: number }>(
      "POST",
      `projects/${this.projectRef()}/issues`,
      {
        title: issue.title,
        description: issue.body,
        labels: issue.labels.join(","),
      },
    )
    return created.iid
  }

  async updateIssue(number: number, issue: Issue): Promise<void> {
    await this.http.rest(
      "PUT",
      `projects/${this.projectRef()}/issues/${number}`,
      {
        title: issue.title,
        description: issue.body,
        labels: issue.labels.join(","),
        ...(issue.state
          ? { state_event: issue.state === "closed" ? "close" : "reopen" }
          : {}),
      },
    )
  }

  async addIssueComment(issueNumber: number, body: string): Promise<number> {
    const created = await this.http.rest<{ id: number }>(
      "POST",
      `projects/${this.projectRef()}/issues/${issueNumber}/notes`,
      { body },
    )
    return created.id
  }

  async updateIssueComment(
    issueNumber: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    await this.http.rest(
      "PUT",
      `projects/${this.projectRef()}/issues/${issueNumber}/notes/${commentId}`,
      { body },
    )
  }

  async fetchPullRequests(
    options: { includeComments?: boolean } = {},
  ): Promise<PullRequest[]> {
    const includeComments = options.includeComments ?? false
    const notesFragment = includeComments
      ? `notes(first: 100) { pageInfo { hasNextPage endCursor } nodes { ${NOTE_FIELDS} } }`
      : ""

    const nodes = await this.http.paginateGraphQL<GlMrsQuery, GlMrNode>(
      `query($fullPath: ID!, $cursor: String) {
        project(fullPath: $fullPath) {
          mergeRequests(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              iid title description state sourceBranch targetBranch
              labels(first: 50) { pageInfo { hasNextPage endCursor } nodes { title } }
              ${notesFragment}
            }
          }
        }
      }`,
      { fullPath: this.fullPath },
      (data) => data.project?.mergeRequests,
    )

    const prs: PullRequest[] = []
    for (const node of nodes) {
      const labels = await this.fetchRemainingLabels(
        "mergeRequest",
        node.iid,
        node.labels,
      )
      const comments =
        includeComments && node.notes
          ? mapGlNotes(
              await this.fetchRemainingNotes(
                "mergeRequest",
                node.iid,
                node.notes,
              ),
            )
          : undefined
      prs.push({
        number: Number(node.iid),
        title: node.title,
        description: node.description ?? "",
        sourceBranch: node.sourceBranch,
        targetBranch: node.targetBranch,
        labels: labels.map((l) => l.title),
        state:
          node.state === "merged"
            ? "merged"
            : node.state === "closed"
              ? "closed"
              : "open",
        ...(includeComments ? { comments: comments ?? [] } : {}),
      })
    }
    return prs
  }

  async createPullRequest(pr: PullRequest): Promise<number> {
    const created = await this.http.rest<{ iid: number }>(
      "POST",
      `projects/${this.projectRef()}/merge_requests`,
      {
        title: pr.title,
        description: pr.description,
        source_branch: pr.sourceBranch,
        target_branch: pr.targetBranch,
        labels: pr.labels.join(","),
      },
    )
    return created.iid
  }

  async updatePullRequest(number: number, pr: PullRequest): Promise<void> {
    await this.http.rest(
      "PUT",
      `projects/${this.projectRef()}/merge_requests/${number}`,
      {
        title: pr.title,
        description: pr.description,
        labels: pr.labels.join(","),
        ...(pr.state === "open" || pr.state === "closed"
          ? { state_event: pr.state === "closed" ? "close" : "reopen" }
          : {}),
      },
    )
  }

  async addPullRequestComment(prNumber: number, body: string): Promise<number> {
    const created = await this.http.rest<{ id: number }>(
      "POST",
      `projects/${this.projectRef()}/merge_requests/${prNumber}/notes`,
      { body },
    )
    return created.id
  }

  async updatePullRequestComment(
    prNumber: number,
    commentId: number,
    body: string,
  ): Promise<void> {
    await this.http.rest(
      "PUT",
      `projects/${this.projectRef()}/merge_requests/${prNumber}/notes/${commentId}`,
      { body },
    )
  }
}
