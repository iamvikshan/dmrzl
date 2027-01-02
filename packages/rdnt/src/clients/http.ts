/** Minimal fetch-based GraphQL and REST transport with typed errors. */

import { assertSafeEndpointUrl } from "../config/git"

const MAX_REDIRECT_HOPS = 3
const DEFAULT_MAX_PAGES = 1000
const DEFAULT_MAX_ASSET_BYTES = 100 * 1024 * 1024
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-location",
  "content-type",
  "content-length",
] as const

function assertValidMaxPages(maxPages: number): void {
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new RangeError(
      `maxPages must be a finite positive integer (received ${String(maxPages)})`,
    )
  }
}

function applyRedirectRewrite(
  status: number,
  method: string,
  body: RequestInit["body"],
  headers: Headers,
): { method: string; body: RequestInit["body"] } {
  const shouldRewriteToGet =
    (status === 303 && method !== "GET" && method !== "HEAD") ||
    ((status === 301 || status === 302) && method === "POST")
  if (!shouldRewriteToGet) {
    return { method, body }
  }
  for (const header of BODY_HEADERS) {
    headers.delete(header)
  }
  return { method: "GET", body: undefined }
}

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

export type PaginateOptions = {
  initialCursor?: string | null
  maxPages?: number
}

type GraphQLResponse<T> = { data?: T; errors?: Array<{ message?: string }> }

async function readResponseBytesWithLimit(
  response: Response,
  currentUrl: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw new ApiError(
      `Asset at ${currentUrl} (${declared} bytes) exceeds ${maxBytes}-byte safety limit.`,
      413,
      currentUrl,
    )
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > maxBytes) {
      throw new ApiError(
        `Asset at ${currentUrl} (${bytes.byteLength} bytes) exceeds ${maxBytes}-byte safety limit.`,
        413,
        currentUrl,
      )
    }
    return bytes
  }
  const reader =
    response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const step = await reader.read()
    if (step.done) break
    const chunk = step.value
    total += chunk.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new ApiError(
        `Asset at ${currentUrl} exceeded ${maxBytes}-byte safety limit while streaming.`,
        413,
        currentUrl,
      )
    }
    chunks.push(chunk)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function stripAuthHeaders(
  headers: Headers,
  clientHeaders: Record<string, string>,
): void {
  headers.delete("authorization")
  headers.delete("private-token")
  headers.delete("cookie")
  for (const key of Object.keys(clientHeaders)) {
    headers.delete(key)
  }
}

export class HttpClient {
  private readonly baseUrl: string
  private readonly graphqlUrl: string
  private readonly headers: Record<string, string>
  private readonly fetchFn: FetchLike

  constructor(options: HttpClientOptions) {
    const safeBase = assertSafeEndpointUrl(options.baseUrl)
    const safeGraphql = assertSafeEndpointUrl(options.graphqlUrl)
    this.baseUrl = safeBase.toString().replace(/\/+$/, "")
    this.graphqlUrl = safeGraphql.toString()
    this.headers = options.headers
    this.fetchFn = options.fetchFn ?? fetch
  }

  private async fetchWithSafeRedirects(
    initialUrl: string,
    init: RequestInit,
  ): Promise<Response> {
    const origin = new URL(initialUrl).origin
    const headers = new Headers(init.headers)
    let currentUrl = initialUrl
    let method = (init.method ?? "GET").toUpperCase()
    let body = init.body

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const hopInit: RequestInit =
        body !== undefined
          ? { method, headers, redirect: "manual", body }
          : { method, headers, redirect: "manual" }

      const response = await this.fetchFn(currentUrl, hopInit)
      if (!REDIRECT_STATUSES.has(response.status)) {
        return response
      }

      await response.body?.cancel()

      const location = response.headers.get("location")?.trim()
      if (!location) {
        throw new ApiError(
          `HTTP redirect (${response.status}) at ${currentUrl} missing Location header.`,
          response.status,
          currentUrl,
        )
      }

      if (hop === MAX_REDIRECT_HOPS) {
        throw new ApiError(
          `Too many redirects (>${MAX_REDIRECT_HOPS}) starting from ${initialUrl}.`,
          response.status,
          currentUrl,
        )
      }

      const nextUrl = new URL(location, currentUrl)
      assertSafeEndpointUrl(nextUrl.toString())
      if (nextUrl.origin !== origin) {
        throw new ApiError(
          `Refusing cross-origin redirect from ${origin} to ${nextUrl.origin} to avoid leaking auth headers.`,
          response.status,
          currentUrl,
        )
      }

      const rewritten = applyRedirectRewrite(
        response.status,
        method,
        body,
        headers,
      )
      method = rewritten.method
      body = rewritten.body
      currentUrl = nextUrl.toString()
    }

    throw new ApiError(
      `Too many redirects (>${MAX_REDIRECT_HOPS}) starting from ${initialUrl}.`,
      310,
      initialUrl,
    )
  }

  async graphql<T>(
    query: string,
    variables: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await this.fetchWithSafeRedirects(this.graphqlUrl, {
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
    options?: PaginateOptions,
  ): Promise<TNode[]> {
    const items: TNode[] = []
    const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES
    assertValidMaxPages(maxPages)
    const seenCursors = new Set<string>()
    let cursor: string | null = options?.initialCursor ?? null
    if (cursor !== null && cursor.length > 0) {
      seenCursors.add(cursor)
    }

    let pages = 0
    let hasNextPage = true

    while (hasNextPage) {
      if (pages >= maxPages) {
        throw new ApiError(
          `GraphQL pagination exceeded ${maxPages} pages at ${this.graphqlUrl}.`,
          500,
          this.graphqlUrl,
        )
      }
      pages += 1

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

      if (page.pageInfo.hasNextPage) {
        const nextCursor = page.pageInfo.endCursor
        if (typeof nextCursor !== "string" || nextCursor.length === 0) {
          throw new ApiError(
            `GraphQL pagination at ${this.graphqlUrl} returned hasNextPage=true with an empty endCursor.`,
            500,
            this.graphqlUrl,
          )
        }
        if (seenCursors.has(nextCursor)) {
          throw new ApiError(
            `GraphQL pagination cursor cycle detected at ${this.graphqlUrl}.`,
            500,
            this.graphqlUrl,
          )
        }
        seenCursors.add(nextCursor)
        cursor = nextCursor
      } else {
        hasNextPage = false
      }
    }

    return items
  }

  async paginateRest<T>(
    path: string,
    perPage = 100,
    options?: { maxPages?: number },
  ): Promise<T[]> {
    const items: T[] = []
    const maxPages = options?.maxPages ?? DEFAULT_MAX_PAGES
    assertValidMaxPages(maxPages)
    const sep = path.includes("?") ? "&" : "?"
    const seenPages = new Set<string>()
    let nextPage: string | null = "1"
    let pages = 0

    while (nextPage) {
      if (pages >= maxPages) {
        throw new ApiError(
          `REST pagination exceeded ${maxPages} pages at ${this.baseUrl}.`,
          500,
          this.baseUrl,
        )
      }
      seenPages.add(nextPage)
      pages += 1

      const pageUrl = `${this.baseUrl}/${path.replace(/^\/+/, "")}${sep}per_page=${perPage}&page=${nextPage}`
      const response = await this.fetchWithSafeRedirects(pageUrl, {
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
      if (headerNext.length > 0) {
        if (seenPages.has(headerNext)) {
          throw new ApiError(
            `REST pagination page cycle detected at ${pageUrl} (next page ${headerNext}).`,
            500,
            pageUrl,
          )
        }
        nextPage = headerNext
      } else {
        nextPage = null
      }
    }

    return items
  }

  async rest<T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}/${path.replace(/^\/+/, "")}`

    const headers: Record<string, string> = { ...this.headers }
    const init: RequestInit = { method, headers }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json"
      init.body = JSON.stringify(body)
    }

    const response = await this.fetchWithSafeRedirects(url, init)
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

  async downloadBinary(
    url: string,
    extraHeaders: Record<string, string> = {},
    maxBytes = DEFAULT_MAX_ASSET_BYTES,
  ): Promise<Uint8Array> {
    const safeInitial = assertSafeEndpointUrl(url)
    const baseOrigin = new URL(this.baseUrl).origin
    const headers = new Headers(extraHeaders)
    if (safeInitial.origin === baseOrigin) {
      for (const [k, v] of Object.entries(this.headers)) {
        if (!headers.has(k)) headers.set(k, v)
      }
    }

    let currentUrl = safeInitial.toString()
    let currentOrigin = safeInitial.origin
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const response = await this.fetchFn(currentUrl, {
        method: "GET",
        headers,
        redirect: "manual",
      })
      if (!REDIRECT_STATUSES.has(response.status)) {
        if (!response.ok) {
          const detail = (await response.text()).trim()
          throw new ApiError(
            `HTTP GET ${currentUrl} failed (${response.status})${detail ? `: ${detail}` : ""}; verify asset URL and token permissions.`,
            response.status,
            currentUrl,
          )
        }
        return readResponseBytesWithLimit(response, currentUrl, maxBytes)
      }

      await response.body?.cancel()
      const location = response.headers.get("location")?.trim()
      if (!location) {
        throw new ApiError(
          `HTTP redirect (${response.status}) at ${currentUrl} missing Location header.`,
          response.status,
          currentUrl,
        )
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new ApiError(
          `Too many redirects (>${MAX_REDIRECT_HOPS}) starting from ${url}.`,
          response.status,
          currentUrl,
        )
      }

      const nextUrl = new URL(location, currentUrl)
      assertSafeEndpointUrl(nextUrl.toString())
      if (nextUrl.origin !== currentOrigin) {
        stripAuthHeaders(headers, this.headers)
      }
      currentUrl = nextUrl.toString()
      currentOrigin = nextUrl.origin
    }

    throw new ApiError(
      `Too many redirects (>${MAX_REDIRECT_HOPS}) starting from ${url}.`,
      310,
      url,
    )
  }

  async uploadBinary(
    url: string,
    content: Uint8Array,
    contentType: string,
  ): Promise<void> {
    const safeUrl = assertSafeEndpointUrl(url).toString()
    const response = await this.fetchWithSafeRedirects(safeUrl, {
      method: "POST",
      headers: {
        ...this.headers,
        "Content-Type": contentType || "application/octet-stream",
      },
      body: content,
    })
    if (!response.ok) {
      const detail = (await response.text()).trim()
      throw new ApiError(
        `HTTP POST ${safeUrl} failed (${response.status})${detail ? `: ${detail}` : ""}; verify token scopes and upload target.`,
        response.status,
        safeUrl,
      )
    }
  }
}
