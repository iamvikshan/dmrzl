import { describe, expect, it } from "bun:test"

import { GitLabClient } from "./gitlab"
import type { FetchLike } from "./http"

function createClient(
  fetchFn: FetchLike,
  resolveVisibility?: () => Promise<"public" | "internal" | "private">,
): GitLabClient {
  return new GitLabClient({
    token: "glpat_test",
    repo: { owner: "iamvikshan", repo: "dmrzl" },
    ...(resolveVisibility ? { resolveVisibility } : {}),
    fetchFn,
  })
}

describe("GitLabClient", () => {
  it("excludes confidential issues and filters internal/system notes across paginated notes", async () => {
    let followUpCalls = 0
    const client = createClient((_input, init) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        query: string
        variables: { cursor?: string | null; iid?: string }
      }
      if (body.query.includes("issue(iid: $iid)")) {
        followUpCalls += 1
        expect(body.variables.iid).toBe("2")
        expect(body.variables.cursor).toBe("nc1")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                project: {
                  issue: {
                    notes: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [
                        {
                          id: "gid://gitlab/Note/12",
                          body: "public comment on page 2",
                          system: false,
                          internal: false,
                          createdAt: "2026-01-02T00:00:00Z",
                          updatedAt: "2026-01-02T00:00:00Z",
                          url: "https://gitlab.com/iamvikshan/dmrzl/-/issues/2#note_12",
                          author: { username: "vik" },
                        },
                      ],
                    },
                  },
                },
              },
            }),
          ),
        )
      }

      expect(body.query).toContain("confidential")
      expect(body.query).toContain("internal")
      expect(body.query).toContain("system")
      return Promise.resolve(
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
                      labels: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [],
                      },
                      notes: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [],
                      },
                    },
                    {
                      iid: "2",
                      title: "Public bug",
                      description: "safe",
                      state: "opened",
                      confidential: false,
                      labels: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [{ title: "bug" }],
                      },
                      notes: {
                        pageInfo: { hasNextPage: true, endCursor: "nc1" },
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

    const issues = await client.fetchIssues({ includeComments: true })
    expect(issues).toHaveLength(1)
    expect(issues[0]?.number).toBe(2)
    expect(issues[0]?.comments).toHaveLength(1)
    expect(issues[0]?.comments?.[0]?.id).toBe(12)
    expect(followUpCalls).toBe(1)
    expect(issues[0]?.state).toBe("open")
    expect(issues[0]?.labels).toEqual(["bug"])
    expect(issues[0]?.comments?.[0]).toMatchObject({
      body: "public comment on page 2",
      author: "vik",
      sourceUrl: "https://gitlab.com/iamvikshan/dmrzl/-/issues/2#note_12",
    })
  })

  it("preserves internal visibility", async () => {
    const client = createClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ data: { project: { visibility: "internal" } } }),
          { status: 200 },
        ),
      ),
    )
    expect(await client.getVisibility()).toBe("internal")
  })

  it("creates an empty GitLab project in resolved namespace matching visibility on 404", async () => {
    const payloads: unknown[] = []
    const client = createClient(
      (input, init) => {
        const url = String(input)
        if (init?.method === "GET" && url.includes("/projects/")) {
          return Promise.resolve(new Response("Not Found", { status: 404 }))
        }
        if (init?.method === "GET" && url.includes("/namespaces/")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                id: 42,
                path: "iamvikshan",
                full_path: "iamvikshan",
              }),
              { status: 200 },
            ),
          )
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
        namespace_id: 42,
        visibility: "public",
        initialize_with_readme: false,
      },
    ])
  })

  it("reuses existing project ID via encoded GET without creating on 200", async () => {
    let calls = 0
    const client = createClient((input, init) => {
      calls += 1
      expect(init?.method).toBe("GET")
      expect(String(input)).toEndWith("/projects/iamvikshan%2Fdmrzl")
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

  it("paginates REST branches across x-next-page headers", async () => {
    const client = createClient((input) => {
      const url = String(input)
      if (new URL(url).searchParams.get("page") === "1") {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { name: "main", protected: true, commit: { id: "aaa" } },
            ]),
            { status: 200, headers: { "x-next-page": "2" } },
          ),
        )
      }
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { name: "feat/a", protected: false, commit: { id: "bbb" } },
          ]),
          { status: 200, headers: { "x-next-page": "" } },
        ),
      )
    })

    const branches = await client.fetchBranches()
    expect(branches.map((b) => b.name)).toEqual(["main", "feat/a"])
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
                      labels: {
                        pageInfo: { hasNextPage: false, endCursor: null },
                        nodes: [{ title: "enhancement" }],
                      },
                      notes: {
                        pageInfo: { hasNextPage: false, endCursor: null },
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

  it("creates GitLab release asset links with valid link_type mapping", async () => {
    const payloads: Array<{ url: string; body: unknown }> = []
    const client = new GitLabClient({
      token: "glpat_test",
      repo: { owner: "vikshan", repo: "dmrzl" },
      fetchFn: (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        payloads.push({
          url,
          body:
            typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        })
        return Promise.resolve(new Response("{}", { status: 201 }))
      },
    })

    await client.uploadReleaseAsset("v1.0.0", {
      name: "rdnt-linux-x64",
      url: "https://github.com/iamvikshan/dmrzl/releases/download/v1.0.0/rdnt-linux-x64",
      size: 1024,
      contentType: "application/octet-stream",
    })
    await client.uploadReleaseAsset("v1.0.0", {
      name: "preview.png",
      url: "https://github.com/iamvikshan/dmrzl/releases/download/v1.0.0/preview.png",
      size: 512,
      contentType: "image/png",
    })

    expect(payloads).toEqual([
      {
        url: "https://gitlab.com/api/v4/projects/vikshan%2Fdmrzl/releases/v1.0.0/assets/links",
        body: {
          name: "rdnt-linux-x64",
          url: "https://github.com/iamvikshan/dmrzl/releases/download/v1.0.0/rdnt-linux-x64",
          link_type: "package",
        },
      },
      {
        url: "https://gitlab.com/api/v4/projects/vikshan%2Fdmrzl/releases/v1.0.0/assets/links",
        body: {
          name: "preview.png",
          url: "https://github.com/iamvikshan/dmrzl/releases/download/v1.0.0/preview.png",
          link_type: "image",
        },
      },
    ])
  })
})
