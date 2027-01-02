#!/usr/bin/env bun
/**
 * `@dmrzl/rdnt` CLI — standalone GitHub/GitLab sync engine.
 *
 * Decoupled from `@dmrzl/core` (zero `axios` / `inquirer` dependencies).
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type { RdntConfig, SyncConfig } from "#types/rdnt"

import pkg from "../package.json"
import { GitHubClient } from "./clients/github"
import { GitLabClient } from "./clients/gitlab"
import {
  buildGitHubRemoteUrl,
  buildGitLabRemoteUrl,
  execGit,
  formatGitLabHost,
} from "./config/git"
import { loadConfig } from "./config/loader"
import { createLogger, type ScopedLogger } from "./config/logger"
import { runSync, type SyncReport, type SyncStepResult } from "./sync"

export type SyncDirection = "github-to-gitlab" | "gitlab-to-github" | "both"

type ParsedArgs = {
  command: string
  configPath?: string
  direction?: SyncDirection
  dryRun: boolean
  force: boolean
  help: boolean
  version: boolean
  error?: string
}

const VALID_DIRECTIONS = new Set<SyncDirection>([
  "github-to-gitlab",
  "gitlab-to-github",
  "both",
])

const HELP_TEXT = `
rdnt — cross-platform GitHub and GitLab mirror

USAGE
  rdnt <command> [options]

COMMANDS
  sync            mirror repository state between GitHub and GitLab
  diff, status    preview changes without mutating the target (alias for sync --dry-run)
  check           validate config file and required environment tokens
  init            write a starter .github/sync-config.yml

OPTIONS
  --config <path>          config file path (default: .github/sync-config.yml)
  --direction <dir>        github-to-gitlab | gitlab-to-github | both
  --dry-run                log planned actions without mutating target
  --force                  overwrite existing file in init
  -h, --help               show this help message
  -v, --version            show version
`.trim()

const STARTER_CONFIG = `github:
  enabled: true

gitlab:
  enabled: true
`

function firstNonEmpty(
  ...values: Array<string | undefined>
): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}

function resolveConfigPath(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): { path: string; explicit: boolean } {
  const explicit = firstNonEmpty(
    args.configPath,
    env.CONFIG_PATH,
    env.INPUT_CONFIG_PATH,
  )
  return explicit
    ? { path: explicit, explicit: true }
    : { path: ".github/sync-config.yml", explicit: false }
}

function requireExplicitConfigIfSet(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): string {
  const resolved = resolveConfigPath(args, env)
  if (resolved.explicit && !existsSync(resolved.path)) {
    throw new Error(`config file not found: ${resolved.path}`)
  }
  return resolved.path
}

function parseDirection(value: string | undefined): SyncDirection | undefined {
  if (!value) return undefined
  const normalized = value.trim().toLowerCase() as SyncDirection
  return VALID_DIRECTIONS.has(normalized) ? normalized : undefined
}

function parseFlagValue(
  argv: string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } | { error: string } {
  const arg = argv[index] ?? ""
  const eq = arg.indexOf("=")
  if (eq !== -1) {
    const val = arg.slice(eq + 1)
    if (!val) return { error: `missing value for ${flag}` }
    return { value: val, nextIndex: index }
  }
  const next = argv[index + 1]
  if (!next || next.startsWith("-")) {
    return { error: `missing value for ${flag}` }
  }
  return { value: next, nextIndex: index + 1 }
}

const BOOL_FLAGS: Record<string, "help" | "version" | "dryRun" | "force"> = {
  "-h": "help",
  "--help": "help",
  "-v": "version",
  "--version": "version",
  "--dry-run": "dryRun",
  "--force": "force",
}

function applyValueFlag(
  argv: string[],
  index: number,
  arg: string,
  parsed: ParsedArgs,
): { nextIndex: number } | { error: string } {
  if (arg === "--config" || arg.startsWith("--config=")) {
    const res = parseFlagValue(argv, index, "--config")
    if ("error" in res) return res
    parsed.configPath = res.value
    return { nextIndex: res.nextIndex }
  }
  if (arg === "--direction" || arg.startsWith("--direction=")) {
    const res = parseFlagValue(argv, index, "--direction")
    if ("error" in res) return res
    const dir = parseDirection(res.value)
    if (!dir) {
      return {
        error: `invalid direction "${res.value}"; expected github-to-gitlab, gitlab-to-github, or both`,
      }
    }
    parsed.direction = dir
    return { nextIndex: res.nextIndex }
  }
  return { error: `unknown option: ${arg}` }
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: "",
    dryRun: false,
    force: false,
    help: false,
    version: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ""
    const boolKey = BOOL_FLAGS[arg]
    if (boolKey) {
      parsed[boolKey] = true
      continue
    }
    if (arg.startsWith("-")) {
      const res = applyValueFlag(argv, i, arg, parsed)
      if ("error" in res) return { ...parsed, error: res.error }
      i = res.nextIndex
      continue
    }
    if (!parsed.command) {
      parsed.command = arg
    } else {
      return { ...parsed, error: `unexpected argument: ${arg}` }
    }
  }

  return parsed
}

function stepHasErrors(step: SyncStepResult): boolean {
  return step.errors.length > 0
}

function reportHasErrors(report: SyncReport): boolean {
  return (
    stepHasErrors(report.branches) ||
    stepHasErrors(report.tags) ||
    stepHasErrors(report.releases) ||
    stepHasErrors(report.issues) ||
    stepHasErrors(report.pullRequests) ||
    stepHasErrors(report.comments)
  )
}

function formatStep(name: string, step: SyncStepResult): string {
  return `${name}: +${step.created} ~${step.updated} -${step.deleted} skip=${step.skipped} err=${step.errors.length}`
}

function printReport(
  direction: "github-to-gitlab" | "gitlab-to-github",
  report: SyncReport,
  dryRun: boolean,
  log: ScopedLogger,
): void {
  const mode = dryRun ? "dry-run" : "sync"
  log.info(`[${mode}] ${direction} complete`)
  log.info(`  description updated: ${report.descriptionUpdated ? "yes" : "no"}`)
  log.info(`  ${formatStep("branches", report.branches)}`)
  log.info(`  ${formatStep("tags", report.tags)}`)
  log.info(`  ${formatStep("releases", report.releases)}`)
  log.info(`  ${formatStep("issues", report.issues)}`)
  log.info(`  ${formatStep("pullRequests", report.pullRequests)}`)
  log.info(`  ${formatStep("comments", report.comments)}`)
}

function resolveDirections(
  requested: SyncDirection | undefined,
  env: Record<string, string | undefined>,
): Array<"github-to-gitlab" | "gitlab-to-github"> {
  const envDirection = firstNonEmpty(
    env.SYNC_DIRECTION,
    env.INPUT_SYNC_DIRECTION,
  )
  const parsedEnvDirection = parseDirection(envDirection)
  if (!requested && envDirection && !parsedEnvDirection) {
    throw new Error(
      `invalid direction "${envDirection}"; expected github-to-gitlab, gitlab-to-github, or both`,
    )
  }
  const raw = requested ?? parsedEnvDirection ?? "github-to-gitlab"
  if (raw === "both") return ["github-to-gitlab", "gitlab-to-github"]
  return [raw]
}

function requireSyncConfig(config: RdntConfig): {
  ghToken: string
  ghOwner: string
  ghRepo: string
  glToken: string
  glOwner: string
  glRepo: string
  glHost: string
  glProjectId?: number | undefined
  ghSync: SyncConfig
  glSync: SyncConfig
} {
  if (!config.github.enabled || !config.gitlab.enabled) {
    throw new Error(
      "both github and gitlab must be enabled to run sync; check config file",
    )
  }
  const ghToken = config.github.token
  const ghOwner = config.github.owner
  const ghRepo = config.github.repo
  const glToken = config.gitlab.token
  const glOwner = config.gitlab.owner
  const glRepo = config.gitlab.repo
  if (!ghToken || !ghOwner || !ghRepo || !glToken || !glOwner || !glRepo) {
    throw new Error(
      "missing required GitHub or GitLab credentials/repository identity",
    )
  }
  if (!config.github.sync || !config.gitlab.sync) {
    throw new Error("missing sync configuration for github or gitlab")
  }
  return {
    ghToken,
    ghOwner,
    ghRepo,
    glToken,
    glOwner,
    glRepo,
    glHost: formatGitLabHost(config.gitlab.host),
    ...(typeof config.gitlab.projectId === "number"
      ? { glProjectId: config.gitlab.projectId }
      : {}),
    ghSync: config.github.sync,
    glSync: config.gitlab.sync,
  }
}

function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false
  return ["true", "1", "yes"].includes(value.trim().toLowerCase())
}

function isDryRunMode(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): boolean {
  return (
    args.dryRun ||
    args.command === "diff" ||
    args.command === "status" ||
    isTruthyEnv(env.DRY_RUN) ||
    isTruthyEnv(env.INPUT_DRY_RUN)
  )
}

function warnDeferredConfig(
  direction: "github-to-gitlab" | "gitlab-to-github",
  config: SyncConfig,
  log: ScopedLogger,
): void {
  const deferred: string[] = []
  if (config.releases.enabled && config.releases.includeAssets) {
    deferred.push("releases.includeAssets")
  }
  if (config.pullRequests.enabled && config.pullRequests.autoMerge) {
    deferred.push("pullRequests.autoMerge")
  }
  const hasCommentReplies =
    (config.issues.enabled &&
      config.issues.comments.enabled &&
      config.issues.comments.syncReplies) ||
    (config.pullRequests.enabled &&
      config.pullRequests.comments.enabled &&
      config.pullRequests.comments.syncReplies)
  if (hasCommentReplies) {
    deferred.push("comments.syncReplies")
  }
  if (deferred.length > 0) {
    log.warning(
      `${direction}: deferred config option(s) enabled but not yet implemented: ${deferred.join(", ")} (tracked in .gossip/rdnt-deferred-debt.md)`,
    )
  }
}

function buildSyncRunArgs(
  direction: "github-to-gitlab" | "gitlab-to-github",
  resolved: ReturnType<typeof requireSyncConfig>,
  github: GitHubClient,
  gitlab: GitLabClient,
  workDir: string,
  env: Record<string, string | undefined>,
  dryRun: boolean,
  log: ScopedLogger,
) {
  const ghUrl = buildGitHubRemoteUrl(resolved.ghOwner, resolved.ghRepo)
  const glUrl = buildGitLabRemoteUrl(
    resolved.glHost,
    `${resolved.glOwner}/${resolved.glRepo}`,
  )
  const src =
    direction === "github-to-gitlab"
      ? { client: github, url: ghUrl, token: resolved.ghToken }
      : { client: gitlab, url: glUrl, token: resolved.glToken }
  const tgt =
    direction === "github-to-gitlab"
      ? {
          client: gitlab,
          url: glUrl,
          token: resolved.glToken,
          config: resolved.glSync,
        }
      : {
          client: github,
          url: ghUrl,
          token: resolved.ghToken,
          config: resolved.ghSync,
        }
  return {
    sourceClient: src.client,
    targetClient: tgt.client,
    sourceRemoteUrl: src.url,
    targetRemoteUrl: tgt.url,
    sourceToken: src.token,
    targetToken: tgt.token,
    config: tgt.config,
    cwd: workDir,
    gitEnv: env,
    dryRun,
    logger: log,
  }
}

async function runSyncCommand(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
  log: ScopedLogger,
): Promise<number> {
  const dryRun = isDryRunMode(args, env)
  const configPath = requireExplicitConfigIfSet(args, env)
  const config = loadConfig({ configPath, env, logger: log })
  const resolved = requireSyncConfig(config)
  const directions = resolveDirections(args.direction, env)
  const github = new GitHubClient({
    token: resolved.ghToken,
    repo: { owner: resolved.ghOwner, repo: resolved.ghRepo },
    logger: log,
  })
  const gitlab = new GitLabClient({
    token: resolved.glToken,
    host: resolved.glHost,
    repo: { owner: resolved.glOwner, repo: resolved.glRepo },
    ...(resolved.glProjectId !== undefined
      ? { projectId: resolved.glProjectId }
      : {}),
    logger: log,
  })

  const workDir = mkdtempSync(join(tmpdir(), "rdnt-sync-"))
  let failed = false
  try {
    await execGit(["init", "-q"], { cwd: workDir, env })
    for (const direction of directions) {
      const targetConfig =
        direction === "github-to-gitlab" ? resolved.glSync : resolved.ghSync
      warnDeferredConfig(direction, targetConfig, log)
      const report = await runSync(
        buildSyncRunArgs(
          direction,
          resolved,
          github,
          gitlab,
          workDir,
          env,
          dryRun,
          log,
        ),
      )
      printReport(direction, report, dryRun, log)
      if (reportHasErrors(report)) failed = true
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }

  return failed ? 1 : 0
}

function runCheckCommand(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
  log: ScopedLogger,
): number {
  const configPath = requireExplicitConfigIfSet(args, env)
  const config = loadConfig({ configPath, env, logger: log })
  log.info(
    `config valid: github=${config.github.enabled} gitlab=${config.gitlab.enabled}`,
  )
  return 0
}

function runInitCommand(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
  log: ScopedLogger,
): number {
  const targetPath = resolveConfigPath(args, env).path
  if (existsSync(targetPath) && !args.force) {
    console.error(
      `rdnt init: ${targetPath} already exists (pass --force to overwrite)`,
    )
    return 1
  }
  mkdirSync(dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, STARTER_CONFIG, "utf8")
  log.info(`wrote starter config to ${targetPath}`)
  return 0
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const args = parseArgs(argv)
  if (args.error) {
    console.error(`rdnt: ${args.error}`)
    console.error("run 'rdnt --help' for usage.")
    return 1
  }
  if (args.help) {
    console.log(HELP_TEXT)
    return 0
  }
  if (args.version) {
    console.log(pkg.version)
    return 0
  }
  if (!args.command) {
    console.log(HELP_TEXT)
    return 0
  }

  const log = createLogger("rdnt", env)
  try {
    switch (args.command) {
      case "sync":
      case "diff":
      case "status":
        return await runSyncCommand(args, env, log)
      case "check":
        return runCheckCommand(args, env, log)
      case "init":
        return runInitCommand(args, env, log)
      default:
        console.error(`rdnt: unknown command "${args.command}"`)
        console.error("run 'rdnt --help' for usage.")
        return 1
    }
  } catch (error) {
    // INTENTIONAL: top-level CLI boundary logs the failure and returns exit code 1
    const message = error instanceof Error ? error.message : String(error)
    log.error(message)
    return 1
  }
}

if (import.meta.main) {
  process.exit(await runCli())
}
