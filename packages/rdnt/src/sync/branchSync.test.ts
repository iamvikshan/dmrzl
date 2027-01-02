import { afterEach, describe, expect, it } from "bun:test"
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Branch, BranchConfig, SyncClient } from "#types/rdnt"

import { execGit } from "../config/git"
import { syncBranches } from "./branchSync"

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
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

function stubClient(
  platform: "github" | "gitlab",
  branches: Branch[],
  deleted: string[] = [],
): SyncClient {
  return {
    platform,
    repo: { owner: "iamvikshan", repo: "dmrzl" },
    getRepoInfo: () =>
      Promise.resolve({ owner: "iamvikshan", repo: "dmrzl", description: "" }),
    getVisibility: () => Promise.resolve("private"),
    updateDescription: () => Promise.resolve(),
    fetchBranches: () => Promise.resolve(branches),
    createBranch: () => Promise.resolve(),
    deleteBranch: (name) => {
      deleted.push(name)
      return Promise.resolve()
    },
    commitExists: () => Promise.resolve(true),
    fetchTags: () => Promise.resolve([]),
    createTag: () => Promise.resolve(),
    fetchReleases: () => Promise.resolve([]),
    createRelease: (r) => Promise.resolve(r),
    updateRelease: () => Promise.resolve(),
    downloadReleaseAsset: () => Promise.resolve(new Uint8Array()),
    uploadReleaseAsset: () => Promise.resolve(),
    fetchIssues: () => Promise.resolve([]),
    createIssue: () => Promise.resolve(1),
    updateIssue: () => Promise.resolve(),
    addIssueComment: () => Promise.resolve(1),
    updateIssueComment: () => Promise.resolve(),
    fetchPullRequests: () => Promise.resolve([]),
    createPullRequest: () => Promise.resolve(1),
    updatePullRequest: () => Promise.resolve(),
    addPullRequestComment: () => Promise.resolve(1),
    updatePullRequestComment: () => Promise.resolve(),
  }
}

describe("syncBranches", () => {
  it("pushes new branches, rejects stale --force-with-lease updates, and deletes orphaned bot branches", async () => {
    const env = cleanGitEnv()
    const sourceBare = makeTempDir("rdnt-src-bare-")
    const targetBare = makeTempDir("rdnt-tgt-bare-")
    const work = makeTempDir("rdnt-work-")
    const syncWork = makeTempDir("rdnt-sync-")

    await execGit(["init", "--bare", "-q"], { cwd: sourceBare, env })
    await execGit(["init", "--bare", "-q"], { cwd: targetBare, env })
    await execGit(["init", "-q"], { cwd: syncWork, env })

    await execGit(["init", "-q", "-b", "feat/sync"], { cwd: work, env })
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: work,
      env,
    })
    await execGit(["config", "user.name", "Test"], { cwd: work, env })
    writeFileSync(join(work, "a.txt"), "v1\n")
    await execGit(["add", "a.txt"], { cwd: work, env })
    await execGit(["commit", "-q", "-m", "v1"], { cwd: work, env })
    const v1Sha = (
      await execGit(["rev-parse", "HEAD"], { cwd: work, env })
    ).stdout.trim()

    await execGit(["push", sourceBare, "HEAD:refs/heads/feat/sync"], {
      cwd: work,
      env,
    })
    await execGit(["push", targetBare, "HEAD:refs/heads/dependabot/old"], {
      cwd: work,
      env,
    })

    const config: BranchConfig = {
      enabled: true,
      protected: true,
      pattern: "*",
      botBranches: { strategy: "delete-orphaned", patterns: ["dependabot/*"] },
    }

    const deleted: string[] = []
    const createResult = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "feat/sync", sha: v1Sha, protected: false },
      ]),
      targetClient: stubClient(
        "gitlab",
        [{ name: "dependabot/old", sha: v1Sha, protected: false }],
        deleted,
      ),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config,
      cwd: syncWork,
      gitEnv: env,
    })
    expect(createResult.created).toBe(1)
    expect(createResult.deleted).toBe(1)
    expect(createResult.errors).toEqual([])
    expect(deleted).toEqual([])

    // Advance source commit to v2
    writeFileSync(join(work, "a.txt"), "v2\n")
    await execGit(["commit", "-q", "-am", "v2"], { cwd: work, env })
    const v2Sha = (
      await execGit(["rev-parse", "HEAD"], { cwd: work, env })
    ).stdout.trim()
    await execGit(["push", sourceBare, "HEAD:refs/heads/feat/sync"], {
      cwd: work,
      env,
    })

    // Passing a stale expected SHA must fail loudly via --force-with-lease
    const staleResult = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "feat/sync", sha: v2Sha, protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        {
          name: "feat/sync",
          sha: "0000000000000000000000000000000000000000",
          protected: false,
        },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config,
      cwd: syncWork,
      gitEnv: env,
    })
    expect(staleResult.updated).toBe(0)
    expect(staleResult.errors).toHaveLength(1)
    expect(staleResult.errors[0]).toContain("stale")

    // Passing the actual remote SHA succeeds atomically
    const updateResult = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "feat/sync", sha: v2Sha, protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        { name: "feat/sync", sha: v1Sha, protected: false },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config,
      cwd: syncWork,
      gitEnv: env,
    })
    expect(updateResult.updated).toBe(1)
    expect(updateResult.errors).toEqual([])
    const targetHead = (
      await execGit(["rev-parse", "refs/heads/feat/sync"], {
        cwd: targetBare,
        env,
      })
    ).stdout.trim()
    expect(targetHead).toBe(v2Sha)
  })

  it("skips non-fast-forward pushes when historySync is disabled instead of overwriting target-only commits", async () => {
    const env = cleanGitEnv()
    const sourceBare = makeTempDir("rdnt-src-ff-")
    const targetBare = makeTempDir("rdnt-tgt-ff-")
    const workSrc = makeTempDir("rdnt-work-src-")
    const workTgt = makeTempDir("rdnt-work-tgt-")
    const syncWork = makeTempDir("rdnt-sync-ff-")

    await execGit(["init", "--bare", "-q"], { cwd: sourceBare, env })
    await execGit(["init", "--bare", "-q"], { cwd: targetBare, env })
    await execGit(["init", "-q"], { cwd: syncWork, env })

    // shared base commit
    await execGit(["init", "-q", "-b", "main"], { cwd: workSrc, env })
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: workSrc,
      env,
    })
    await execGit(["config", "user.name", "Test"], { cwd: workSrc, env })
    writeFileSync(join(workSrc, "base.txt"), "base\n")
    await execGit(["add", "base.txt"], { cwd: workSrc, env })
    await execGit(["commit", "-q", "-m", "base"], { cwd: workSrc, env })

    // clone to target workspace and create divergent target-only commit
    await execGit(["clone", "-q", workSrc, workTgt], { cwd: tmpdir(), env })
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: workTgt,
      env,
    })
    await execGit(["config", "user.name", "Test"], { cwd: workTgt, env })
    writeFileSync(join(workTgt, "target.txt"), "target-only\n")
    await execGit(["add", "target.txt"], { cwd: workTgt, env })
    await execGit(["commit", "-q", "-m", "target-only"], { cwd: workTgt, env })
    const targetOnlySha = (
      await execGit(["rev-parse", "HEAD"], { cwd: workTgt, env })
    ).stdout.trim()
    await execGit(["push", targetBare, "HEAD:refs/heads/main"], {
      cwd: workTgt,
      env,
    })

    // create divergent source-only commit
    writeFileSync(join(workSrc, "source.txt"), "source-only\n")
    await execGit(["add", "source.txt"], { cwd: workSrc, env })
    await execGit(["commit", "-q", "-m", "source-only"], { cwd: workSrc, env })
    const sourceSha = (
      await execGit(["rev-parse", "HEAD"], { cwd: workSrc, env })
    ).stdout.trim()
    await execGit(["push", sourceBare, "HEAD:refs/heads/main"], {
      cwd: workSrc,
      env,
    })

    const res = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "main", sha: sourceSha, protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        { name: "main", sha: targetOnlySha, protected: false },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config: {
        enabled: true,
        protected: true,
        pattern: "*",
        historySync: {
          enabled: false,
          strategy: "skip-diverged",
          createMergeCommits: false,
          mergeMessage: "sync",
        },
      },
      cwd: syncWork,
      gitEnv: env,
    })
    expect(res.updated).toBe(0)
    expect(res.skipped).toBe(1)
    expect(res.errors).toEqual([])
    const preserved = (
      await execGit(["rev-parse", "refs/heads/main"], { cwd: targetBare, env })
    ).stdout.trim()
    expect(preserved).toBe(targetOnlySha)
  })

  it("records an error instead of treating merge-base exit code > 1 as divergence", async () => {
    const env = cleanGitEnv()
    const sourceBare = makeTempDir("rdnt-src-mb-")
    const targetBare = makeTempDir("rdnt-tgt-mb-")
    const workSrc = makeTempDir("rdnt-work-mb-")
    const syncWork = makeTempDir("rdnt-sync-mb-")
    const fakeBin = makeTempDir("rdnt-fake-git-")

    await execGit(["init", "--bare", "-q"], { cwd: sourceBare, env })
    await execGit(["init", "--bare", "-q"], { cwd: targetBare, env })
    await execGit(["init", "-q"], { cwd: syncWork, env })
    await execGit(["init", "-q", "-b", "main"], { cwd: workSrc, env })
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: workSrc,
      env,
    })
    await execGit(["config", "user.name", "Test"], { cwd: workSrc, env })
    writeFileSync(join(workSrc, "a.txt"), "a\n")
    await execGit(["add", "a.txt"], { cwd: workSrc, env })
    await execGit(["commit", "-q", "-m", "init"], { cwd: workSrc, env })
    const sha = (
      await execGit(["rev-parse", "HEAD"], { cwd: workSrc, env })
    ).stdout.trim()
    await execGit(["push", sourceBare, "HEAD:refs/heads/main"], {
      cwd: workSrc,
      env,
    })
    await execGit(["push", targetBare, "HEAD:refs/heads/main"], {
      cwd: workSrc,
      env,
    })

    const realGit = Bun.which("git")
    if (!realGit) throw new Error("git binary not found")
    const wrapper = join(fakeBin, "git")
    writeFileSync(
      wrapper,
      `#!/bin/sh\nif [ "$1" = "merge-base" ]; then\n  echo "fatal: simulated git error" >&2\n  exit 128\nfi\nexec "${realGit}" "$@"\n`,
      "utf8",
    )
    chmodSync(wrapper, 0o755)

    const res = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "main", sha, protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        {
          name: "main",
          sha: "0000000000000000000000000000000000000000",
          protected: false,
        },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config: {
        enabled: true,
        protected: true,
        pattern: "*",
        historySync: {
          enabled: true,
          strategy: "skip-diverged",
          createMergeCommits: false,
          mergeMessage: "sync",
        },
      },
      cwd: syncWork,
      gitEnv: { ...env, PATH: `${fakeBin}:${env.PATH ?? ""}` },
    })
    expect(res.skipped).toBe(0)
    expect(res.errors.length).toBe(1)
    expect(res.errors[0]).toContain("exit code 128")
  })

  it("skips pushing bot branches under delete-orphaned while updating protected main via fast-forward", async () => {
    const env = cleanGitEnv()
    const sourceBare = makeTempDir("rdnt-src-prot-")
    const targetBare = makeTempDir("rdnt-tgt-prot-")
    const work = makeTempDir("rdnt-work-prot-")
    const syncWork = makeTempDir("rdnt-sync-prot-")

    await execGit(["init", "--bare", "-q"], { cwd: sourceBare, env })
    await execGit(["init", "--bare", "-q"], { cwd: targetBare, env })
    await execGit(["init", "-q"], { cwd: syncWork, env })

    await execGit(["init", "-q", "-b", "main"], { cwd: work, env })
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: work,
      env,
    })
    await execGit(["config", "user.name", "Test"], { cwd: work, env })
    writeFileSync(join(work, "a.txt"), "v1\n")
    await execGit(["add", "a.txt"], { cwd: work, env })
    await execGit(["commit", "-q", "-m", "v1"], { cwd: work, env })
    const v1Sha = (
      await execGit(["rev-parse", "HEAD"], { cwd: work, env })
    ).stdout.trim()
    await execGit(["push", targetBare, "HEAD:refs/heads/main"], {
      cwd: work,
      env,
    })
    await execGit(["push", targetBare, "HEAD:refs/heads/renovate/old"], {
      cwd: work,
      env,
    })

    // advance main and create an open renovate/* branch on source
    writeFileSync(join(work, "a.txt"), "v2\n")
    await execGit(["commit", "-q", "-am", "v2"], { cwd: work, env })
    const v2Sha = (
      await execGit(["rev-parse", "HEAD"], { cwd: work, env })
    ).stdout.trim()
    await execGit(["push", sourceBare, "HEAD:refs/heads/main"], {
      cwd: work,
      env,
    })
    await execGit(["push", sourceBare, "HEAD:refs/heads/renovate/open"], {
      cwd: work,
      env,
    })

    const fakeBin = makeTempDir("rdnt-push-log-")
    const pushLog = join(fakeBin, "push.log")
    const realGit = Bun.which("git")
    if (!realGit) throw new Error("git binary not found")
    const wrapper = join(fakeBin, "git")
    writeFileSync(
      wrapper,
      `#!/bin/sh\nif [ "$1" = "push" ]; then\n  printf '%s\n' "$*" >> "${pushLog}"\nfi\nexec "${realGit}" "$@"\n`,
      "utf8",
    )
    chmodSync(wrapper, 0o755)

    const res = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "main", sha: v2Sha, protected: true },
        { name: "renovate/open", sha: v2Sha, protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        { name: "main", sha: v1Sha, protected: true },
        { name: "renovate/old", sha: v1Sha, protected: false },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config: {
        enabled: true,
        protected: true,
        pattern: "*",
        botBranches: {
          strategy: "delete-orphaned",
          patterns: ["renovate/*", "*"],
        },
      },
      cwd: syncWork,
      gitEnv: { ...env, PATH: `${fakeBin}:${env.PATH ?? ""}` },
    })

    const pushCalls = readFileSync(pushLog, "utf8").trim().split("\n")
    const mainPush = pushCalls.find((line) =>
      line.includes("refs/remotes/rdnt-source/main:refs/heads/main"),
    )
    const deletePush = pushCalls.find((line) =>
      line.includes(":refs/heads/renovate/old"),
    )
    expect(mainPush).toBeDefined()
    expect(mainPush).not.toContain("--force-with-lease")
    expect(mainPush).not.toContain("--force")
    expect(deletePush).toBeDefined()
    expect(deletePush).toContain("--force-with-lease=")

    expect(res.updated).toBe(1)
    expect(res.created).toBe(0)
    expect(res.skipped).toBe(1)
    expect(res.deleted).toBe(1)
    expect(res.errors).toEqual([])
    const targetMain = (
      await execGit(["rev-parse", "refs/heads/main"], { cwd: targetBare, env })
    ).stdout.trim()
    expect(targetMain).toBe(v2Sha)
    const targetRefs = (
      await execGit(["for-each-ref", "--format=%(refname:short)"], {
        cwd: targetBare,
        env,
      })
    ).stdout
      .trim()
      .split("\n")
    expect(targetRefs).toEqual(["main"])
  })

  it("skips protected target branch when config.protected is false", async () => {
    const env = cleanGitEnv()
    const sourceBare = makeTempDir("rdnt-src-prot-off-")
    const targetBare = makeTempDir("rdnt-tgt-prot-off-")
    const syncWork = makeTempDir("rdnt-sync-prot-off-")

    await execGit(["init", "--bare", "-q"], { cwd: sourceBare, env })
    await execGit(["init", "--bare", "-q"], { cwd: targetBare, env })
    await execGit(["init", "-q"], { cwd: syncWork, env })

    const res = await syncBranches({
      sourceClient: stubClient("github", [
        { name: "main", sha: "2222222", protected: false },
      ]),
      targetClient: stubClient("gitlab", [
        { name: "main", sha: "1111111", protected: true },
      ]),
      sourceRemoteUrl: sourceBare,
      targetRemoteUrl: targetBare,
      config: { enabled: true, protected: false, pattern: "*" },
      cwd: syncWork,
      gitEnv: env,
      dryRun: true,
    })

    expect(res.updated).toBe(0)
    expect(res.skipped).toBe(1)
    expect(res.errors).toEqual([])
  })
})
