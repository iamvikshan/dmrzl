import { describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import pkg from "../package.json"
import { runCli } from "./cli"

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

async function captureStdout(
  fn: () => Promise<number>,
): Promise<{ code: number; stdout: string }> {
  const lines: string[] = []
  const orig = console.log
  console.log = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "))
  }
  try {
    const code = await fn()
    return { code, stdout: lines.join("\n") }
  } finally {
    console.log = orig
  }
}

describe("rdnt CLI", () => {
  it("prints help with no args or --help, and --help wins over --version", async () => {
    const noArgs = await captureStdout(() => runCli([]))
    expect(noArgs.code).toBe(0)
    expect(noArgs.stdout).toContain("rdnt — cross-platform")

    const help = await captureStdout(() => runCli(["--help"]))
    expect(help.code).toBe(0)
    expect(help.stdout).toContain("USAGE")

    const both = await captureStdout(() => runCli(["--help", "--version"]))
    expect(both.code).toBe(0)
    expect(both.stdout).toContain("USAGE")
  })

  it("prints package version with --version and sync --version", async () => {
    const root = await captureStdout(() => runCli(["--version"]))
    expect(root.code).toBe(0)
    expect(root.stdout.trim()).toBe(pkg.version)

    const withCmd = await captureStdout(() => runCli(["sync", "--version"]))
    expect(withCmd.code).toBe(0)
    expect(withCmd.stdout.trim()).toBe(pkg.version)
  })

  it("rejects unknown commands and invalid directions", async () => {
    expect(await runCli(["nope"])).toBe(1)
    expect(await runCli(["sync", "--direction", "sideways"])).toBe(1)
    expect(await runCli(["sync", "--config"])).toBe(1)
  })

  it("rejects invalid SYNC_DIRECTION env when --direction is omitted", async () => {
    const dir = makeTempDir("rdnt-cli-dir-")
    const configPath = join(dir, "sync-config.yml")
    try {
      writeFileSync(
        configPath,
        "github:\n  enabled: true\n  owner: octo\n  repo: demo\ngitlab:\n  enabled: true\n  owner: octo\n  repo: demo\n",
        "utf8",
      )
      expect(
        await runCli(["sync", "--config", configPath, "--dry-run"], {
          GH_TOKEN: "ghp_test",
          GITLAB_TOKEN: "glpat_test",
          SYNC_DIRECTION: "sideways",
        }),
      ).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("init writes starter config, honors CONFIG_PATH, and refuses overwrite without --force", async () => {
    const dir = makeTempDir("rdnt-cli-init-")
    const configPath = join(dir, ".github", "sync-config.yml")
    const envConfigPath = join(dir, "custom", "sync-config.yml")
    try {
      expect(await runCli(["init", "--config", configPath])).toBe(0)
      expect(existsSync(configPath)).toBe(true)
      expect(readFileSync(configPath, "utf8")).toContain("github:")

      expect(await runCli(["init", "--config", configPath])).toBe(1)
      expect(await runCli(["init", "--config", configPath, "--force"])).toBe(0)

      expect(await runCli(["init"], { CONFIG_PATH: envConfigPath })).toBe(0)
      expect(existsSync(envConfigPath)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("check validates config with tokens, fails on missing tokens, and fails on missing explicit config", async () => {
    const dir = makeTempDir("rdnt-cli-check-")
    const configPath = join(dir, "sync-config.yml")
    const missingPath = join(dir, "does-not-exist.yml")
    try {
      writeFileSync(
        configPath,
        "github:\n  enabled: true\n  owner: octo\n  repo: demo\ngitlab:\n  enabled: true\n  owner: octo\n  repo: demo\n",
        "utf8",
      )

      expect(await runCli(["check", "--config", configPath], {})).toBe(1)
      expect(
        await runCli(["check", "--config", configPath], {
          GH_TOKEN: "ghp_test",
          GITLAB_TOKEN: "glpat_test",
        }),
      ).toBe(0)
      expect(
        await runCli(["check", "--config", missingPath], {
          GH_TOKEN: "ghp_test",
          GITLAB_TOKEN: "glpat_test",
        }),
      ).toBe(1)
      expect(
        await runCli(["check"], {
          CONFIG_PATH: missingPath,
          GH_TOKEN: "ghp_test",
          GITLAB_TOKEN: "glpat_test",
        }),
      ).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("falls back to loader defaults when CONFIG_PATH is empty and default file is absent", async () => {
    const dir = makeTempDir("rdnt-cli-empty-cfg-")
    const prevCwd = process.cwd()
    try {
      process.chdir(dir)
      expect(
        await runCli(["check"], {
          CONFIG_PATH: "",
          GH_TOKEN: "ghp_test",
          GITLAB_TOKEN: "glpat_test",
          GITHUB_REPOSITORY: "octo/demo",
        }),
      ).toBe(0)
    } finally {
      process.chdir(prevCwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
