import { describe, expect, it } from "bun:test"

import { GitHubClient } from "./github"
import type { FetchLike } from "./http"

function createClient(fetchFn: FetchLike): GitHubClient {
  return new GitHubClient({
    token: "ghp_test",
    repo: { owner: "iamvikshan", repo: "dmrzl" },
    fetchFn,
  })
}

describe("GitHubClient", () => {
  it("paginates GraphQL branches and applies protection + glob filters", async () => {
    const makeResponses = () => {
      let page = 0
      return () => {
        page += 1
        if (page === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                data: {
                  repository: {
                    refs: {
                      pageInfo: { hasNextPage: true, endCursor: "c1" },
                      nodes: [
                        {
                          name: "feat/protected",
                          branchProtectionRule: { id: "bp1" },
                          target: {
                            oid: "aaa",
                            committedDate: "2026-01-01T00:00:00Z",
                          },
                        },
                      ],
                    },
                  },
                },
              }),
            ),
          )
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                repository: {
                  refs: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        name: "feat/rdnt",
                        branchProtectionRule: null,
                        target: {
                          oid: "bbb",
                          committedDate: "2026-01-02T00:00:00Z",
                        },
                      },
                      {
                        name: "chore/old",
                        branchProtectionRule: null,
                        target: { oid: "ccc" },
                      },
                    ],
                  },
                },
              },
            }),
          ),
        )
      }
    }

    const unprotected = await createClient(makeResponses()).fetchBranches({
      includeProtected: false,
      pattern: "feat/*",
    })
    expect(unprotected.map((b) => b.name)).toEqual(["feat/rdnt"])

    const withProtected = await createClient(makeResponses()).fetchBranches({
      includeProtected: true,
      pattern: "feat/*",
    })
    expect(withProtected.map((b) => b.name)).toEqual([
      "feat/protected",
      "feat/rdnt",
    ])
  })

  it("fetches issues with open/closed states and paginates nested labels and comments", async () => {
    let labelFollowUps = 0
    let commentFollowUps = 0
    const first50Labels = Array.from({ length: 50 }, (_, i) => ({
      name: `lbl-${i}`,
    }))
    const client = createClient((_input, init) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as { query: string; variables: { cursor?: string | null; id?: string } }
      if (
        body.query.includes("node(id: $id)") &&
        body.query.includes("labels")
      ) {
        labelFollowUps += 1
        expect(body.variables.id).toBe("I_node7")
        expect(body.variables.cursor).toBe("lc1")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                node: {
                  labels: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [{ name: "lbl-50" }],
                  },
                },
              },
            }),
          ),
        )
      }
      if (
        body.query.includes("node(id: $id)") &&
        body.query.includes("comments")
      ) {
        commentFollowUps += 1
        expect(body.variables.id).toBe("I_node7")
        expect(body.variables.cursor).toBe("cc1")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                node: {
                  comments: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        databaseId: 101,
                        body: "page-2 comment",
                        createdAt: "2026-01-02T00:00:00Z",
                        updatedAt: "2026-01-02T00:00:00Z",
                        url: "https://github.com/iamvikshan/dmrzl/issues/7#issuecomment-101",
                        author: { login: "iamvikshan" },
                      },
                    ],
                  },
                },
              },
            }),
          ),
        )
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              repository: {
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "I_node7",
                      number: 7,
                      title: "Port gitsync",
                      body: "GraphQL first",
                      state: "OPEN",
                      labels: {
                        pageInfo: { hasNextPage: true, endCursor: "lc1" },
                        nodes: first50Labels,
                      },
                      comments: {
                        pageInfo: { hasNextPage: true, endCursor: "cc1" },
                        nodes: [
                          {
                            databaseId: 42,
                            body: "lgtm",
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://github.com/iamvikshan/dmrzl/issues/7#issuecomment-42",
                            author: { login: "iamvikshan" },
                          },
                        ],
                      },
                    },
                    {
                      id: "I_node8",
                      number: 8,
                      title: "Closed bug",
                      body: "done",
                      state: "CLOSED",
                      labels: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [],
                      },
                      comments: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [],
                      },
                    },
                  ],
                },
              },
            },
          }),
        ),
      )
    })

    const issues = await client.fetchIssues({ includeComments: true })
    expect(labelFollowUps).toBe(1)
    expect(commentFollowUps).toBe(1)
    expect(issues).toHaveLength(2)
    expect(issues[0]?.state).toBe("open")
    expect(issues[0]?.labels).toHaveLength(51)
    expect(issues[0]?.labels[50]).toBe("lbl-50")
    expect(issues[0]?.comments?.map((c) => c.id)).toEqual([42, 101])
    expect(issues[1]?.state).toBe("closed")
  })

  it("paginates nested releaseAssets by node id including draft releases", async () => {
    let releaseCalls = 0
    const client = createClient((_input, init) => {
      releaseCalls += 1
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as { query: string; variables: { cursor?: string | null; id?: string } }
      if (body.query.includes("node(id: $id)")) {
        expect(body.query).toContain("... on Release")
        expect(body.query).toContain("releaseAssets")
        expect(body.variables.id).toBe("RE_draft1")
        expect(body.variables.cursor).toBe("ac1")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                node: {
                  releaseAssets: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        name: "asset-101.bin",
                        downloadUrl: "https://example.com/101",
                        size: 20,
                        contentType: "application/octet-stream",
                      },
                    ],
                  },
                },
              },
            }),
          ),
        )
      }
      expect(body.variables.cursor).toBeNull()
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              repository: {
                releases: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      id: "RE_draft1",
                      databaseId: null,
                      tagName: "v2.0.0",
                      name: "Draft Release",
                      description: "",
                      isDraft: true,
                      isPrerelease: false,
                      createdAt: "2026-01-01T00:00:00Z",
                      publishedAt: null,
                      tagCommit: null,
                      releaseAssets: {
                        pageInfo: { hasNextPage: true, endCursor: "ac1" },
                        nodes: [
                          {
                            name: "asset-1.bin",
                            downloadUrl: "https://example.com/1",
                            size: 10,
                            contentType: "application/octet-stream",
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          }),
        ),
      )
    })

    const releases = await client.fetchReleases()
    expect(releaseCalls).toBe(2)
    expect(releases).toHaveLength(1)
    expect(releases[0]?.id).toBe("RE_draft1")
    expect(releases[0]?.draft).toBe(true)
    expect(releases[0]?.assets.map((a) => a.name)).toEqual([
      "asset-1.bin",
      "asset-101.bin",
    ])
  })

  it("defaults visibility to private on API errors", async () => {
    const client = createClient(() =>
      Promise.resolve(new Response("Internal Error", { status: 500 })),
    )
    expect(await client.getVisibility()).toBe("private")
  })

  it("defaults updateBranch force to false and honors explicit force=true", async () => {
    const bodies: unknown[] = []
    const client = createClient((_input, init) => {
      bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"))
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }))
    })

    await client.updateBranch("feat/a", "sha1")
    await client.updateBranch("feat/a", "sha2", { force: true })

    expect(bodies).toEqual([
      { sha: "sha1", force: false },
      { sha: "sha2", force: true },
    ])
  })

  it("syncs PR labels via issues endpoint and reports partial failure on createPullRequest", async () => {
    const calls: Array<{ method: string; url: string; body: unknown }> = []
    let failLabels = false
    const client = createClient((input, init) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      calls.push({
        method,
        url,
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      })
      if (failLabels && url.endsWith("/labels")) {
        return Promise.resolve(new Response("Forbidden", { status: 403 }))
      }
      return Promise.resolve(
        new Response(JSON.stringify({ number: 12, id: 99 }), { status: 201 }),
      )
    })

    const prNum = await client.createPullRequest({
      number: 0,
      title: "PR",
      description: "desc",
      sourceBranch: "feat/a",
      targetBranch: "main",
      labels: ["rdnt"],
      state: "open",
    })
    expect(prNum).toBe(12)
    expect(calls[1]?.method).toBe("PUT")
    expect(calls[1]?.url).toEndWith("/issues/12/labels")
    expect(calls[1]?.body).toEqual({ labels: ["rdnt"] })

    await client.updatePullRequest(12, {
      number: 12,
      title: "PR",
      description: "desc",
      sourceBranch: "feat/a",
      targetBranch: "main",
      labels: [],
      state: "open",
    })
    expect(calls[3]?.method).toBe("PUT")
    expect(calls[3]?.body).toEqual({ labels: [] })

    failLabels = true
    const err = await client
      .createPullRequest({
        number: 0,
        title: "PR2",
        description: "desc",
        sourceBranch: "feat/b",
        targetBranch: "main",
        labels: ["rdnt"],
        state: "open",
      })
      .catch((error: unknown) => error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain("pull request #12 was created")
  })

  it("uploads release assets to uploads.github.com with raw binary content", async () => {
    const requests: Array<{ url: string; contentType: string | null }> = []
    const client = new GitHubClient({
      token: "ghp_test",
      repo: { owner: "iamvikshan", repo: "dmrzl" },
      fetchFn: (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        const headers = new Headers(init?.headers)
        requests.push({ url, contentType: headers.get("content-type") })
        return Promise.resolve(new Response("{}", { status: 201 }))
      },
    })

    await client.uploadReleaseAsset(
      "42",
      {
        name: "rdnt-linux-x64",
        url: "https://example.com/rdnt-linux-x64",
        size: 3,
        contentType: "application/octet-stream",
      },
      new Uint8Array([9, 8, 7]),
    )

    expect(requests).toEqual([
      {
        url: "https://uploads.github.com/repos/iamvikshan/dmrzl/releases/42/assets?name=rdnt-linux-x64",
        contentType: "application/octet-stream",
      },
    ])
  })
})
