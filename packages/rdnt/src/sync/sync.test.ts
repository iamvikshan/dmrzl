import { describe, expect, it } from "bun:test"

import type {
  Branch,
  Issue,
  PullRequest,
  Release,
  SyncClient,
  Tag,
} from "#types/rdnt"

import { getDefaultConfig } from "../config/schema"
import { appendSyncMeta } from "../utils/syncMetadata"
import { syncIssues } from "./issueSync"
import { syncDescription } from "./metadataSync"
import { syncPullRequests } from "./prSync"
import { syncReleases } from "./releaseSync"
import { syncTags } from "./tagSync"

type StubData = {
  description?: string
  branches?: Branch[]
  tags?: Tag[]
  releases?: Release[]
  issues?: Issue[]
  prs?: PullRequest[]
  commitExists?: boolean
}

function makeClient(
  platform: "github" | "gitlab",
  data: StubData,
  log: string[] = [],
): SyncClient {
  return {
    platform,
    repo: { owner: "iamvikshan", repo: "dmrzl" },
    getRepoInfo: () =>
      Promise.resolve({
        owner: "iamvikshan",
        repo: "dmrzl",
        description: data.description ?? "",
      }),
    getVisibility: () => Promise.resolve("private"),
    updateDescription: (desc) => {
      log.push(`desc:${desc}`)
      return Promise.resolve()
    },
    fetchBranches: () => Promise.resolve(data.branches ?? []),
    createBranch: () => Promise.resolve(),
    deleteBranch: () => Promise.resolve(),
    commitExists: () => Promise.resolve(data.commitExists ?? true),
    fetchTags: () => Promise.resolve(data.tags ?? []),
    createTag: (tag) => {
      log.push(`tag:${tag.name}`)
      return Promise.resolve()
    },
    fetchReleases: () => Promise.resolve(data.releases ?? []),
    createRelease: (release) => {
      log.push(`release:create:${release.tag}`)
      return Promise.resolve(release)
    },
    updateRelease: (release) => {
      log.push(`release:update:${release.tag}`)
      return Promise.resolve()
    },
    fetchIssues: () => Promise.resolve(data.issues ?? []),
    createIssue: (issue) => {
      log.push(`issue:create:${issue.title}:${issue.body}`)
      return Promise.resolve(101)
    },
    updateIssue: (num, issue) => {
      log.push(`issue:update:${num}:${issue.state}`)
      return Promise.resolve()
    },
    addIssueComment: (num, body) => {
      log.push(`issue:comment:create:${num}:${body}`)
      return Promise.resolve(501)
    },
    updateIssueComment: (num, id) => {
      log.push(`issue:comment:update:${num}:${id}`)
      return Promise.resolve()
    },
    fetchPullRequests: () => Promise.resolve(data.prs ?? []),
    createPullRequest: (pr) => {
      log.push(`pr:create:${pr.title}`)
      return Promise.resolve(201)
    },
    updatePullRequest: (num, pr) => {
      log.push(`pr:update:${num}:${pr.state ?? "keep"}`)
      return Promise.resolve()
    },
    addPullRequestComment: () => Promise.resolve(601),
    updatePullRequestComment: () => Promise.resolve(),
  }
}

describe("sync steps", () => {
  it("mirrors repository descriptions only when changed", async () => {
    const log: string[] = []
    const out = await syncDescription(
      makeClient("github", { description: "New desc" }),
      makeClient("gitlab", { description: "Old desc" }, log),
    )
    expect(out.updated).toBe(true)
    expect(log).toEqual(["desc:New desc"])
  })

  it("syncs tags and respects divergentCommitStrategy=skip", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const res = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.0", commitSha: "abc" }] }),
      makeClient("gitlab", { tags: [], commitExists: false }, log),
      { ...defaults.tags, enabled: true, divergentCommitStrategy: "skip" },
    )
    expect(res.skipped).toBe(1)
    expect(res.created).toBe(0)
    expect(log).toEqual([])
  })

  it("filters draft releases fail-closed when skipDrafts is true", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const res = await syncReleases(
      makeClient("github", {
        releases: [
          {
            id: "1",
            tag: "v2.0.0-draft",
            name: "Draft",
            body: "wip",
            draft: true,
            prerelease: false,
            createdAt: "2026-01-01T00:00:00Z",
            publishedAt: null,
            assets: [],
          },
          {
            id: "2",
            tag: "v2.0.0",
            name: "Stable",
            body: "notes",
            draft: false,
            prerelease: false,
            createdAt: "2026-01-02T00:00:00Z",
            publishedAt: "2026-01-02T00:00:00Z",
            assets: [],
          },
        ],
      }),
      makeClient("gitlab", { releases: [] }, log),
      { ...defaults.releases, enabled: true, skipDrafts: true },
    )
    expect(res.created).toBe(1)
    expect(res.skipped).toBe(1)
    expect(log).toEqual(["release:create:v2.0.0"])
  })

  it("excludes confidential issues, neutralizes quick actions, and syncs comments", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const res = await syncIssues(
      makeClient("github", {
        issues: [
          {
            number: 1,
            title: "Secret",
            body: "nope",
            state: "open",
            labels: [],
            confidential: true,
          },
          {
            number: 2,
            title: "Public",
            body: "/close",
            state: "open",
            labels: ["bug"],
            comments: [
              {
                id: 55,
                author: "vik",
                body: "/label ~sec",
                createdAt: "2026-01-01T00:00:00Z",
              },
            ],
          },
        ],
      }),
      makeClient("gitlab", { issues: [] }, log),
      {
        enabled: true,
        comments: { ...defaults.issues.comments, enabled: true },
      },
    )
    expect(res.issues.created).toBe(1)
    expect(res.issues.skipped).toBe(1)
    expect(res.comments.created).toBe(1)
    expect(log[0]).toContain("\\/close")
    expect(log[0]).toContain(
      "<!-- gitsync:meta platform=github type=issue id=2 -->",
    )
    expect(log[1]).toContain("\\/label ~sec")
    expect(log[1]).toContain(
      "<!-- gitsync:meta platform=github type=comment id=55 -->",
    )
  })

  it("skips PR creation when target branch is missing and preserves merged PR state", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const mergedBody = appendSyncMeta("done", {
      platform: "github",
      type: "pr",
      id: 7,
    })
    const res = await syncPullRequests(
      makeClient("github", {
        prs: [
          {
            number: 6,
            title: "Missing branch PR",
            description: "body",
            sourceBranch: "feat/missing",
            targetBranch: "main",
            labels: [],
            state: "open",
          },
          {
            number: 7,
            title: "Already merged PR (title updated)",
            description: "done",
            sourceBranch: "feat/a",
            targetBranch: "main",
            labels: [],
            state: "open",
          },
        ],
      }),
      makeClient(
        "gitlab",
        {
          branches: [{ name: "main", sha: "aaa", protected: true }],
          prs: [
            {
              number: 77,
              title: "Already merged PR",
              description: mergedBody,
              sourceBranch: "feat/a",
              targetBranch: "main",
              labels: ["synced"],
              state: "merged",
            },
          ],
        },
        log,
      ),
      {
        enabled: true,
        autoMerge: false,
        comments: { ...defaults.pullRequests.comments, enabled: false },
      },
    )
    expect(res.pullRequests.skipped).toBe(1)
    expect(res.pullRequests.updated).toBe(1)
    expect(log).toEqual(["pr:update:77:keep"])
  })
})
