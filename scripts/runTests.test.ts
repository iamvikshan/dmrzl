import { describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  classifyTestFiles,
  findTestFiles,
  getChangedFiles,
  parseRunArgs,
  resolveAffectedDomains,
  TEST_DOMAINS,
} from "./runTests.ts"

describe("runTests", () => {
  test("classifies domain test files with zero unmatched or overlaps", () => {
    const result = classifyTestFiles([
      "packages/core/src/config.test.ts",
      "packages/nkrn/src/cleanup.test.ts",
      "scripts/genTree.test.ts",
    ])
    expect(result.unmatched).toEqual([])
    expect(result.overlaps).toEqual([])
    expect(result.counts.core).toBe(1)
    expect(result.counts.nkrn).toBe(1)
    expect(result.counts.tooling).toBe(1)
  })

  test("resolves affected domains and fans out on shared changes including bun.lock", () => {
    const nkrnOnly = resolveAffectedDomains(["packages/nkrn/src/index.ts"])
    expect(nkrnOnly.map((d) => d.name)).toEqual(["nkrn", "cli"])

    const cliOnly = resolveAffectedDomains(["apps/cli/src/index.ts"])
    expect(cliOnly.map((d) => d.name)).toEqual(["cli"])

    const sharedTypes = resolveAffectedDomains(["types/core/index.ts"])
    expect(sharedTypes.length).toBe(TEST_DOMAINS.length)

    const lockfile = resolveAffectedDomains(["bun.lock"])
    expect(lockfile.length).toBe(TEST_DOMAINS.length)

    const docsOnly = resolveAffectedDomains(["README.md"])
    expect(docsOnly).toEqual([])

    const tmp = mkdtempSync(join(tmpdir(), "dmrzl-optdeps-"))
    try {
      mkdirSync(join(tmp, "packages", "a"), { recursive: true })
      mkdirSync(join(tmp, "packages", "b"), { recursive: true })
      mkdirSync(join(tmp, "packages", "c"), { recursive: true })
      writeFileSync(
        join(tmp, "packages", "a", "package.json"),
        JSON.stringify({ name: "@t/a" }),
      )
      writeFileSync(
        join(tmp, "packages", "b", "package.json"),
        JSON.stringify({
          name: "@t/b",
          optionalDependencies: { "@t/a": "workspace:*" },
        }),
      )
      writeFileSync(
        join(tmp, "packages", "c", "package.json"),
        JSON.stringify({
          name: "@t/c",
          dependencies: { "@t/b": "workspace:*" },
        }),
      )
      const customDomains = [
        { name: "a", paths: ["packages/a"] },
        { name: "b", paths: ["packages/b"] },
        { name: "c", paths: ["packages/c"] },
      ]
      const expanded = resolveAffectedDomains(
        ["packages/a/index.ts"],
        customDomains,
        tmp,
      )
      expect(expanded.map((d) => d.name)).toEqual(["a", "b", "c"])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("parses domain names, deduplicates repeats, handles --bail and --affected", () => {
    const bareBail = parseRunArgs(["--bail", "nkrn", "--verbose"])
    expect(bareBail.selected.map((d) => d.name)).toEqual(["nkrn"])
    expect(bareBail.verbose).toBe(true)
    expect(bareBail.passthrough).toEqual(["--bail"])

    const numericBail = parseRunArgs(["--bail", "2", "nkrn"])
    expect(numericBail.selected.map((d) => d.name)).toEqual(["nkrn"])
    expect(numericBail.passthrough).toEqual(["--bail=2"])

    const deduped = parseRunArgs(["nkrn", "nkrn", "core"])
    expect(deduped.selected.map((d) => d.name)).toEqual(["nkrn", "core"])

    const affectedDomainNamedRef = parseRunArgs(["--affected", "core"])
    expect(affectedDomainNamedRef.affected).toBe(true)
    expect(affectedDomainNamedRef.affectedBase).toBe("core")
  })

  test("findTestFiles skips ENOENT roots and propagates permission errors", () => {
    const tmp = mkdtempSync(join(tmpdir(), "dmrzl-runtests-"))
    try {
      mkdirSync(join(tmp, "scripts"))
      writeFileSync(join(tmp, "scripts", "a.test.ts"), "")
      expect(findTestFiles(tmp)).toEqual(["scripts/a.test.ts"])

      if (process.platform !== "win32" && process.getuid?.() !== 0) {
        const restricted = join(tmp, "restricted")
        mkdirSync(restricted)
        chmodSync(restricted, 0o000)
        try {
          expect(() => findTestFiles(restricted)).toThrow()
        } finally {
          chmodSync(restricted, 0o755)
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  test("getChangedFiles preserves non-ASCII/whitespace paths and returns null on missing base", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "dmrzl-gitdiff-"))
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
    )
    const git = (args: string[]) => {
      const p = Bun.spawnSync(["git", ...args], { cwd: tmp, env })
      if (!p.success) throw new Error(p.stderr.toString())
      return p.stdout.toString().trim()
    }
    try {
      git(["init"])
      git(["config", "user.name", "test"])
      git(["config", "user.email", "test@example.com"])
      writeFileSync(join(tmp, "README.md"), "init\n")
      git(["add", "README.md"])
      git(["commit", "-m", "init"])
      const baseSha = git(["rev-parse", "HEAD"])

      expect(await getChangedFiles(baseSha, tmp, env)).toEqual([])
      expect(await getChangedFiles("nonexistent-ref", tmp, env)).toBeNull()

      mkdirSync(join(tmp, "packages", "nkrn"), { recursive: true })
      const specialPath = "packages/nkrn/ café .ts"
      writeFileSync(join(tmp, specialPath), "export const x = 1\n")
      git(["add", specialPath])
      git(["commit", "-m", "add special file"])

      const changed = await getChangedFiles(baseSha, tmp, env)
      expect(changed).toEqual([specialPath])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
