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
import { createTargetCommitResolver } from "./commitResolution"
import { syncIssues } from "./issueSync"
import { syncDescription } from "./metadataSync"
import { syncPullRequests } from "./prSync"
import { syncReleases } from "./releaseSync"
import { syncTags } from "./tagSync"

type StubData = {
  description?: string | null
  defaultBranch?: string
  branches?: Branch[]
  tags?: Tag[]
  releases?: Release[]
  issues?: Issue[]
  prs?: PullRequest[]
  commitExists?: boolean | (() => Promise<boolean>)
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
        description: data.description ?? null,
        ...(data.defaultBranch ? { defaultBranch: data.defaultBranch } : {}),
      }),
    getVisibility: () => Promise.resolve("private"),
    updateDescription: (desc) => {
      log.push(`desc:${desc}`)
      return Promise.resolve()
    },
    fetchBranches: () => Promise.resolve(data.branches ?? []),
    createBranch: () => Promise.resolve(),
    deleteBranch: () => Promise.resolve(),
    commitExists: () =>
      typeof data.commitExists === "function"
        ? data.commitExists()
        : Promise.resolve(data.commitExists ?? true),
    fetchTags: () => Promise.resolve(data.tags ?? []),
    createTag: (tag) => {
      log.push(`tag:${tag.name}@${tag.commitSha}`)
      return Promise.resolve()
    },
    fetchReleases: () => Promise.resolve(data.releases ?? []),
    createRelease: (release) => {
      log.push(`release:create:${release.tag}@${release.commitSha ?? ""}`)
      return Promise.resolve(release)
    },
    updateRelease: (release) => {
      log.push(
        `release:update:${release.tag}:draft=${String(release.draft)}:pre=${String(release.prerelease)}`,
      )
      return Promise.resolve()
    },
    downloadReleaseAsset: (asset) => {
      log.push(`asset:download:${asset.name}`)
      return Promise.resolve(new Uint8Array([1, 2, 3]))
    },
    uploadReleaseAsset: (releaseId, asset, content) => {
      log.push(
        `asset:upload:${releaseId}:${asset.name}:${content ? content.length : "link"}`,
      )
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
  it("mirrors repository descriptions only when changed and clears stale descriptions", async () => {
    const changedLog: string[] = []
    const changed = await syncDescription(
      makeClient("github", { description: "New desc" }),
      makeClient("gitlab", { description: "Old desc" }, changedLog),
    )
    expect(changed.updated).toBe(true)
    expect(changedLog).toEqual(["desc:New desc"])

    const sameLog: string[] = []
    const same = await syncDescription(
      makeClient("github", { description: "Same" }),
      makeClient("gitlab", { description: "Same" }, sameLog),
    )
    expect(same.updated).toBe(false)
    expect(sameLog).toEqual([])

    const clearLog: string[] = []
    const cleared = await syncDescription(
      makeClient("github", { description: null }),
      makeClient("gitlab", { description: "Stale" }, clearLog),
    )
    expect(cleared.updated).toBe(true)
    expect(clearLog).toEqual(["desc:"])
  })

  it("syncs tags with skip, strict point-to-latest, pattern validation, and commitExists isolation", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")

    const skipLog: string[] = []
    const skipRes = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.0", commitSha: "abc" }] }),
      makeClient("gitlab", { tags: [], commitExists: false }, skipLog),
      { ...defaults.tags, enabled: true, divergentCommitStrategy: "skip" },
    )
    expect(skipRes.skipped).toBe(1)
    expect(skipRes.created).toBe(0)
    expect(skipLog).toEqual([])

    const missingDefaultLog: string[] = []
    const missingDefault = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.1", commitSha: "abc" }] }),
      makeClient(
        "gitlab",
        {
          tags: [],
          commitExists: false,
          branches: [{ name: "main", sha: "headsha", protected: true }],
        },
        missingDefaultLog,
      ),
      {
        ...defaults.tags,
        enabled: true,
        divergentCommitStrategy: "point-to-latest",
      },
    )
    expect(missingDefault.skipped).toBe(1)
    expect(missingDefault.created).toBe(0)
    expect(missingDefaultLog).toEqual([])

    const latestLog: string[] = []
    const latestRes = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.2", commitSha: "abc" }] }),
      makeClient(
        "gitlab",
        {
          tags: [],
          commitExists: false,
          defaultBranch: "main",
          branches: [{ name: "main", sha: "headsha", protected: true }],
        },
        latestLog,
      ),
      {
        ...defaults.tags,
        enabled: true,
        divergentCommitStrategy: "point-to-latest",
      },
    )
    expect(latestRes.created).toBe(1)
    expect(latestLog).toEqual(["tag:v1.0.2@headsha"])

    const badPattern = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.0", commitSha: "abc" }] }),
      makeClient("gitlab", { tags: [] }),
      { ...defaults.tags, enabled: true, pattern: "^(unclosed" },
    )
    expect(badPattern.errors).toHaveLength(1)

    const lookupFail = await syncTags(
      makeClient("github", { tags: [{ name: "v1.0.3", commitSha: "abc" }] }),
      makeClient("gitlab", {
        tags: [],
        commitExists: () => Promise.reject(new Error("transient 503")),
      }),
      { ...defaults.tags, enabled: true, divergentCommitStrategy: "skip" },
    )
    expect(lookupFail.errors).toHaveLength(1)
    expect(lookupFail.errors[0]).toContain("transient 503")
  })

  it("filters draft releases and updates when draft or prerelease flags change", async () => {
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
      makeClient(
        "github",
        {
          releases: [
            {
              id: "9",
              tag: "v2.0.0",
              name: "Stable",
              body: "notes",
              draft: true,
              prerelease: false,
              createdAt: "2026-01-02T00:00:00Z",
              publishedAt: null,
              assets: [],
            },
          ],
        },
        log,
      ),
      { ...defaults.releases, enabled: true, skipDrafts: true },
    )
    expect(res.updated).toBe(1)
    expect(res.skipped).toBe(1)
    expect(log).toEqual(["release:update:v2.0.0:draft=false:pre=false"])
  })

  it("excludes confidential issues, closes newly created closed issues, neutralizes quick actions, and counts dry-run comments", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const sourceIssues: Issue[] = [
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
        state: "closed",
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
    ]

    const dry = await syncIssues(
      makeClient("github", { issues: sourceIssues }),
      makeClient("gitlab", { issues: [] }),
      {
        enabled: true,
        comments: { ...defaults.issues.comments, enabled: true },
      },
      { dryRun: true },
    )
    expect(dry.issues.created).toBe(1)
    expect(dry.comments.created).toBe(1)

    const res = await syncIssues(
      makeClient("github", { issues: sourceIssues }),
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
    expect(log[1]).toBe("issue:update:101:closed")
    expect(log[2]).toContain("\\/label ~sec")
    expect(log[2]).toContain(
      "<!-- gitsync:meta platform=github type=comment id=55 -->",
    )
  })

  it("skips missing-branch PRs, closes newly created merged PRs, preserves target merged state, and counts dry-run comments", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")
    const log: string[] = []
    const mergedBody = appendSyncMeta("done", {
      platform: "github",
      type: "pr",
      id: 7,
    })
    const sourcePrs: PullRequest[] = [
      {
        number: 6,
        title: "Missing branch PR",
        description: "body",
        sourceBranch: "feat/missing",
        targetBranch: "main",
        labels: [],
        state: "open",
        comments: [{ id: 1, body: "should not count in dry-run" }],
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
      {
        number: 8,
        title: "New merged PR",
        description: "ship it",
        sourceBranch: "feat/b",
        targetBranch: "main",
        labels: [],
        state: "merged",
        comments: [{ id: 2, body: "counts in dry-run" }],
      },
    ]
    const targetData: StubData = {
      branches: [
        { name: "main", sha: "aaa", protected: true },
        { name: "feat/b", sha: "bbb", protected: false },
      ],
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
    }

    const dry = await syncPullRequests(
      makeClient("github", { prs: sourcePrs }),
      makeClient("gitlab", targetData),
      {
        enabled: true,
        autoMerge: false,
        comments: { ...defaults.pullRequests.comments, enabled: true },
      },
      { dryRun: true },
    )
    expect(dry.pullRequests.skipped).toBe(1)
    expect(dry.pullRequests.updated).toBe(1)
    expect(dry.pullRequests.created).toBe(1)
    expect(dry.comments.created).toBe(1)

    const res = await syncPullRequests(
      makeClient("github", { prs: sourcePrs }),
      makeClient("gitlab", targetData, log),
      {
        enabled: true,
        autoMerge: false,
        comments: { ...defaults.pullRequests.comments, enabled: false },
      },
    )
    expect(res.pullRequests.skipped).toBe(1)
    expect(res.pullRequests.updated).toBe(1)
    expect(res.pullRequests.created).toBe(1)
    expect(log).toEqual([
      "pr:update:77:keep",
      "pr:create:New merged PR",
      "pr:update:201:closed",
    ])
  })

  it("retries createTargetCommitResolver after a transient rejection", async () => {
    let calls = 0
    const target = makeClient("gitlab", {
      branches: [{ name: "main", sha: "deadbeef", protected: true }],
    })
    target.getRepoInfo = () => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error("transient 502"))
      return Promise.resolve({
        owner: "octo",
        repo: "repo",
        description: null,
        defaultBranch: "main",
      })
    }
    const resolve = createTargetCommitResolver(target)
    let caught: unknown
    try {
      await resolve()
    } catch (error) {
      // INTENTIONAL: assert the first call rejects before testing retry
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain("transient 502")
    expect(await resolve()).toBe("deadbeef")
    expect(await resolve()).toBe("deadbeef")
    expect(calls).toBe(2)
  })

  it("applies latestReleaseStrategy only to the newest eligible release and syncs release assets", async () => {
    const defaults = getDefaultConfig().github.sync
    if (!defaults) throw new Error("missing default sync config")

    const glLog: string[] = []
    const ghSourceLog: string[] = []
    const toGitLab = await syncReleases(
      makeClient(
        "github",
        {
          releases: [
            {
              id: "1",
              tag: "v1.0.0",
              name: "Old",
              body: "old",
              draft: false,
              prerelease: false,
              createdAt: "2026-01-01T00:00:00Z",
              publishedAt: "2026-01-01T00:00:00Z",
              commitSha: "missing-old",
              assets: [],
            },
            {
              id: "2",
              tag: "v2.0.0",
              name: "Latest",
              body: "new",
              draft: false,
              prerelease: false,
              createdAt: "2026-02-01T00:00:00Z",
              publishedAt: "2026-02-01T00:00:00Z",
              commitSha: "missing-latest",
              assets: [
                {
                  name: "rdnt-linux-x64",
                  url: "https://github.com/iamvikshan/dmrzl/releases/download/v2.0.0/rdnt-linux-x64",
                  size: 128,
                  contentType: "application/octet-stream",
                },
              ],
            },
            {
              id: "3",
              tag: "v3.0.0-draft",
              name: "Draft",
              body: "wip",
              draft: true,
              prerelease: false,
              createdAt: "2026-03-01T00:00:00Z",
              publishedAt: null,
              commitSha: "missing-draft",
              assets: [],
            },
          ],
        },
        ghSourceLog,
      ),
      makeClient(
        "gitlab",
        {
          releases: [],
          commitExists: false,
          defaultBranch: "main",
          branches: [{ name: "main", sha: "headsha", protected: true }],
        },
        glLog,
      ),
      {
        ...defaults.releases,
        enabled: true,
        skipDrafts: true,
        divergentCommitStrategy: "skip",
        latestReleaseStrategy: "point-to-latest",
        includeAssets: true,
      },
    )
    expect(toGitLab.created).toBe(1)
    expect(toGitLab.skipped).toBe(2)
    expect(ghSourceLog).toEqual([])
    expect(glLog).toEqual([
      "release:create:v2.0.0@headsha",
      "asset:upload:2:rdnt-linux-x64:link",
    ])

    const srcLog: string[] = []
    const ghLog: string[] = []
    const backfill = await syncReleases(
      makeClient(
        "gitlab",
        {
          releases: [
            {
              id: "v2.0.0",
              tag: "v2.0.0",
              name: "Latest",
              body: "new",
              draft: false,
              prerelease: false,
              createdAt: "2026-02-01T00:00:00Z",
              publishedAt: "2026-02-01T00:00:00Z",
              assets: [
                {
                  name: "existing.bin",
                  url: "https://gitlab.com/a/b/existing.bin",
                  size: 10,
                  contentType: "application/octet-stream",
                },
                {
                  name: "missing.bin",
                  url: "https://gitlab.com/a/b/missing.bin",
                  size: 3,
                  contentType: "application/octet-stream",
                },
              ],
            },
          ],
        },
        srcLog,
      ),
      makeClient(
        "github",
        {
          releases: [
            {
              id: "99",
              tag: "v2.0.0",
              name: "Latest",
              body: "new",
              draft: false,
              prerelease: false,
              createdAt: "2026-02-01T00:00:00Z",
              publishedAt: "2026-02-01T00:00:00Z",
              assets: [
                {
                  name: "existing.bin",
                  url: "https://github.com/a/b/existing.bin",
                  size: 10,
                  contentType: "application/octet-stream",
                },
              ],
            },
          ],
        },
        ghLog,
      ),
      { ...defaults.releases, enabled: true, includeAssets: true },
    )
    expect(backfill.updated).toBe(1)
    expect(backfill.skipped).toBe(0)
    expect(srcLog).toEqual(["asset:download:missing.bin"])
    expect(ghLog).toEqual(["asset:upload:99:missing.bin:3"])
  })
})
