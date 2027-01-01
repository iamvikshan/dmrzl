import { describe, expect, it } from "bun:test"

import { formatSyncedComment } from "./comments"
import { mapWithConcurrency } from "./concurrency"
import { areLabelsEqual, combineLabels } from "./labels"
import {
  closeUnclosedCodeFence,
  neutralizeGitLabQuickActions,
} from "./markdown"
import {
  appendSyncMeta,
  formatSyncMeta,
  parseSyncMeta,
  stripSyncMetaLines,
} from "./syncMetadata"

describe("markdown helpers", () => {
  it("neutralizes GitLab quick actions in prose while leaving code blocks and paths untouched", () => {
    const input = [
      "/close",
      "  /label ~bug",
      "/api/v1/items",
      "```sh",
      "/close",
      "```",
      "",
      "    /assign @root",
    ].join("\n")

    const output = neutralizeGitLabQuickActions(input)
    expect(output).toBe(
      [
        "\\/close",
        "  \\/label ~bug",
        "/api/v1/items",
        "```sh",
        "/close",
        "```",
        "",
        "    /assign @root",
      ].join("\n"),
    )
  })

  it("closes trailing unclosed fences before appending metadata", () => {
    const unclosed = "```ts\nconst x = 1"
    expect(closeUnclosedCodeFence(unclosed)).toBe("```ts\nconst x = 1\n```")

    const closed = "```ts\nconst x = 1\n```"
    expect(closeUnclosedCodeFence(closed)).toBe(closed)
  })
})

describe("syncMetadata", () => {
  it("formats, parses outside code blocks, strips, and appends markers idempotently", () => {
    const meta = { platform: "github" as const, type: "issue" as const, id: 42 }
    const marker = formatSyncMeta(meta)
    expect(marker).toBe(
      "<!-- gitsync:meta platform=github type=issue id=42 -->",
    )

    const insideCode = `\`\`\`md\n${marker}\n\`\`\``
    expect(parseSyncMeta(insideCode)).toBeNull()

    const appended = appendSyncMeta("```ts\nconst a = 1", meta)
    expect(appended).toBe(`\`\`\`ts\nconst a = 1\n\`\`\`\n${marker}`)
    expect(
      parseSyncMeta(appended, { platform: "github", type: "issue" }),
    ).toEqual(meta)
    expect(parseSyncMeta(appended, { platform: "gitlab" })).toBeNull()
    expect(stripSyncMetaLines(appended)).toBe("```ts\nconst a = 1\n```")
    expect(appendSyncMeta(appended, meta)).toBe(appended)
  })
})

describe("labels", () => {
  it("deduplicates, trims, always includes synced, and compares order-independently", () => {
    expect(combineLabels([" bug ", "bug", "", "enhancement"])).toEqual([
      "bug",
      "enhancement",
      "synced",
    ])
    expect(areLabelsEqual(["synced", "bug"], [" bug", "synced", "bug"])).toBe(
      true,
    )
    expect(areLabelsEqual(["bug"], ["feature"])).toBe(false)
  })
})

describe("comments", () => {
  const baseConfig = {
    enabled: true,
    attribution: {
      includeAuthor: true,
      includeTimestamp: true,
      includeSourceLink: true,
      format: "quoted" as const,
    },
    handleUpdates: true,
    preserveFormatting: true,
    syncReplies: true,
  }

  it("formats quoted comments with attribution, escaped mentions/refs, quick-action guard, and marker", () => {
    const formatted = formatSyncedComment(
      {
        id: 99,
        author: "vik",
        body: "/close\ncc @alice #12",
        createdAt: "2026-05-01T10:00:00Z",
        sourceUrl: "https://github.com/org/repo/issues/1#issuecomment-99",
      },
      "github",
      baseConfig,
      true,
    )
    expect(formatted).toContain("**Comment by @vik on GitHub**")
    expect(formatted).toContain("> \\/close")
    expect(formatted).toContain("\\@alice \\#12")
    expect(formatted).toContain("*Synced from GitHub on 2026-05-01*")
    expect(formatted).toContain(
      "<!-- gitsync:meta platform=github type=comment id=99 -->",
    )
  })

  it("supports inline and minimal formats", () => {
    const inline = formatSyncedComment(
      { body: "hello" },
      "gitlab",
      {
        ...baseConfig,
        attribution: { ...baseConfig.attribution, format: "inline" },
      },
      false,
    )
    expect(inline).toBe("**@unknown** (GitLab): hello")

    const minimal = formatSyncedComment(
      { author: "vik", body: "done" },
      "github",
      {
        ...baseConfig,
        attribution: { ...baseConfig.attribution, format: "minimal" },
      },
      false,
    )
    expect(minimal).toBe("done\n\n— @vik")
  })
})

describe("mapWithConcurrency", () => {
  it("preserves result order and respects max concurrency", async () => {
    let active = 0
    let maxActive = 0
    const out = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return n * 10
    })

    expect(out).toEqual([10, 20, 30, 40, 50])
    expect(maxActive).toBeLessThanOrEqual(2)

    const err = await mapWithConcurrency([1], 0, async (n) => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      return n
    }).catch((error: unknown) => error)
    expect(err).toBeInstanceOf(RangeError)
  })
})
