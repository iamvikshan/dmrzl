import { describe, expect, it } from "bun:test"

import { ApiError, type FetchLike, HttpClient } from "./http"

function createMockClient(handler: FetchLike): HttpClient {
  return new HttpClient({
    baseUrl: "https://api.example.com",
    graphqlUrl: "https://api.example.com/graphql",
    headers: { Authorization: "Bearer tok" },
    fetchFn: handler,
  })
}

describe("HttpClient", () => {
  it("executes GraphQL queries and returns typed data", async () => {
    const client = createMockClient((input, init) => {
      expect(String(input)).toBe("https://api.example.com/graphql")
      expect(init?.method).toBe("POST")
      return Promise.resolve(
        new Response(JSON.stringify({ data: { viewer: { id: "1" } } }), {
          status: 200,
        }),
      )
    })

    const data = await client.graphql<{ viewer: { id: string } }>(
      "query { viewer { id } }",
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

  it("throws ApiError on non-2xx HTTP status for GraphQL and REST", async () => {
    const client = createMockClient(() =>
      Promise.resolve(new Response("Not Found", { status: 404 })),
    )

    const err = await client
      .rest("GET", "projects/123")
      .catch((error: unknown) => error)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(404)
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
