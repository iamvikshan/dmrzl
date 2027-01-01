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

import { runCli } from "./cli"

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

describe("rdnt CLI", () => {
  it("prints help with no args or --help", async () => {
    expect(await runCli([])).toBe(0)
    expect(await runCli(["--help"])).toBe(0)
  })

  it("prints version with --version", async () => {
    expect(await runCli(["--version"])).toBe(0)
  })

  it("rejects unknown commands and invalid directions", async () => {
    expect(await runCli(["nope"])).toBe(1)
    expect(await runCli(["sync", "--direction", "sideways"])).toBe(1)
    expect(await runCli(["sync", "--config"])).toBe(1)
  })

  it("init writes starter config and refuses overwrite without --force", async () => {
    const dir = makeTempDir("rdnt-cli-init-")
    const configPath = join(dir, ".github", "sync-config.yml")
    try {
      expect(await runCli(["init", "--config", configPath])).toBe(0)
      expect(existsSync(configPath)).toBe(true)
      expect(readFileSync(configPath, "utf8")).toContain("github:")

      expect(await runCli(["init", "--config", configPath])).toBe(1)
      expect(await runCli(["init", "--config", configPath, "--force"])).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("check validates config with tokens and fails when tokens are missing", async () => {
    const dir = makeTempDir("rdnt-cli-check-")
    const configPath = join(dir, "sync-config.yml")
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
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
