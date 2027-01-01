/** Bun-native git command runner, remote URL builders, and secret redaction. */

import type { ScopedLogger } from "./logger"

export function formatGitLabHost(rawHost?: string): string {
  const trimmed = (rawHost ?? "https://gitlab.com").trim().replace(/\/+$/, "")
  const base = trimmed.length > 0 ? trimmed : "https://gitlab.com"
  if (base.startsWith("http://") || base.startsWith("https://")) {
    return base
  }
  return `https://${base}`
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

export function buildGitAuthArgs(
  remoteUrl: string,
  username: string,
  token?: string,
  logger?: ScopedLogger,
): string[] {
  if (!token) return []

  const encoded = encodeURIComponent(token)
  const basic = Buffer.from(`${username}:${token}`, "utf8").toString("base64")
  const header = `Authorization: Basic ${basic}`

  if (logger) {
    logger.maskSecret(token)
    if (encoded !== token) logger.maskSecret(encoded)
    logger.maskSecret(basic)
    logger.maskSecret(header)
  }

  const origin = new URL(remoteUrl).origin
  return ["-c", `http.${origin}/.extraHeader=${header}`]
}

export function redactSecrets(
  text: string,
  secrets: ReadonlyArray<string | undefined>,
): string {
  let sanitized = text
  for (const secret of secrets) {
    if (!secret) continue
    sanitized = sanitized.replaceAll(secret, "***")
    const encoded = encodeURIComponent(secret)
    if (encoded !== secret) {
      sanitized = sanitized.replaceAll(encoded, "***")
    }
    const glBasic = Buffer.from(`oauth2:${secret}`, "utf8").toString("base64")
    sanitized = sanitized.replaceAll(glBasic, "***")
    const ghBasic = Buffer.from(`x-access-token:${secret}`, "utf8").toString(
      "base64",
    )
    sanitized = sanitized.replaceAll(ghBasic, "***")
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
