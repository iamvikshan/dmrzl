/** CommonMark-aware markdown helpers powered by markdown-it. */

import MarkdownIt from "markdown-it"

const parser = new MarkdownIt("commonmark")

/**
 * Returns 0-based line indices inside CommonMark fenced or indented code
 * blocks.
 */
export function getCodeLines(normalized: string): Set<number> {
  const codeLines = new Set<number>()
  for (const token of parser.parse(normalized, {})) {
    if ((token.type === "fence" || token.type === "code_block") && token.map) {
      for (let lineIdx = token.map[0]; lineIdx < token.map[1]; lineIdx++) {
        codeLines.add(lineIdx)
      }
    }
  }
  return codeLines
}

/**
 * Escapes prose lines that could execute as GitLab quick actions (e.g. /close,
 * /label) while leaving multi-segment paths (/api/v1) and fenced/indented code
 * blocks untouched.
 */
export function neutralizeGitLabQuickActions(body: string): string {
  if (!body) return body
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const codeLines = getCodeLines(normalized)
  return normalized
    .split("\n")
    .map((line, idx) =>
      codeLines.has(idx)
        ? line
        : line.replace(/^([ \t]*)\/(?=[^\s/]+(?:[ \t]|$))/, "$1\\/"),
    )
    .join("\n")
}

/**
 * Closes any trailing unclosed CommonMark fence so appended metadata stays
 * visible outside code.
 */
export function closeUnclosedCodeFence(body: string): string {
  if (!body) return body
  const normalized = body.replaceAll(/\r\n?/g, "\n")
  const lines = normalized.split("\n")
  const tokens = parser.parse(normalized, {})
  const last = tokens.at(-1)
  if (last?.type !== "fence" || !last.map) {
    return normalized
  }

  const openingLine = lines[last.map[0]] ?? ""
  const openMatch = /^[ \t]*(?:>[ \t]?)*[ \t]*(`{3,}|~{3,})/.exec(openingLine)
  if (!openMatch?.[1]) return normalized

  const fenceChar = openMatch[1][0] ?? "`"
  const fenceLen = openMatch[1].length
  const closingLine = lines[last.map[1] - 1] ?? ""
  const closeRegex = new RegExp(
    `^[ \\t]*(?:>[ \\t]?)*[ \\t]*\\${fenceChar}{${fenceLen},}[ \\t]*$`,
  )
  if (last.map[1] > last.map[0] + 1 && closeRegex.test(closingLine)) {
    return normalized
  }

  return `${normalized}\n${fenceChar.repeat(fenceLen)}`
}
