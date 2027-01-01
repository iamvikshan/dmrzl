import { afterEach, describe, expect, it } from "bun:test"

import { ApiError, type FetchLike, HttpClient } from "./http"

function createMockClient(handler: FetchLike): HttpClient {
  return new HttpClient({
    baseUrl: "https://api.example.com",
    graphqlUrl: "https://api.example.com/graphql",
    headers: { Authorization: "Bearer tok" },
    fetchFn: handler,
  })
}

const servers: Array<{ stop(closeActiveConnections?: boolean): void }> = []

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()?.stop(true)
  }
})

describe("HttpClient", () => {
  it("validates endpoint URLs and disallows absolute URLs in rest()", async () => {
    expect(
      () =>
        new HttpClient({
          baseUrl: "http://api.example.com",
          graphqlUrl: "https://api.example.com/graphql",
          headers: {},
        }),
    ).toThrow("cleartext http://")

    expect(
      () =>
        new HttpClient({
          baseUrl: "https://user:pass@api.example.com",
          graphqlUrl: "https://api.example.com/graphql",
          headers: {},
        }),
    ).toThrow("embedded username or password")

    expect(
      () =>
        new HttpClient({
          baseUrl: "file:///tmp",
          graphqlUrl: "https://api.example.com/graphql",
          headers: {},
        }),
    ).toThrow("unsupported endpoint scheme")

    const loopback = new HttpClient({
      baseUrl: "http://127.0.0.1:1234",
      graphqlUrl: "http://127.0.0.1:1234/graphql",
      headers: {},
      fetchFn: (input) => {
        expect(String(input)).toBe(
          "http://127.0.0.1:1234/https://evil.example/steal",
        )
        return Promise.resolve(new Response("{}", { status: 200 }))
      },
    })
    await loopback.rest("GET", "https://evil.example/steal")
  })

  it("executes GraphQL queries with expected headers and body", async () => {
    const client = createMockClient((input, init) => {
      expect(String(input)).toBe("https://api.example.com/graphql")
      expect(init?.method).toBe("POST")
      expect(init?.redirect).toBe("manual")
      const headers = init?.headers as Record<string, string>
      expect(headers.Authorization).toBe("Bearer tok")
      expect(headers["Content-Type"]).toBe("application/json")
      expect(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      ).toEqual({
        query: "query($id: ID!) { node(id: $id) { id } }",
        variables: { id: "abc" },
      })
      return Promise.resolve(
        new Response(JSON.stringify({ data: { viewer: { id: "1" } } }), {
          status: 200,
        }),
      )
    })

    const data = await client.graphql<{ viewer: { id: string } }>(
      "query($id: ID!) { node(id: $id) { id } }",
      { id: "abc" },
    )
    expect(data.viewer.id).toBe("1")
  })

  it("throws ApiError on GraphQL errors array", async () => {
    const client = createMockClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ errors: [{ message: "Bad credentials" }] }),
          { status: 200 },
        ),
      ),
    )

    const err = await client
      .graphql("query { viewer { id } }")
      .catch((error: unknown) => error)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).message).toContain("Bad credentials")
  })

  it("throws ApiError(404) when paginateGraphQL resolves to a null resource", async () => {
    const client = createMockClient(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: { project: null } }), {
          status: 200,
        }),
      ),
    )

    const err = await client
      .paginateGraphQL<{ project: null }, never>(
        "query { project { id } }",
        {},
        () => null,
      )
      .catch((error: unknown) => error)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(404)
  })

  it("guards GraphQL pagination against empty or cyclic cursors while allowing null on last page", async () => {
    const okClient = createMockClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              items: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: ["a"],
              },
            },
          }),
        ),
      ),
    )
    const ok = await okClient.paginateGraphQL<
      {
        items: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null }
          nodes: string[]
        }
      },
      string
    >("query { items { nodes } }", {}, (d) => d.items)
    expect(ok).toEqual(["a"])

    const emptyCursorClient = createMockClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              items: {
                pageInfo: { hasNextPage: true, endCursor: "" },
                nodes: ["a"],
              },
            },
          }),
        ),
      ),
    )
    const emptyErr = await emptyCursorClient
      .paginateGraphQL<
        {
          items: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null }
            nodes: string[]
          }
        },
        string
      >("query { items { nodes } }", {}, (d) => d.items)
      .catch((error: unknown) => error)
    expect(emptyErr).toBeInstanceOf(ApiError)
    expect((emptyErr as ApiError).message).toContain("empty endCursor")

    const cycleClient = createMockClient(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              items: {
                pageInfo: { hasNextPage: true, endCursor: "c1" },
                nodes: ["a"],
              },
            },
          }),
        ),
      ),
    )
    const cycleErr = await cycleClient
      .paginateGraphQL<
        {
          items: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null }
            nodes: string[]
          }
        },
        string
      >("query { items { nodes } }", {}, (d) => d.items)
      .catch((error: unknown) => error)
    expect(cycleErr).toBeInstanceOf(ApiError)
    expect((cycleErr as ApiError).message).toContain("cycle detected")
  })

  it("throws ApiError on non-2xx HTTP status for both GraphQL and REST", async () => {
    const client = createMockClient(() =>
      Promise.resolve(new Response("Not Found", { status: 404 })),
    )

    const restErr = await client
      .rest("GET", "projects/123")
      .catch((error: unknown) => error)
    expect(restErr).toBeInstanceOf(ApiError)
    expect((restErr as ApiError).status).toBe(404)

    const gqlErr = await client
      .graphql("query { viewer { id } }")
      .catch((error: unknown) => error)
    expect(gqlErr).toBeInstanceOf(ApiError)
    expect((gqlErr as ApiError).status).toBe(404)
  })

  it("blocks cross-origin redirects, follows same-origin redirects, and caps hops using real fetch", async () => {
    let secondOriginHits = 0
    const serverB = Bun.serve({
      port: 0,
      fetch() {
        secondOriginHits += 1
        return new Response(JSON.stringify({ leaked: true }), { status: 200 })
      },
    })
    servers.push(serverB)

    const serverA = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname
        if (path === "/cross") {
          return new Response(null, {
            status: 302,
            headers: { location: `http://127.0.0.1:${serverB.port}/secret` },
          })
        }
        if (path === "/same") {
          return new Response(null, {
            status: 302,
            headers: { location: "/final" },
          })
        }
        if (path === "/final") {
          return new Response(JSON.stringify({ ok: true }), { status: 200 })
        }
        if (path.startsWith("/hop/")) {
          const n = Number(path.slice(5))
          return new Response(null, {
            status: 302,
            headers: { location: `/hop/${n + 1}` },
          })
        }
        return new Response("Not Found", { status: 404 })
      },
    })
    servers.push(serverA)

    const client = new HttpClient({
      baseUrl: `http://127.0.0.1:${serverA.port}`,
      graphqlUrl: `http://127.0.0.1:${serverA.port}/graphql`,
      headers: { Authorization: "Bearer super-secret" },
    })

    const crossErr = await client
      .rest("GET", "/cross")
      .catch((error: unknown) => error)
    expect(crossErr).toBeInstanceOf(ApiError)
    expect((crossErr as ApiError).message).toContain("cross-origin redirect")
    expect(secondOriginHits).toBe(0)

    const same = await client.rest<{ ok: boolean }>("GET", "/same")
    expect(same).toEqual({ ok: true })

    const hopErr = await client
      .rest("GET", "/hop/0")
      .catch((error: unknown) => error)
    expect(hopErr).toBeInstanceOf(ApiError)
    expect((hopErr as ApiError).message).toContain("Too many redirects")
  })

  it("handles 204 No Content and JSON responses in REST calls", async () => {
    let calls = 0
    const client = createMockClient((_input, init) => {
      calls += 1
      if (init?.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 201 }),
      )
    })

    const created = await client.rest<{ ok: boolean }>("POST", "/items", {
      name: "demo",
    })
    await client.rest("DELETE", "/items/1")

    expect(created).toEqual({ ok: true })
    expect(calls).toBe(2)
  })
})
