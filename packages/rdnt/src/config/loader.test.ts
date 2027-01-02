import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig, parseYamlConfig } from "./loader"
import type { ScopedLogger } from "./logger"
import {
  BOT_BRANCH_DEFAULTS,
  ConfigSchema,
  getDefaultConfig,
  matchBranchPattern,
} from "./schema"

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

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "rdnt-config-"))
  tempDirs.push(dir)
  return dir
}

function makeTempConfig(yaml: string): string {
  const path = join(makeTempDir(), "sync-config.yml")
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

describe("schema defaults and branch pattern matching", () => {
  it("populates default botBranches.patterns from BOT_BRANCH_DEFAULTS", () => {
    const defaults = getDefaultConfig()
    expect(defaults.github.sync?.branches.botBranches?.patterns).toEqual([
      ...BOT_BRANCH_DEFAULTS,
    ])
    expect(defaults.gitlab.sync?.branches.botBranches?.patterns).toEqual([
      ...BOT_BRANCH_DEFAULTS,
    ])
  })

  it("matches both glob patterns and anchored regexes", () => {
    expect(matchBranchPattern("dependabot/npm_and_yarn", "dependabot/*")).toBe(
      true,
    )
    expect(matchBranchPattern("feat/rdnt", "dependabot/*")).toBe(false)
    expect(matchBranchPattern("123-fix-bug", "^\\d+-")).toBe(true)
    expect(matchBranchPattern("PROJ-42-auth", "^[a-zA-Z]+-\\d+")).toBe(true)
    expect(matchBranchPattern("main", "^\\d+-")).toBe(false)
    expect(() => matchBranchPattern("main", "^[unclosed")).toThrow(
      'invalid branch pattern regex "^[unclosed"',
    )
  })

  it("rejects invalid ^... regexes in branch and botBranches schemas", () => {
    const { logger } = createSilentLogger()
    const badPatternPath = makeTempConfig(`
github:
  enabled: true
  sync:
    branches:
      enabled: true
      protected: true
      pattern: "^[unclosed"
    tags:
      enabled: false
    releases:
      enabled: false
    pullRequests:
      enabled: false
    issues:
      enabled: false
gitlab:
  enabled: false
`)
    expect(() =>
      loadConfig({
        configPath: badPatternPath,
        env: { GH_TOKEN: "ghp_1", GITHUB_REPOSITORY: "iamvikshan/dmrzl" },
        logger,
      }),
    ).toThrow("invalid branch pattern regex")

    const badBotPath = makeTempConfig(`
github:
  enabled: true
  sync:
    branches:
      enabled: true
      protected: true
      pattern: "*"
      botBranches:
        strategy: delete-orphaned
        patterns:
          - "^[unclosed"
    tags:
      enabled: false
    releases:
      enabled: false
    pullRequests:
      enabled: false
    issues:
      enabled: false
gitlab:
  enabled: false
`)
    expect(() =>
      loadConfig({
        configPath: badBotPath,
        env: { GH_TOKEN: "ghp_1", GITHUB_REPOSITORY: "iamvikshan/dmrzl" },
        logger,
      }),
    ).toThrow("invalid branch pattern regex")
  })
})

describe("loadConfig", () => {
  it("falls back to defaults with skipDrafts=true when config file is absent", () => {
    const { logger, warnings, masked } = createSilentLogger()
    const missingPath = join(makeTempDir(), "missing.yml")
    const config = loadConfig({
      configPath: missingPath,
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
      env: {
        GH_TOKEN: "ghp_1",
        GITLAB_TOKEN: "glpat_1",
        GITHUB_REPOSITORY: "iamvikshan/dmrzl",
      },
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
      env: {
        GH_TOKEN: "ghp_1",
        GITLAB_TOKEN: "glpat_1",
        GITHUB_REPOSITORY: "iamvikshan/dmrzl",
      },
      logger,
    })

    expect(config.github.sync?.tags.enabled).toBe(true)
    expect(config.github.sync?.branches.historySync?.enabled).toBe(true)
    expect(config.github.sync?.branches.enabled).toBe(true)
    expect(config.github.sync?.releases.skipDrafts).toBe(false)
    expect(warnings.length).toBeGreaterThanOrEqual(3)
  })

  it("rejects whitespace-only YAML tokens and validates enabled platform repo identity", () => {
    const { logger } = createSilentLogger()
    const whitespaceTokenPath = makeTempConfig(`
github:
  enabled: true
  token: "   "
  owner: "iamvikshan"
  repo: "dmrzl"
gitlab:
  enabled: false
`)
    expect(() =>
      loadConfig({ configPath: whitespaceTokenPath, env: {}, logger }),
    ).toThrow("missing GitHub token")

    const missingIdentityPath = makeTempConfig(`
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
      enabled: false
gitlab:
  enabled: false
`)
    expect(() =>
      loadConfig({
        configPath: missingIdentityPath,
        env: { GH_TOKEN: "ghp_only" },
        logger,
      }),
    ).toThrow("missing GitHub repository identity")
  })

  it("throws when required tokens are missing", () => {
    const { logger } = createSilentLogger()
    expect(() =>
      loadConfig({
        configPath: join(makeTempDir(), "missing-tokens.yml"),
        env: {},
        logger,
      }),
    ).toThrow("missing GitHub token")
  })

  it("inherits BOT_BRANCH_DEFAULTS when botBranches omits patterns", () => {
    const parsed = ConfigSchema.parse({
      github: {
        enabled: true,
        sync: {
          ...getDefaultConfig().github.sync,
          branches: {
            enabled: true,
            protected: true,
            pattern: "*",
            botBranches: { strategy: "skip" },
          },
        },
      },
      gitlab: { enabled: false },
    })
    expect(parsed.github.sync?.branches.botBranches?.patterns).toEqual([
      ...BOT_BRANCH_DEFAULTS,
    ])
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("release-1.0", p)),
    ).toBe(false)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("release-2-beta", p)),
    ).toBe(false)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("Release-2-beta", p)),
    ).toBe(false)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("RELEASE-2-beta", p)),
    ).toBe(false)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("123-fix", p)),
    ).toBe(true)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("JIRA-42", p)),
    ).toBe(true)
    expect(
      BOT_BRANCH_DEFAULTS.some((p) => matchBranchPattern("PROJ-42-auth", p)),
    ).toBe(true)
  })
})
