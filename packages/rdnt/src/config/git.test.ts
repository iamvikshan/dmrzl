import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  assertSafeEndpointUrl,
  buildGitAuthEnv,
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
  it("normalizes GitLab hosts, allows loopback http, and builds remote URLs", () => {
    expect(formatGitLabHost(undefined)).toBe("https://gitlab.com")
    expect(formatGitLabHost("gitlab.example.com/")).toBe(
      "https://gitlab.example.com",
    )
    expect(formatGitLabHost("http://localhost:8080///")).toBe(
      "http://localhost:8080",
    )
    expect(formatGitLabHost("http://127.0.0.2:8080")).toBe(
      "http://127.0.0.2:8080",
    )
    expect(formatGitLabHost("http://[::1]:8080")).toBe("http://[::1]:8080")
    expect(formatGitLabHost("::1:8443")).toBe("https://[::1]:8443")
    expect(formatGitLabHost("https://example.com/gitlab///")).toBe(
      "https://example.com/gitlab",
    )
    expect(
      buildGitLabRemoteUrl("https://example.com/gitlab/", "/org/repo.git"),
    ).toBe("https://example.com/gitlab/org/repo.git")
    expect(buildGitLabRemoteUrl("gitlab.com", "/org/repo.git")).toBe(
      "https://gitlab.com/org/repo.git",
    )
    expect(buildGitHubRemoteUrl("iamvikshan", "dmrzl")).toBe(
      "https://github.com/iamvikshan/dmrzl.git",
    )
  })

  it("rejects non-loopback http, non-http(s) schemes, and embedded userinfo", () => {
    expect(() => assertSafeEndpointUrl("http://gitlab.example.com")).toThrow(
      "cleartext http://",
    )
    expect(() => assertSafeEndpointUrl("file:///etc/passwd")).toThrow(
      "unsupported endpoint scheme",
    )
    expect(() =>
      assertSafeEndpointUrl("https://user:pass@gitlab.example.com"),
    ).toThrow("embedded username or password")
    expect(() => formatGitLabHost("http://gitlab.example.com")).toThrow(
      "cleartext http://",
    )
  })

  it("builds GIT_CONFIG_* auth env appending onto existing GIT_CONFIG_COUNT", () => {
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
    const env = buildGitAuthEnv(
      "https://gitlab.com/org/repo.git",
      "oauth2",
      token,
      logger,
      { GIT_CONFIG_COUNT: "2" },
    )

    expect(env.GIT_CONFIG_COUNT).toBe("3")
    expect(env.GIT_CONFIG_KEY_2).toBe("http.https://gitlab.com/.extraHeader")
    expect(env.GIT_CONFIG_VALUE_2).toStartWith("Authorization: Basic ")
    expect(masked).toContain(token)
    expect(masked).toContain(encodeURIComponent(token))
    expect(masked.length).toBe(4)
  })

  it("redacts raw, URL-encoded, header, and username-agnostic basic-auth secrets without false positives", () => {
    const token = "glpat_sec/ret+1"
    const encoded = encodeURIComponent(token)
    const ciBasic = Buffer.from(`gitlab-ci-token:${token}`, "utf8").toString(
      "base64",
    )
    const gitBasic = Buffer.from(`git:${token}`, "utf8").toString("base64")
    const innocentBase64 = Buffer.from("user:othervalue123", "utf8").toString(
      "base64",
    )
    const raw = `raw=${token} enc=${encoded} ci=${ciBasic} git=${gitBasic} hdr=Authorization: Basic ZHVtbXk6dmFsdWU= keep=${innocentBase64}`
    const safe = redactSecrets(raw, [token, undefined])

    expect(safe).toBe(
      `raw=*** enc=*** ci=*** git=*** hdr=Authorization: Basic *** keep=${innocentBase64}`,
    )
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
