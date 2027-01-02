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
 * Extracts the CommonMark container prefix before a fence opener and turns list
 * markers into equal-width spaces so the generated closer stays inside the same
 * blockquote/list item.
 */
function buildClosingPrefix(container: string): string {
  return container.replace(/[^>]/g, " ")
}

function parseOpeningFence(
  openingLine: string,
): {
  containerPrefix: string
  fenceChar: string
  fenceLen: number
  quoteDepth: number
} | null {
  // Matches optional blockquote prefixes and optional list marker (W + N spaces) before ``` or ~~~
  const openMatch =
    /^((?:[ ]{0,3}>[ \t]?)*(?:(?:[-+*]|\d{1,9}[.)])[ ]{1,4})?)[ ]{0,3}(`{3,}|~{3,})/.exec(
      openingLine,
    )
  const fence = openMatch?.[2]
  if (!fence) return null
  const rawContainer = openMatch[1] ?? ""
  const quoteDepth = (rawContainer.match(/>/g) ?? []).length
  return {
    containerPrefix: buildClosingPrefix(rawContainer),
    fenceChar: fence[0] ?? "`",
    fenceLen: fence.length,
    quoteDepth,
  }
}

const CONTAINER_CLOSE_TYPES = new Set([
  "blockquote_close",
  "list_item_close",
  "bullet_list_close",
  "ordered_list_close",
])

function findTrailingToken(
  tokens: ReturnType<typeof parser.parse>,
): ReturnType<typeof parser.parse>[number] | undefined {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i]
    if (token && !CONTAINER_CLOSE_TYPES.has(token.type)) return token
  }
  return undefined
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
  const last = findTrailingToken(tokens)
  if (last?.type !== "fence" || !last.map) {
    return normalized
  }

  const openingLine = lines[last.map[0]] ?? ""
  const opener = parseOpeningFence(openingLine)
  if (!opener) return normalized

  const closingLine = lines[last.map[1] - 1] ?? ""
  // CommonMark allows at most 3 leading spaces inside the opener's container; tabs expand to 4 columns
  const listIndentWidth = opener.containerPrefix.replaceAll(">", "").length
  const listIndent =
    opener.quoteDepth === 0 && listIndentWidth > 0
      ? `[ ]{0,${listIndentWidth}}`
      : ""
  const quotePrefix =
    opener.quoteDepth > 0 ? `(?:[ ]{0,3}>[ \\t]?){${opener.quoteDepth}}` : ""
  const closeRegex = new RegExp(
    `^${quotePrefix}${listIndent}[ ]{0,3}\\${opener.fenceChar}{${opener.fenceLen},}[ \\t]*$`,
  )
  if (last.map[1] > last.map[0] + 1 && closeRegex.test(closingLine)) {
    return normalized
  }

  return `${normalized}\n${opener.containerPrefix}${opener.fenceChar.repeat(opener.fenceLen)}`
}
