/** Bun-native git command runner, remote URL builders, and secret redaction. */

import type { ScopedLogger } from "./logger"

const BASE64_RUN_RE = /[A-Za-z0-9+/]{8,}={0,2}/g
const BASIC_HEADER_RE = /Authorization:\s*Basic\s+[A-Za-z0-9+/=]+/gi

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  if (lower === "localhost" || lower === "[::1]" || lower === "::1") {
    return true
  }
  return /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(
    lower,
  )
}

/**
 * Validates that an endpoint URL uses https (or loopback http) without
 * userinfo.
 */
export function assertSafeEndpointUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    // INTENTIONAL: omit raw URL from error in case it contains embedded credentials
    throw new Error("invalid endpoint URL; provide a valid https:// URL")
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `unsupported endpoint scheme "${parsed.protocol}"; use https://`,
    )
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      "endpoint URL must not include embedded username or password credentials",
    )
  }
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      "cleartext http:// endpoints are rejected for non-loopback hosts; use https://",
    )
  }
  return parsed
}

export function formatGitLabHost(rawHost?: string): string {
  const trimmed = (rawHost ?? "https://gitlab.com").trim().replace(/\/+$/, "")
  const base = trimmed.length > 0 ? trimmed : "https://gitlab.com"
  let candidate: string
  if (base.includes("://")) {
    candidate = base
  } else if (base === "::1" || base.startsWith("::1:")) {
    const rest = base.slice(3)
    candidate = `https://[::1]${rest}`
  } else {
    candidate = `https://${base}`
  }
  const parsed = assertSafeEndpointUrl(candidate)
  const pathname = parsed.pathname.replace(/\/+$/, "")
  return `${parsed.origin}${pathname}`
}

export function buildGitLabRemoteUrl(
  rawHost: string | undefined,
  repoPath: string,
): string {
  const cleanPath = repoPath.replace(/^\/+/, "").replace(/\.git$/, "")
  return new URL(`${formatGitLabHost(rawHost)}/${cleanPath}.git`).toString()
}

export function buildGitHubRemoteUrl(owner: string, repo: string): string {
  return new URL(`https://github.com/${owner}/${repo}.git`).toString()
}

export function buildGitAuthEnv(
  remoteUrl: string,
  username: string,
  token?: string,
  logger?: ScopedLogger,
  existingEnv: Record<string, string | undefined> = {},
): Record<string, string> {
  if (!token) return {}

  const parsed = assertSafeEndpointUrl(remoteUrl)
  const encoded = encodeURIComponent(token)
  const basic = Buffer.from(`${username}:${token}`, "utf8").toString("base64")
  const header = `Authorization: Basic ${basic}`

  if (logger) {
    logger.maskSecret(token)
    if (encoded !== token) logger.maskSecret(encoded)
    logger.maskSecret(basic)
    logger.maskSecret(header)
  }

  const rawCount = existingEnv.GIT_CONFIG_COUNT?.trim()
  const baseIndex = rawCount && /^\d+$/.test(rawCount) ? Number(rawCount) : 0
  return {
    GIT_CONFIG_COUNT: String(baseIndex + 1),
    [`GIT_CONFIG_KEY_${baseIndex}`]: `http.${parsed.origin}/.extraHeader`,
    [`GIT_CONFIG_VALUE_${baseIndex}`]: header,
  }
}

function normalizeBase64(value: string): string {
  return value.replaceAll(/=+$/g, "")
}

function isStrictBase64Match(candidate: string, secrets: string[]): boolean {
  const decodedBuf = Buffer.from(candidate, "base64")
  if (
    normalizeBase64(decodedBuf.toString("base64")) !==
    normalizeBase64(candidate)
  ) {
    return false
  }
  const decoded = decodedBuf.toString("utf8")
  const colonIdx = decoded.indexOf(":")
  const password = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : decoded
  return secrets.some((s) => password === s || decoded === s)
}

export function redactSecrets(
  text: string,
  secrets: ReadonlyArray<string | undefined>,
): string {
  let sanitized = text.replace(BASIC_HEADER_RE, "Authorization: Basic ***")
  const validSecrets = secrets.filter(
    (s): s is string => typeof s === "string" && s.length > 0,
  )
  if (validSecrets.length === 0) return sanitized

  sanitized = sanitized.replace(BASE64_RUN_RE, (candidate) =>
    isStrictBase64Match(candidate, validSecrets) ? "***" : candidate,
  )

  for (const secret of validSecrets) {
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      sanitized = sanitized.replaceAll(encoded, "***")
    }
    sanitized = sanitized.replaceAll(secret, "***")
  }
  return sanitized
}

export type ExecGitOptions = {
  cwd: string
  secrets?: ReadonlyArray<string | undefined>
  env?: Record<string, string | undefined>
}

export async function execGit(
  args: readonly string[],
  options: ExecGitOptions,
): Promise<{ stdout: string; stderr: string }> {
  const proc = Bun.spawn(["git", ...args], {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env ? { env: options.env } : {}),
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  if (exitCode !== 0) {
    const safeStderr = redactSecrets(stderr.trim(), options.secrets ?? [])
    const safeArgs = redactSecrets(args.join(" "), options.secrets ?? [])
    throw new Error(
      `git ${safeArgs} failed with exit code ${exitCode}${safeStderr ? `: ${safeStderr}` : ""}; verify repository state and credentials.`,
    )
  }

  return { stdout, stderr }
}
