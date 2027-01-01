/** Minimal fetch-based GraphQL and REST transport with typed errors. */

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>

export type GraphQLPage<TNode> = {
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
  nodes: TNode[]
}

export class ApiError extends Error {
  readonly status: number
  readonly endpoint: string

  constructor(message: string, status: number, endpoint: string) {
    super(message)
    this.name = "ApiError"
    this.status = status
    this.endpoint = endpoint
  }
}

export type HttpClientOptions = {
  baseUrl: string
  graphqlUrl: string
  headers: Record<string, string>
  fetchFn?: FetchLike
}

type GraphQLResponse<T> = { data?: T; errors?: Array<{ message?: string }> }

export class HttpClient {
  private readonly baseUrl: string
  private readonly graphqlUrl: string
  private readonly headers: Record<string, string>
  private readonly fetchFn: FetchLike

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "")
    this.graphqlUrl = options.graphqlUrl
    this.headers = options.headers
    this.fetchFn = options.fetchFn ?? fetch
  }

  async graphql<T>(
    query: string,
    variables: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await this.fetchFn(this.graphqlUrl, {
      method: "POST",
      headers: { ...this.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    })

    if (!response.ok) {
      const detail = (await response.text()).trim()
      throw new ApiError(
        `GraphQL request failed (${response.status}) at ${this.graphqlUrl}${detail ? `: ${detail}` : ""}; verify token permissions and endpoint reachability.`,
        response.status,
        this.graphqlUrl,
      )
    }

    const payload = (await response.json()) as GraphQLResponse<T>
    if (payload.errors && payload.errors.length > 0) {
      const messages = payload.errors
        .map((e) => e.message ?? "unknown GraphQL error")
        .join("; ")
      throw new ApiError(
        `GraphQL query error at ${this.graphqlUrl}: ${messages}; verify query parameters and token scopes.`,
        200,
        this.graphqlUrl,
      )
    }

    if (payload.data === undefined) {
      throw new ApiError(
        `GraphQL response at ${this.graphqlUrl} returned no data.`,
        200,
        this.graphqlUrl,
      )
    }

    return payload.data
  }

  async paginateGraphQL<TPage, TNode>(
    query: string,
    baseVariables: Record<string, unknown>,
    selectPage: (data: TPage) => GraphQLPage<TNode> | null | undefined,
  ): Promise<TNode[]> {
    const items: TNode[] = []
    let cursor: string | null = null
    let hasNextPage = true

    while (hasNextPage) {
      const data: TPage = await this.graphql<TPage>(query, {
        ...baseVariables,
        cursor,
      })
      const page = selectPage(data)
      if (!page) {
        throw new ApiError(
          `GraphQL target resource not found or inaccessible at ${this.graphqlUrl}; verify repository path and token permissions.`,
          404,
          this.graphqlUrl,
        )
      }
      items.push(...page.nodes)
      hasNextPage =
        page.pageInfo.hasNextPage && page.pageInfo.endCursor !== null
      cursor = page.pageInfo.endCursor
    }

    return items
  }

  async paginateRest<T>(path: string, perPage = 100): Promise<T[]> {
    const items: T[] = []
    const sep = path.includes("?") ? "&" : "?"
    let nextPage: string | null = "1"

    while (nextPage) {
      const pageUrl = `${this.baseUrl}/${path.replace(/^\/+/, "")}${sep}per_page=${perPage}&page=${nextPage}`
      const response = await this.fetchFn(pageUrl, {
        method: "GET",
        headers: { ...this.headers },
      })
      if (!response.ok) {
        const detail = (await response.text()).trim()
        throw new ApiError(
          `HTTP GET ${pageUrl} failed (${response.status})${detail ? `: ${detail}` : ""}; verify token scopes and target resource.`,
          response.status,
          pageUrl,
        )
      }
      const batch = (await response.json()) as T[]
      items.push(...batch)
      const headerNext = response.headers.get("x-next-page")?.trim() ?? ""
      nextPage =
        headerNext.length > 0 && headerNext !== nextPage ? headerNext : null
    }

    return items
  }

  async rest<T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = path.startsWith("http")
      ? path
      : `${this.baseUrl}/${path.replace(/^\/+/, "")}`

    const headers: Record<string, string> = { ...this.headers }
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }

    const response = await this.fetchFn(url, init)
    if (!response.ok) {
      const detail = (await response.text()).trim()
      throw new ApiError(
        `HTTP ${method} ${url} failed (${response.status})${detail ? `: ${detail}` : ""}; verify token scopes and target resource.`,
        response.status,
        url,
      )
    }

    if (response.status === 204) {
      return undefined as T
    }

    const text = await response.text()
    if (!text) return undefined as T
    return JSON.parse(text) as T
  }
}
