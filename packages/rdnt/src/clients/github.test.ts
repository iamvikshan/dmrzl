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
    let page = 0
    const client = createClient(() => {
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
                        name: "main",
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
    })

    const branches = await client.fetchBranches({
      includeProtected: false,
      pattern: "feat/*",
    })

    expect(page).toBe(2)
    expect(branches).toEqual([
      {
        name: "feat/rdnt",
        sha: "bbb",
        protected: false,
        lastCommitDate: "2026-01-02T00:00:00Z",
      },
    ])
  })

  it("fetches issues with comments via GraphQL and maps states", async () => {
    const client = createClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              repository: {
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      number: 7,
                      title: "Port gitsync",
                      body: "GraphQL first",
                      state: "OPEN",
                      labels: { nodes: [{ name: "rdnt" }] },
                      comments: {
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
                  ],
                },
              },
            },
          }),
        ),
      ),
    )

    const issues = await client.fetchIssues({ includeComments: true })
    expect(issues).toHaveLength(1)
    expect(issues[0]?.number).toBe(7)
    expect(issues[0]?.state).toBe("open")
    expect(issues[0]?.comments?.[0]?.author).toBe("iamvikshan")
  })

  it("defaults visibility to private on API errors", async () => {
    const client = createClient(() =>
      Promise.resolve(new Response("Internal Error", { status: 500 })),
    )
    expect(await client.getVisibility()).toBe("private")
  })

  it("performs REST writes for issues and pull requests", async () => {
    const requests: Array<{ method: string; url: string }> = []
    const client = createClient((input, init) => {
      requests.push({ method: init?.method ?? "GET", url: String(input) })
      return Promise.resolve(
        new Response(JSON.stringify({ number: 12, id: 99 }), { status: 201 }),
      )
    })

    const issueNum = await client.createIssue({
      number: 0,
      title: "Test",
      body: "Body",
      state: "open",
      labels: ["bug"],
    })
    const commentId = await client.addPullRequestComment(12, "hi")

    expect(issueNum).toBe(12)
    expect(commentId).toBe(99)
    expect(requests[0]?.url).toEndWith("/repos/iamvikshan/dmrzl/issues")
    expect(requests[1]?.url).toEndWith(
      "/repos/iamvikshan/dmrzl/issues/12/comments",
    )
  })
})
