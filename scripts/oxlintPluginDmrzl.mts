/**
 * Dmrzl local oxlint rules — AST-shaped AGENTS.md laws that built-in oxlint
 * rules do not express. Ported from pedie's non-UI rule set.
 */

type Loc = { start?: { line?: number }; end?: { line?: number } }

type Node = { type: string; loc?: Loc; range?: [number, number] }

type LiteralNode = Node & { value?: unknown }

type TemplateElementNode = Node & {
  value?: { raw?: string; cooked?: string | null }
}

type TsAsExpressionNode = Node & {
  expression?: TsAsExpressionNode
  typeAnnotation?: { type?: string }
}

type AstNode = Node & {
  body?: AstNode | AstNode[]
  consequent?: AstNode | AstNode[]
  alternate?: AstNode | null
  cases?: AstNode[]
  block?: AstNode
  handler?: AstNode | null
  finalizer?: AstNode | null
  expression?: AstNode
  argument?: AstNode | null
  left?: AstNode | null
  right?: AstNode | null
  test?: AstNode | null
  expressions?: AstNode[]
  callee?: AstNode
  object?: AstNode
  property?: AstNode
  name?: string
  computed?: boolean
}

type Comment = { value: string; loc?: Loc; range?: [number, number] }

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

const SUPPRESSION =
  /^(?:@ts-(?:expect-error|ignore|nocheck)|(?:es|ox)lint-disable)/

const INTENTIONAL = /INTENTIONAL:\s*\S.{9,}/s
const INTENTIONAL_LINE = /^INTENTIONAL:\s*\S.{9,}/s
const TS_CODE = /^@ts-expect-error\s+TS\d{4,5}(?:[:\s]|$)/
const BLANKET_DISABLE = /^(?:es|ox)lint-disable(?!-(?:next-)?line)\b/
const SCOPED_DISABLE = /^(?:es|ox)lint-disable-(?:next-)?line\b/
const RULE_TOKEN = /^(?:[a-z0-9_-]+\/)?[a-z0-9_-]+$/i

const ARCHAEOLOGY = [
  /(?<!\b(?:is|are|was|were)(?:n't)?\s+)\b(?:this|it|we|they|that)\s+used to\b/i,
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
  const withoutPrefix = text.replace(SCOPED_DISABLE, "")
  const beforeReason = withoutPrefix.split(/--|\bINTENTIONAL:/)[0]?.trim() ?? ""
  if (!beforeReason) return false
  const tokens = beforeReason.split(/[\s,]+/).filter(Boolean)
  return tokens.length > 0 && tokens.every((tok) => RULE_TOKEN.test(tok))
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

function isLogCall(node: AstNode): boolean {
  if (node.type !== "CallExpression" || !node.callee) return false
  const callee = node.callee
  if (callee.type === "Identifier" && callee.name === "logError") return true
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object?.type === "Identifier" &&
    callee.object.name === "console" &&
    callee.property?.type === "Identifier" &&
    (callee.property.name === "error" ||
      callee.property.name === "warn" ||
      callee.property.name === "info")
  ) {
    return true
  }
  return false
}

const SCOPE_BOUNDARIES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassDeclaration",
  "ClassExpression",
])

const BODY_CONTAINERS = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "LabeledStatement",
  "WithStatement",
  "CatchClause",
])

const EXPRESSION_WRAPPERS = new Set([
  "ExpressionStatement",
  "ChainExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
])

const ARGUMENT_WRAPPERS = new Set([
  "AwaitExpression",
  "ReturnStatement",
  "UnaryExpression",
])

function childExpressionNodes(
  node: AstNode,
): Array<AstNode | null | undefined> {
  if (EXPRESSION_WRAPPERS.has(node.type)) return [node.expression]
  if (ARGUMENT_WRAPPERS.has(node.type)) return [node.argument]
  if (node.type === "LogicalExpression") return [node.left, node.right]
  if (node.type === "ConditionalExpression") {
    return [
      node.test,
      Array.isArray(node.consequent) ? undefined : node.consequent,
      node.alternate,
    ]
  }
  if (node.type === "SequenceExpression") {
    return Array.isArray(node.expressions) ? node.expressions : []
  }
  return []
}

function childControlFlowNodes(
  node: AstNode,
): Array<AstNode | null | undefined> {
  const exprChildren = childExpressionNodes(node)
  if (exprChildren.length > 0) return exprChildren
  if (node.type === "BlockStatement")
    return Array.isArray(node.body) ? node.body : []
  if (node.type === "IfStatement") {
    return [
      Array.isArray(node.consequent) ? undefined : node.consequent,
      node.alternate,
    ]
  }
  if (node.type === "SwitchStatement")
    return Array.isArray(node.cases) ? node.cases : []
  if (node.type === "SwitchCase")
    return Array.isArray(node.consequent) ? node.consequent : []
  if (node.type === "TryStatement") {
    // Throws inside a nested try block are caught by its own handler; only
    // inspect the nested handler and finalizer for outer-catch handling.
    return [node.handler, node.finalizer]
  }
  if (BODY_CONTAINERS.has(node.type)) {
    return [Array.isArray(node.body) ? undefined : node.body]
  }
  return []
}

function handlesErrorInAst(node: AstNode | null | undefined): boolean {
  if (!node || SCOPE_BOUNDARIES.has(node.type)) return false
  if (node.type === "ThrowStatement") return true
  if (node.type === "CallExpression" && isLogCall(node)) return true
  return childControlFlowNodes(node).some((child) => handlesErrorInAst(child))
}

function lineBounds(loc?: Loc): [number, number] | null {
  const start = loc?.start?.line
  const end = loc?.end?.line
  if (start === undefined) return null
  return [start, end ?? start]
}

function isCommentWithinNode(comment: Comment, node: Node): boolean {
  if (comment.range && node.range) {
    return (
      comment.range[0] >= node.range[0] && comment.range[1] <= node.range[1]
    )
  }
  const cBounds = lineBounds(comment.loc)
  const nBounds = lineBounds(node.loc)
  if (!cBounds || !nBounds) return false
  return cBounds[0] >= nBounds[0] && cBounds[1] <= nBounds[1]
}

function catchHasIntentionalComment(context: Context, node: Node): boolean {
  const getComments = context.sourceCode?.getAllComments
  if (!getComments) return false
  const comments = getComments.call(context.sourceCode)
  return comments.some(
    (c) => isCommentWithinNode(c, node) && INTENTIONAL.test(c.value),
  )
}

const noEmoji = {
  meta: {
    docs: { description: "Emoji are forbidden in code, comments, and copy." },
  },
  create(context: Context) {
    let reportedComments = false
    const reportEmoji = (node: unknown) => {
      context.report({
        message:
          "Emoji pollution: emoji are forbidden in code, comments, logs, and docs. See AGENTS.md.",
        node,
      })
    }
    return {
      Literal(node: LiteralNode) {
        if (typeof node.value === "string" && EMOJI.test(node.value)) {
          reportEmoji(node)
        }
      },
      TemplateElement(node: TemplateElementNode) {
        const text = node.value?.cooked ?? node.value?.raw ?? ""
        if (EMOJI.test(text)) reportEmoji(node)
      },
      JSXText(node: LiteralNode) {
        if (typeof node.value === "string" && EMOJI.test(node.value)) {
          reportEmoji(node)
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
      CatchClause(node: AstNode) {
        if (handlesErrorInAst(node)) return
        if (catchHasIntentionalComment(context, node)) return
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
