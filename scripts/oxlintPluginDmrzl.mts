/**
 * Dmrzl's local oxlint rules — AST-shaped AGENTS.md laws that built-in oxlint
 * rules do not express. Ported from pedie's non-UI rule set.
 */

type Node = { type: string }

type LiteralNode = Node & { value?: unknown }

type TsAsExpressionNode = Node & {
  expression?: TsAsExpressionNode
  typeAnnotation?: { type?: string }
  loc?: { start?: { line?: number } }
}

type Comment = {
  value: string
  loc?: { start?: { line?: number }; end?: { line?: number } }
}

type Context = {
  report: (descriptor: { message: string; node: unknown }) => void
  sourceCode?: {
    text?: string
    getAllComments?: () => Comment[]
    getText?: (node?: unknown) => string
  }
}

const EMOJI =
  /(?![\u{2190}-\u{21FF}\u{2200}-\u{22FF}])[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u

const LOG_CALLS = /\b(?:console\.(?:error|warn|info)|logError)\b/

const SUPPRESSION =
  /^(?:@ts-(?:expect-error|ignore|nocheck)|(?:es|ox)lint-disable)/

const INTENTIONAL = /INTENTIONAL:\s*\S.{9,}/s
const INTENTIONAL_LINE = /^INTENTIONAL:\s*\S.{9,}/s
const TS_CODE = /\bTS\d{4,5}\b/
const BLANKET_DISABLE = /^(?:es|ox)lint-disable(?!-(?:next-)?line)\b/
const SCOPED_DISABLE = /^(?:es|ox)lint-disable-(?:next-)?line\b/

const ARCHAEOLOGY = [
  /(?<=[\w`'"]\s)(?<!\b(?:is|are|was|were|be|been|being)\s)used to\b/i,
  /\bno longer\b/i,
  /\bthe (?:old|former)\b/i,
  /\bthe (?:previous|original) [`'"A-Z]/,
  /\boriginally\b/i,
  /\bfirst draft\b/i,
  /\bpre-(?:rebrand|migration)\b/i,
  /\bbefore the (?:migration|rewrite|move|rename)\b/i,
  /\bwas (?:replaced|renamed|removed|dropped|deleted)\b/i,
  /\bwe (?:dropped|removed|deleted|renamed) (?:it|the|that|this)\b/i,
  /\bit was (?:added|introduced|written|a|an|the)\b/i,
]

function indexCommentLines(comments: Comment[]): Map<number, string> {
  const byLine = new Map<number, string>()
  for (const c of comments) {
    const from = c.loc?.start?.line ?? -1
    const to = c.loc?.end?.line ?? from
    for (let l = from; l <= to; l++) byLine.set(l, c.value)
  }
  return byLine
}

function blockHasExplainer(byLine: Map<number, string>, line: number): boolean {
  for (const step of [-1, 1]) {
    for (let l = line + step; byLine.has(l); l += step) {
      if (INTENTIONAL_LINE.test((byLine.get(l) ?? "").trim())) return true
    }
  }
  return false
}

function namesARule(text: string): boolean {
  const rest = text.replace(SCOPED_DISABLE, "").split("--")[0]?.trim()
  return Boolean(rest && /[a-z0-9/_-]+/i.test(rest))
}

function suppressionFaults(text: string, explained: boolean): string[] {
  const faults: string[] = []

  if (text.startsWith("@ts-expect-error") && !TS_CODE.test(text)) {
    faults.push(
      "Name the error you are suppressing: `@ts-expect-error TS1234 <reason>`. See AGENTS.md.",
    )
  }

  if (BLANKET_DISABLE.test(text)) {
    faults.push(
      "File-wide disables are banned: use `oxlint-disable-next-line <rule>` on the exact line. See AGENTS.md.",
    )
  }

  if (SCOPED_DISABLE.test(text) && !namesARule(text)) {
    faults.push(
      "Name the rule you are disabling, not just the line. See AGENTS.md.",
    )
  }

  if (!explained) {
    faults.push(
      "Every suppression requires `INTENTIONAL: <reason>` on the same or adjacent line. See AGENTS.md.",
    )
  }

  return faults
}

function hasDoubleAssertionExplainer(context: Context, line: number): boolean {
  const comments = context.sourceCode?.getAllComments?.() ?? []
  const byLine = indexCommentLines(comments)
  const sameLine = (byLine.get(line) ?? "").trim()
  const prevLine = (byLine.get(line - 1) ?? "").trim()
  return INTENTIONAL.test(sameLine) || INTENTIONAL_LINE.test(prevLine)
}

const noEmoji = {
  meta: {
    docs: { description: "Emoji are forbidden in code, comments, and copy." },
  },
  create(context: Context) {
    let reportedComments = false
    return {
      Literal(node: LiteralNode) {
        if (typeof node.value === "string" && EMOJI.test(node.value)) {
          context.report({
            message:
              "Emoji pollution: emoji are forbidden in code, comments, logs, and docs. See AGENTS.md.",
            node,
          })
        }
      },
      Program() {
        if (reportedComments) return
        reportedComments = true
        const comments = context.sourceCode?.getAllComments?.() ?? []
        for (const comment of comments) {
          if (EMOJI.test(comment.value)) {
            context.report({
              message:
                "Emoji pollution: emoji are forbidden in comments. See AGENTS.md.",
              node: comment,
            })
          }
        }
      },
    }
  },
}

const noSilentCatch = {
  meta: {
    docs: {
      description:
        "Catch blocks must log, rethrow, or document an INTENTIONAL swallow.",
    },
  },
  create(context: Context) {
    return {
      CatchClause(node: Node & { body?: Node }) {
        const source = context.sourceCode?.getText?.(node) ?? ""
        if (source === "") return
        if (LOG_CALLS.test(source)) return
        if (/INTENTIONAL:/.test(source)) return
        if (/\bthrow\b/.test(source)) return
        context.report({
          message:
            "Silent error swallowing: log with console.error/warn, rethrow, or annotate with `// INTENTIONAL: <reason>`. See AGENTS.md.",
          node,
        })
      },
    }
  },
}

const requireScopedSuppression = {
  meta: {
    docs: {
      description:
        "Suppressions must name the exact error/rule and carry an INTENTIONAL explainer.",
    },
  },
  create(context: Context) {
    let swept = false
    return {
      Program() {
        if (swept) return
        swept = true
        const comments = context.sourceCode?.getAllComments?.() ?? []
        const byLine = indexCommentLines(comments)

        for (const comment of comments) {
          const text = comment.value.trim()
          if (!SUPPRESSION.test(text)) continue

          const line = comment.loc?.start?.line ?? -1
          const explained =
            INTENTIONAL.test(text) || blockHasExplainer(byLine, line)

          for (const message of suppressionFaults(text, explained)) {
            context.report({ message, node: comment })
          }
        }
      },
    }
  },
}

const noArchaeology = {
  meta: {
    docs: {
      description:
        "Comments state what the code does today, not what it replaced.",
    },
  },
  create(context: Context) {
    let swept = false
    return {
      Program() {
        if (swept) return
        swept = true
        for (const comment of context.sourceCode?.getAllComments?.() ?? []) {
          const text = comment.value
          if (SUPPRESSION.test(text.trim())) continue
          const hit = ARCHAEOLOGY.find((p) => p.test(text))
          if (!hit) continue
          context.report({
            message: `Historical annotation: comment describes code that is not here (matched \`${hit.source}\`). Record history in openwiki/log.md instead.`,
            node: comment,
          })
        }
      },
    }
  },
}

const noDoubleAssertion = {
  meta: {
    docs: {
      description:
        "Double assertions (`as unknown as`) require an `INTENTIONAL: <reason>` comment.",
    },
  },
  create(context: Context) {
    return {
      TSAsExpression(node: TsAsExpressionNode) {
        const inner = node.expression
        if (
          inner?.type !== "TSAsExpression" ||
          inner.typeAnnotation?.type !== "TSUnknownKeyword"
        ) {
          return
        }
        if (hasDoubleAssertionExplainer(context, node.loc?.start?.line ?? 0)) {
          return
        }
        context.report({
          message:
            "Double assertion (`as unknown as`) bypasses TypeScript's structural check. Fix the type or document with `// INTENTIONAL: <reason>`.",
          node,
        })
      },
    }
  },
}

export default {
  meta: { name: "dmrzl" },
  rules: {
    "no-emoji": noEmoji,
    "no-silent-catch": noSilentCatch,
    "require-scoped-suppression": requireScopedSuppression,
    "no-archaeology": noArchaeology,
    "no-double-assertion": noDoubleAssertion,
  },
}
