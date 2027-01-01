import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  buildGitAuthArgs,
  buildGitHubRemoteUrl,
  buildGitLabRemoteUrl,
  execGit,
  formatGitLabHost,
  redactSecrets,
} from "./git"
import type { ScopedLogger } from "./logger"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rdnt-git-"))
  tempDirs.push(dir)
  return dir
}

function cleanGitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_")) env[key] = value
  }
  return env
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("git URL and auth helpers", () => {
  it("normalizes GitLab hosts and builds remote URLs", () => {
    expect(formatGitLabHost(undefined)).toBe("https://gitlab.com")
    expect(formatGitLabHost("gitlab.example.com/")).toBe(
      "https://gitlab.example.com",
    )
    expect(formatGitLabHost("http://localhost:8080///")).toBe(
      "http://localhost:8080",
    )
    expect(buildGitLabRemoteUrl("gitlab.com", "/org/repo.git")).toBe(
      "https://gitlab.com/org/repo.git",
    )
    expect(buildGitHubRemoteUrl("iamvikshan", "dmrzl")).toBe(
      "https://github.com/iamvikshan/dmrzl.git",
    )
  })

  it("builds scoped extraHeader auth args and masks all token forms", () => {
    const masked: string[] = []
    const logger: ScopedLogger = {
      info: () => {},
      warning: () => {},
      error: () => {},
      debug: () => {},
      maskSecret: (s) => masked.push(s),
      group: (_name, fn) => Promise.resolve(fn()),
    }

    const token = "tok/with+special=chars"
    const args = buildGitAuthArgs(
      "https://gitlab.com/org/repo.git",
      "oauth2",
      token,
      logger,
    )

    expect(args[0]).toBe("-c")
    expect(args[1]).toStartWith("http.https://gitlab.com/.extraHeader=")
    expect(masked).toContain(token)
    expect(masked).toContain(encodeURIComponent(token))
    expect(masked.length).toBe(4)
  })

  it("redacts raw, URL-encoded, and basic-auth encoded secrets", () => {
    const token = "glpat_sec/ret+1"
    const encoded = encodeURIComponent(token)
    const glBasic = Buffer.from(`oauth2:${token}`, "utf8").toString("base64")
    const ghBasic = Buffer.from(`x-access-token:${token}`, "utf8").toString(
      "base64",
    )
    const raw = `raw=${token} enc=${encoded} gl=${glBasic} gh=${ghBasic}`
    const safe = redactSecrets(raw, [token, undefined])

    expect(safe).toBe("raw=*** enc=*** gl=*** gh=***")
  })
})

describe("execGit", () => {
  it("runs git commands in a clean temp repository and redacts secrets on failure", async () => {
    const dir = makeTempDir()
    const env = cleanGitEnv()

    await execGit(["init", "-q"], { cwd: dir, env })
    const { stdout } = await execGit(["rev-parse", "--is-inside-work-tree"], {
      cwd: dir,
      env,
    })
    expect(stdout.trim()).toBe("true")

    const secret = "ghp_super_secret_token"
    const err = await execGit(["show", `nonexistent-${secret}`], {
      cwd: dir,
      env,
      secrets: [secret],
    }).catch((error: unknown) => error)

    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain("nonexistent-***")
    expect((err as Error).message).not.toContain(secret)
  })
})
