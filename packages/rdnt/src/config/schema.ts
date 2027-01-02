import { z } from "zod"

import type { RdntConfig, SyncConfig } from "#types/rdnt"

export const BOT_BRANCH_DEFAULTS: readonly string[] = [
  "dependabot/*",
  "renovate/*",
  "copilot/*",
  "feature/*",
  "fix/*",
  "hotfix/*",
  "bugfix/*",
  "chore/*",
  "docs/*",
  "refactor/*",
  "test/*",
  "ci/*",
  "build/*",
  "perf/*",
  "style/*",
  "revert-*",
  "temp-*",
  "wip-*",
  "draft-*",
  "^\\d+-",
  "^(?![rR][eE][lL][eE][aA][sS][eE]-)[a-zA-Z]+-\\d+(?:-|$)",
]

export const PROTECTED_BRANCHES: readonly string[] = [
  "main",
  "master",
  "develop",
  "development",
  "staging",
  "production",
  "release",
]

/** Validates an explicit regex (`^...`) branch pattern; globs always pass. */
export function validateBranchPattern(
  pattern: string,
): { ok: true } | { ok: false; message: string } {
  if (!pattern.startsWith("^")) return { ok: true }
  try {
    new RegExp(pattern)
    return { ok: true }
  } catch (error) {
    // INTENTIONAL: return regex syntax error to schema validator and caller
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Matches a branch name against a glob (`*`) or explicit regex (`^...`). */
export function matchBranchPattern(name: string, pattern?: string): boolean {
  if (!pattern || pattern === "*") return true
  if (pattern.startsWith("^")) {
    const check = validateBranchPattern(pattern)
    if (!check.ok) {
      throw new Error(
        `invalid branch pattern regex "${pattern}": ${check.message}`,
      )
    }
    return new RegExp(pattern).test(name)
  }
  const escaped = pattern
    .replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("*", ".*")
  return new RegExp(`^${escaped}$`).test(name)
}

const CommentAttributionSchema = z.object({
  includeAuthor: z.boolean().default(true),
  includeTimestamp: z.boolean().default(true),
  includeSourceLink: z.boolean().default(true),
  format: z.enum(["quoted", "inline", "minimal"]).default("quoted"),
})

const DEFAULT_COMMENT_ATTRIBUTION = {
  includeAuthor: true,
  includeTimestamp: true,
  includeSourceLink: true,
  format: "quoted" as const,
}

const CommentSyncSchema = z.object({
  enabled: z.boolean().default(false),
  attribution: CommentAttributionSchema.default(DEFAULT_COMMENT_ATTRIBUTION),
  handleUpdates: z.boolean().default(true),
  preserveFormatting: z.boolean().default(true),
  // pending implementation — tracked in PR 4 (feat/rdnt-cli-and-action); currently treated identically to false
  syncReplies: z.boolean().default(true),
})

const DEFAULT_COMMENT_SYNC = {
  enabled: false,
  attribution: DEFAULT_COMMENT_ATTRIBUTION,
  handleUpdates: true,
  preserveFormatting: true,
  syncReplies: true,
}

export const BotBranchConfigSchema = z.object({
  strategy: z
    .enum(["delete-orphaned", "sync", "skip"])
    .default("delete-orphaned"),
  patterns: z
    .array(
      z
        .string()
        .refine((pattern) => validateBranchPattern(pattern).ok, {
          message: "invalid branch pattern regex",
        }),
    )
    .default([...BOT_BRANCH_DEFAULTS]),
})

export const BranchConfigSchema = z.object({
  enabled: z.boolean(),
  protected: z.boolean(),
  pattern: z
    .string()
    .refine((pattern) => validateBranchPattern(pattern).ok, {
      message: "invalid branch pattern regex",
    }),
  historySync: z
    .object({
      enabled: z.boolean().default(true),
      strategy: z
        .enum(["merge-timelines", "skip-diverged", "force-match"])
        .default("merge-timelines"),
      createMergeCommits: z.boolean().default(true),
      mergeMessage: z
        .string()
        .default("Sync: Merge timeline from {source} to {target}"),
    })
    .optional(),
  botBranches: BotBranchConfigSchema.optional(),
})

export const PullRequestConfigSchema = z.object({
  enabled: z.boolean(),
  autoMerge: z.boolean(),
  comments: CommentSyncSchema.default(DEFAULT_COMMENT_SYNC),
})

export const IssueConfigSchema = z.object({
  enabled: z.boolean(),
  comments: CommentSyncSchema.default(DEFAULT_COMMENT_SYNC),
})

export const DEFAULT_LATEST_RELEASE_STRATEGY = "point-to-latest" as const

const validatedPattern = z
  .string()
  .refine((pattern) => validateBranchPattern(pattern).ok, {
    message: "invalid branch pattern regex",
  })

export const ReleaseConfigSchema = z.object({
  enabled: z.boolean(),
  divergentCommitStrategy: z
    .enum(["skip", "create-anyway", "point-to-latest"])
    .default("skip"),
  latestReleaseStrategy: z
    .enum(["skip", "point-to-latest", "create-anyway"])
    .default(DEFAULT_LATEST_RELEASE_STRATEGY),
  skipDrafts: z.boolean().default(true),
  skipPreReleases: z.boolean().default(false),
  pattern: validatedPattern.default("*"),
  includeAssets: z.boolean().default(true),
})

export const TagConfigSchema = z.object({
  enabled: z.boolean(),
  divergentCommitStrategy: z
    .enum(["skip", "create-anyway", "point-to-latest"])
    .default("skip"),
  pattern: validatedPattern.default("*"),
})

export const SyncConfigSchema = z.object({
  branches: BranchConfigSchema,
  pullRequests: PullRequestConfigSchema,
  issues: IssueConfigSchema,
  releases: ReleaseConfigSchema,
  tags: TagConfigSchema,
})

export const GitHubConfigSchema = z.object({
  enabled: z.boolean(),
  token: z.string().optional(),
  owner: z.string().optional(),
  repo: z.string().optional(),
  sync: SyncConfigSchema.optional(),
})

export const GitLabConfigSchema = z.object({
  enabled: z.boolean(),
  projectId: z.number().int().positive().optional().nullable(),
  host: z.string().optional(),
  token: z.string().optional(),
  owner: z.string().optional(),
  repo: z.string().optional(),
  sync: SyncConfigSchema.optional(),
})

export const ConfigSchema = z.object({
  github: GitHubConfigSchema,
  gitlab: GitLabConfigSchema,
})

function defaultSyncConfig(): SyncConfig {
  return {
    branches: {
      enabled: true,
      protected: true,
      pattern: "*",
      historySync: {
        enabled: true,
        strategy: "merge-timelines",
        createMergeCommits: true,
        mergeMessage: "Sync: Merge timeline from {source} to {target}",
      },
      botBranches: {
        strategy: "delete-orphaned",
        patterns: [...BOT_BRANCH_DEFAULTS],
      },
    },
    tags: { enabled: true, divergentCommitStrategy: "skip", pattern: "*" },
    releases: {
      enabled: true,
      divergentCommitStrategy: "skip",
      latestReleaseStrategy: "point-to-latest",
      skipDrafts: true,
      skipPreReleases: false,
      pattern: "*",
      includeAssets: true,
    },
    pullRequests: {
      enabled: false,
      autoMerge: false,
      comments: {
        ...DEFAULT_COMMENT_SYNC,
        attribution: { ...DEFAULT_COMMENT_ATTRIBUTION },
      },
    },
    issues: {
      enabled: false,
      comments: {
        ...DEFAULT_COMMENT_SYNC,
        attribution: { ...DEFAULT_COMMENT_ATTRIBUTION },
      },
    },
  }
}

export function getDefaultConfig(): RdntConfig {
  return {
    github: { enabled: true, sync: defaultSyncConfig() },
    gitlab: { enabled: true, sync: defaultSyncConfig() },
  }
}
