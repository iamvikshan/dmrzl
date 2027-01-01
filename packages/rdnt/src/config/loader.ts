import { existsSync, readFileSync } from "node:fs"

import { ZodError } from "zod"

import type { RdntConfig, SyncConfig } from "#types/rdnt"

import { createLogger, type ScopedLogger } from "./logger"
import { ConfigSchema, getDefaultConfig } from "./schema"

export type LoadConfigOptions = {
  configPath?: string
  env?: Record<string, string | undefined>
  logger?: ScopedLogger
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>,
): T {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue
    const existing = result[key]
    if (isPlainObject(existing) && isPlainObject(value)) {
      result[key] = deepMerge(existing, value)
    } else {
      result[key] = value
    }
  }
  return result as T
}

function firstNonEmpty(
  ...values: Array<string | undefined>
): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}

function parseRepoSlug(
  slug: string | undefined,
): { owner: string; repo: string } | null {
  if (!slug) return null
  const idx = slug.lastIndexOf("/")
  if (idx <= 0 || idx === slug.length - 1) return null
  const owner = slug.slice(0, idx).trim()
  const repo = slug.slice(idx + 1).trim()
  if (!owner || !repo) return null
  return { owner, repo }
}

function applyDependencyRules(
  sync: SyncConfig,
  platform: "github" | "gitlab",
  log: ScopedLogger,
): void {
  if (sync.releases.enabled && !sync.tags.enabled) {
    log.warning(
      `${platform}: releases enabled without tags; auto-enabling tags to prevent orphaned releases`,
    )
    sync.tags.enabled = true
  }

  if (
    (sync.tags.enabled || sync.releases.enabled) &&
    sync.branches.historySync &&
    !sync.branches.historySync.enabled
  ) {
    log.warning(
      `${platform}: tags/releases enabled without historySync; auto-enabling historySync`,
    )
    sync.branches.historySync.enabled = true
  }

  if (sync.pullRequests.enabled && !sync.branches.enabled) {
    log.warning(
      `${platform}: pullRequests enabled without branches; auto-enabling branches`,
    )
    sync.branches.enabled = true
  }
}

function resolveTokensAndRepos(
  config: RdntConfig,
  env: Record<string, string | undefined>,
  log: ScopedLogger,
): RdntConfig {
  const ghRepoFromEnv = parseRepoSlug(env.GITHUB_REPOSITORY)
  const ghToken = firstNonEmpty(
    env.GH_TOKEN,
    env.INPUT_GH_TOKEN,
    env.GITHUB_TOKEN,
    config.github.token,
  )
  const glToken = firstNonEmpty(
    env.GITLAB_TOKEN,
    env.INPUT_GITLAB_TOKEN,
    env.GL_TOKEN,
    config.gitlab.token,
  )
  const glHost = firstNonEmpty(
    config.gitlab.host,
    env.GITLAB_HOST,
    env.INPUT_GITLAB_HOST,
  )

  if (ghToken) log.maskSecret(ghToken)
  if (glToken) log.maskSecret(glToken)

  const ghOwner = firstNonEmpty(config.github.owner, ghRepoFromEnv?.owner)
  const ghRepo = firstNonEmpty(config.github.repo, ghRepoFromEnv?.repo)
  const glOwner = firstNonEmpty(config.gitlab.owner, ghOwner)
  const glRepo = firstNonEmpty(config.gitlab.repo, ghRepo)

  const resolved: RdntConfig = {
    github: { ...config.github, token: ghToken, owner: ghOwner, repo: ghRepo },
    gitlab: {
      ...config.gitlab,
      token: glToken,
      host: glHost,
      owner: glOwner,
      repo: glRepo,
    },
  }

  validateCredentials(resolved)
  return resolved
}

function validateCredentials(config: RdntConfig): void {
  const errors: string[] = []
  if (config.github.enabled) {
    if (!config.github.token) {
      errors.push(
        "missing GitHub token: set GH_TOKEN (or GITHUB_TOKEN) in the environment",
      )
    }
    if (!config.github.owner || !config.github.repo) {
      errors.push(
        "missing GitHub repository identity: set github.owner/github.repo or GITHUB_REPOSITORY",
      )
    }
  }
  if (config.gitlab.enabled) {
    if (!config.gitlab.token) {
      errors.push(
        "missing GitLab token: set GITLAB_TOKEN (or GL_TOKEN) in the environment",
      )
    }
    if (!config.gitlab.owner || !config.gitlab.repo) {
      errors.push(
        "missing GitLab repository identity: set gitlab.owner/gitlab.repo or GITHUB_REPOSITORY",
      )
    }
  }
  if (errors.length > 0) {
    throw new Error(`config validation failed: ${errors.join("; ")}`)
  }
}

export function parseYamlConfig(rawYaml: string): Record<string, unknown> {
  if (!rawYaml.trim()) {
    throw new Error(
      "empty configuration file: provide valid YAML or remove the file to use defaults",
    )
  }
  const parsed = Bun.YAML.parse(rawYaml)
  if (!isPlainObject(parsed) || Object.keys(parsed).length === 0) {
    throw new Error(
      "invalid configuration: YAML root must be a non-empty mapping",
    )
  }
  return parsed
}

export function loadConfig(options: LoadConfigOptions = {}): RdntConfig {
  const env = options.env ?? process.env
  const log = options.logger ?? createLogger("config", env)
  const configPath =
    options.configPath ??
    firstNonEmpty(env.CONFIG_PATH, env.INPUT_CONFIG_PATH) ??
    ".github/sync-config.yml"

  const defaults = getDefaultConfig()
  let merged: unknown = defaults

  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8")
    const parsed = parseYamlConfig(raw)
    merged = deepMerge(defaults, parsed)
    log.info(`loaded config from ${configPath}`)
  } else {
    log.warning(`config not found at ${configPath}; using defaults`)
  }

  let validated: RdntConfig
  try {
    validated = ConfigSchema.parse(merged)
  } catch (error) {
    if (error instanceof ZodError) {
      const details = error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")
      throw new Error(
        `config schema validation failed (${details}); check ${configPath}`,
        { cause: error },
      )
    }
    throw error
  }

  if (validated.github.enabled && validated.github.sync) {
    applyDependencyRules(validated.github.sync, "github", log)
  }
  if (validated.gitlab.enabled && validated.gitlab.sync) {
    applyDependencyRules(validated.gitlab.sync, "gitlab", log)
  }

  return resolveTokensAndRepos(validated, env, log)
}
