import { describe, expect, it } from "bun:test"

import { GitLabClient } from "./gitlab"
import type { FetchLike } from "./http"

function createClient(
  fetchFn: FetchLike,
  resolveVisibility?: () => Promise<"public" | "private">,
): GitLabClient {
  return new GitLabClient({
    token: "glpat_test",
    repo: { owner: "iamvikshan", repo: "dmrzl" },
    ...(resolveVisibility ? { resolveVisibility } : {}),
    fetchFn,
  })
}

describe("GitLabClient", () => {
  it("excludes confidential issues and internal/system notes fail-closed", async () => {
    const client = createClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              project: {
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      iid: "1",
                      title: "Secret incident",
                      description: "do not leak",
                      state: "opened",
                      confidential: true,
                      labels: { nodes: [] },
                      notes: { nodes: [] },
                    },
                    {
                      iid: "2",
                      title: "Public bug",
                      description: "safe",
                      state: "opened",
                      confidential: false,
                      labels: { nodes: [{ title: "bug" }] },
                      notes: {
                        nodes: [
                          {
                            id: "gid://gitlab/Note/10",
                            body: "internal note",
                            system: false,
                            internal: true,
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://gitlab.com/iamvikshan/dmrzl/-/issues/2#note_10",
                            author: { username: "vik" },
                          },
                          {
                            id: "gid://gitlab/Note/11",
                            body: "changed the description",
                            system: true,
                            internal: false,
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://gitlab.com/iamvikshan/dmrzl/-/issues/2#note_11",
                            author: { username: "vik" },
                          },
                          {
                            id: "gid://gitlab/Note/12",
                            body: "public comment",
                            system: false,
                            internal: false,
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://gitlab.com/iamvikshan/dmrzl/-/issues/2#note_12",
                            author: { username: "vik" },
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
    expect(issues[0]?.number).toBe(2)
    expect(issues[0]?.comments).toHaveLength(1)
    expect(issues[0]?.comments?.[0]?.id).toBe(12)
    expect(issues[0]?.comments?.[0]?.body).toBe("public comment")
  })

  it("creates an empty GitLab project matching resolved visibility on 404", async () => {
    const payloads: unknown[] = []
    const client = createClient(
      (_input, init) => {
        if (init?.method === "GET") {
          return Promise.resolve(new Response("Not Found", { status: 404 }))
        }
        const rawBody = typeof init?.body === "string" ? init.body : "{}"
        payloads.push(JSON.parse(rawBody))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 777,
              path_with_namespace: "iamvikshan/dmrzl",
            }),
            { status: 201 },
          ),
        )
      },
      () => Promise.resolve("public"),
    )

    const id = await client.ensureProject()
    expect(id).toBe(777)
    expect(payloads).toEqual([
      {
        name: "dmrzl",
        path: "dmrzl",
        visibility: "public",
        initialize_with_readme: false,
      },
    ])
  })

  it("reuses existing project ID without creating on 200", async () => {
    let calls = 0
    const client = createClient(() => {
      calls += 1
      return Promise.resolve(
        new Response(
          JSON.stringify({ id: 555, path_with_namespace: "iamvikshan/dmrzl" }),
          { status: 200 },
        ),
      )
    })

    expect(await client.ensureProject()).toBe(555)
    expect(await client.ensureProject()).toBe(555)
    expect(calls).toBe(1)
  })

  it("maps GraphQL merge requests and filters internal/system notes", async () => {
    const client = createClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              project: {
                mergeRequests: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      iid: "5",
                      title: "feat: rdnt",
                      description: "body",
                      state: "merged",
                      sourceBranch: "feat/rdnt",
                      targetBranch: "main",
                      labels: { nodes: [{ title: "enhancement" }] },
                      notes: {
                        nodes: [
                          {
                            id: "gid://gitlab/Note/20",
                            body: "internal",
                            system: false,
                            internal: true,
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://gitlab.com/iamvikshan/dmrzl/-/merge_requests/5#note_20",
                            author: { username: "vik" },
                          },
                          {
                            id: "gid://gitlab/Note/21",
                            body: "ship it",
                            system: false,
                            internal: false,
                            createdAt: "2026-01-01T00:00:00Z",
                            updatedAt: "2026-01-01T00:00:00Z",
                            url: "https://gitlab.com/iamvikshan/dmrzl/-/merge_requests/5#note_21",
                            author: { username: "vik" },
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

    const mrs = await client.fetchPullRequests({ includeComments: true })
    expect(mrs).toHaveLength(1)
    expect(mrs[0]?.state).toBe("merged")
    expect(mrs[0]?.comments).toHaveLength(1)
    expect(mrs[0]?.comments?.[0]?.body).toBe("ship it")
  })
})
