import { describe, expect, test } from "bun:test"

import {
  classifyTestFiles,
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

  test("resolves affected domains and fans out on shared changes", () => {
    const nkrnOnly = resolveAffectedDomains(["packages/nkrn/src/index.ts"])
    expect(nkrnOnly.map((d) => d.name)).toEqual(["nkrn"])

    const sharedTypes = resolveAffectedDomains(["types/core/index.ts"])
    expect(sharedTypes.length).toBe(TEST_DOMAINS.length)

    const docsOnly = resolveAffectedDomains(["README.md"])
    expect(docsOnly).toEqual([])
  })

  test("parses domain names, --affected, and passthrough flags", () => {
    const parsed = parseRunArgs(["nkrn", "--verbose", "--bail"])
    expect(parsed.selected.map((d) => d.name)).toEqual(["nkrn"])
    expect(parsed.verbose).toBe(true)
    expect(parsed.passthrough).toEqual(["--bail"])

    const affected = parseRunArgs(["--affected", "origin/main"])
    expect(affected.affected).toBe(true)
    expect(affected.affectedBase).toBe("origin/main")
  })
})
