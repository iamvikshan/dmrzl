import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig, parseYamlConfig } from "./loader"
import type { ScopedLogger } from "./logger"

function createSilentLogger() {
  const warnings: string[] = []
  const masked: string[] = []
  const logger: ScopedLogger = {
    info: () => {},
    warning: (msg) => warnings.push(msg),
    error: () => {},
    debug: () => {},
    maskSecret: (secret) => masked.push(secret),
    group: (_name, fn) => Promise.resolve(fn()),
  }
  return { logger, warnings, masked }
}

const tempDirs: string[] = []

function makeTempConfig(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "rdnt-config-"))
  tempDirs.push(dir)
  const path = join(dir, "sync-config.yml")
  writeFileSync(path, yaml, "utf8")
  return path
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("parseYamlConfig", () => {
  it("parses valid YAML mappings", () => {
    const parsed = parseYamlConfig("github:\n  enabled: true\n")
    expect(parsed).toEqual({ github: { enabled: true } })
  })

  it("rejects empty YAML input", () => {
    expect(() => parseYamlConfig("   \n")).toThrow("empty configuration file")
  })

  it("rejects non-mapping YAML roots", () => {
    expect(() => parseYamlConfig("- item1\n- item2\n")).toThrow(
      "YAML root must be a non-empty mapping",
    )
  })
})

describe("loadConfig", () => {
  it("falls back to defaults with skipDrafts=true when config file is absent", () => {
    const { logger, warnings, masked } = createSilentLogger()
    const config = loadConfig({
      configPath: join(tmpdir(), "rdnt-missing-config-file.yml"),
      env: {
        GH_TOKEN: "ghp_test_token",
        GITLAB_TOKEN: "glpat_test_token",
        GITHUB_REPOSITORY: "iamvikshan/dmrzl",
      },
      logger,
    })

    expect(config.github.owner).toBe("iamvikshan")
    expect(config.github.repo).toBe("dmrzl")
    expect(config.gitlab.owner).toBe("iamvikshan")
    expect(config.gitlab.repo).toBe("dmrzl")
    expect(config.github.sync?.releases.skipDrafts).toBe(true)
    expect(config.gitlab.sync?.releases.skipDrafts).toBe(true)
    expect(masked).toEqual(["ghp_test_token", "glpat_test_token"])
    expect(warnings.some((w) => w.includes("using defaults"))).toBe(true)
  })

  it("does not auto-enable branches for issues-only sync (v2.0.2 rule)", () => {
    const { logger, warnings } = createSilentLogger()
    const configPath = makeTempConfig(`
github:
  enabled: true
  sync:
    branches:
      enabled: false
    tags:
      enabled: false
    releases:
      enabled: false
    pullRequests:
      enabled: false
    issues:
      enabled: true
gitlab:
  enabled: true
  sync:
    branches:
      enabled: false
    tags:
      enabled: false
    releases:
      enabled: false
    pullRequests:
      enabled: false
    issues:
      enabled: false
`)

    const config = loadConfig({
      configPath,
      env: { GH_TOKEN: "ghp_1", GITLAB_TOKEN: "glpat_1" },
      logger,
    })

    expect(config.github.sync?.issues.enabled).toBe(true)
    expect(config.github.sync?.branches.enabled).toBe(false)
    expect(warnings.some((w) => w.includes("auto-enabling branches"))).toBe(
      false,
    )
  })

  it("auto-enables tags, historySync, and branches when releases and PRs require them", () => {
    const { logger, warnings } = createSilentLogger()
    const configPath = makeTempConfig(`
github:
  enabled: true
  sync:
    branches:
      enabled: false
      historySync:
        enabled: false
    tags:
      enabled: false
    releases:
      enabled: true
      skipDrafts: false
    pullRequests:
      enabled: true
gitlab:
  enabled: true
  sync:
    branches:
      enabled: false
    tags:
      enabled: false
    releases:
      enabled: false
    pullRequests:
      enabled: false
    issues:
      enabled: false
`)

    const config = loadConfig({
      configPath,
      env: { GH_TOKEN: "ghp_1", GITLAB_TOKEN: "glpat_1" },
      logger,
    })

    expect(config.github.sync?.tags.enabled).toBe(true)
    expect(config.github.sync?.branches.historySync?.enabled).toBe(true)
    expect(config.github.sync?.branches.enabled).toBe(true)
    expect(config.github.sync?.releases.skipDrafts).toBe(false)
    expect(warnings.length).toBeGreaterThanOrEqual(3)
  })

  it("throws when required tokens are missing", () => {
    const { logger } = createSilentLogger()
    expect(() =>
      loadConfig({
        configPath: join(tmpdir(), "rdnt-missing-tokens.yml"),
        env: {},
        logger,
      }),
    ).toThrow("missing GitHub token")
  })
})
