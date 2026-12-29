import { describe, expect, test } from "bun:test"

import { buildTreeMarkdown, filterTrackedPaths, renderTree } from "./genTree.ts"

describe("genTree", () => {
  test("filters ignored paths and sorts deterministically", () => {
    const filtered = filterTrackedPaths([
      "packages/nkrn/src/index.ts",
      ".github/workflows/ci.yml",
      "openwiki/tree.md",
      "README.md",
      "packages/nkrn/README.md",
      "AGENTS.md",
      "LICENSE",
      "apps/cli/src/index.ts",
    ])
    expect(filtered).toEqual([
      "apps/cli/src/index.ts",
      "packages/nkrn/src/index.ts",
    ])
  })

  test("renders directories before files with deterministic connectors", () => {
    const tree = renderTree([
      "package.json",
      "packages/core/src/index.ts",
      "packages/nkrn/src/index.ts",
      "types/core/index.ts",
    ])
    expect(tree).toBe(
      [
        ".",
        "|-- packages/",
        "|   |-- core/",
        "|   |   `-- src/",
        "|   |       `-- index.ts",
        "|   `-- nkrn/",
        "|       `-- src/",
        "|           `-- index.ts",
        "|-- types/",
        "|   `-- core/",
        "|       `-- index.ts",
        "`-- package.json",
      ].join("\n"),
    )
  })

  test("wraps output with openwiki YAML frontmatter", () => {
    const md = buildTreeMarkdown(["package.json"])
    expect(md).toContain("type: Reference")
    expect(md).toContain("`-- package.json")
  })
})
