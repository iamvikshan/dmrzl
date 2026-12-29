/**
 * Custom tracked-file tree generator for `openwiki/tree.md`. Zero external
 * binary dependencies — reads `git ls-files` and renders a deterministic ASCII
 * directory tree with YAML frontmatter.
 */

import { mkdirSync } from "node:fs"

const IGNORED_PATH =
  /^(?:\.github\/|\.devcontainer\/|\.agents\/|\.githooks\/|\.husky\/|\.vscode\/|\.qodo\/|openwiki\/|\.ox|\.lint|\.git)|(?:^|\/)(?:README|CHANGELOG|AGENTS)\.md$|(?:^|\/)LICENSE$/

type TreeNode = { children: Map<string, TreeNode> }

export function filterTrackedPaths(paths: readonly string[]): string[] {
  return paths
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !IGNORED_PATH.test(p))
    .sort((a, b) => a.localeCompare(b))
}

export function renderTree(paths: readonly string[]): string {
  const root: TreeNode = { children: new Map() }

  for (const rawPath of paths) {
    const parts = rawPath.split("/").filter(Boolean)
    let cursor = root
    for (const part of parts) {
      let next = cursor.children.get(part)
      if (!next) {
        next = { children: new Map() }
        cursor.children.set(part, next)
      }
      cursor = next
    }
  }

  const lines: string[] = ["."]
  const walk = (node: TreeNode, prefix: string): void => {
    const entries = [...node.children.entries()].sort(
      ([a, nodeA], [b, nodeB]) => {
        const aIsDir = nodeA.children.size > 0
        const bIsDir = nodeB.children.size > 0
        if (aIsDir !== bIsDir) return aIsDir ? -1 : 1
        return a.localeCompare(b)
      },
    )

    for (const [idx, entry] of entries.entries()) {
      const [name, child] = entry
      const isLast = idx === entries.length - 1
      const connector = isLast ? "`-- " : "|-- "
      const suffix = child.children.size > 0 ? "/" : ""
      lines.push(`${prefix}${connector}${name}${suffix}`)
      if (child.children.size > 0) {
        walk(child, `${prefix}${isLast ? "    " : "|   "}`)
      }
    }
  }

  walk(root, "")
  return lines.join("\n")
}

export function buildTreeMarkdown(paths: readonly string[]): string {
  const tree = renderTree(filterTrackedPaths(paths))
  return [
    "---",
    "type: Reference",
    "title: Project Directory Tree",
    "description: Directory tree of tracked files in this repository.",
    "tags: [directory-tree, repository-structure]",
    "---",
    "",
    "# project directory tree",
    "",
    "below is the directory tree of tracked files in this repository.",
    "",
    "```",
    tree,
    "```",
    "",
  ].join("\n")
}

async function main(): Promise<void> {
  const proc = Bun.spawn(["git", "ls-files"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  if (exitCode !== 0) {
    console.error(`git ls-files failed: ${stderr.trim()}`)
    process.exit(exitCode)
  }

  const paths = stdout.split(/\r?\n/)
  const markdown = buildTreeMarkdown(paths)
  mkdirSync("openwiki", { recursive: true })
  await Bun.write("openwiki/tree.md", markdown)
}

if (import.meta.main) {
  await main()
}
