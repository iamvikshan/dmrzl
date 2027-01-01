import { describe, expect, test } from "bun:test"

import { buildTreeMarkdown, filterTrackedPaths, renderTree } from "./genTree.ts"

describe("genTree", () => {
  test("filters ignored paths and sorts deterministically by code point", () => {
    const filtered = filterTrackedPaths([
      "packages/nkrn/src/index.ts",
      ".github/workflows/ci.yml",
      "openwiki/tree.md",
      "README.md",
      "packages/nkrn/README.md",
      "AGENTS.md",
      "LICENSE",
      "apps/cli/src/index.ts",
      "Z.ts",
      "a.ts",
    ])
    expect(filtered).toEqual([
      "Z.ts",
      "a.ts",
      "apps/cli/src/index.ts",
      "packages/nkrn/src/index.ts",
    ])
  })

  test("preserves whitespace filenames, skips empty records, and escapes control characters", () => {
    const filtered = filterTrackedPaths([
      "",
      "   ",
      " leading.ts",
      "trailing.ts ",
      "line\nbreak.ts",
    ])
    expect(filtered).toEqual([
      "   ",
      " leading.ts",
      "line\nbreak.ts",
      "trailing.ts ",
    ])

    const tree = renderTree(filtered)
    expect(tree).toContain("line\\nbreak.ts")
    expect(tree).toContain(" leading.ts")
    expect(tree).toContain("trailing.ts ")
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
    expect(md).toContain("filtered source-file tree")
    expect(md).toContain("`-- package.json")
  })
})
