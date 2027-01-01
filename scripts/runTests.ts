/**
 * Domain-split parallel test runner ported from pedie. Keeps colocated
 * `*.test.ts` files next to source files while isolating runs by workspace
 * domain. Supports `--affected [baseRef]` for pre-push checks.
 */

import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export type TestDomain = {
  readonly name: string
  readonly paths: readonly string[]
}

export const TEST_DOMAINS: readonly TestDomain[] = [
  { name: "core", paths: ["packages/core"] },
  { name: "nkrn", paths: ["packages/nkrn"] },
  { name: "rdnt", paths: ["packages/rdnt"] },
  { name: "whspr", paths: ["packages/whspr"] },
  { name: "cli", paths: ["apps/cli"] },
  { name: "tooling", paths: ["scripts"] },
] as const

const TEST_FILE_GLOB = new Bun.Glob("**/*.test.{ts,tsx}")
const SCAN_ROOTS = ["packages", "apps", "scripts"] as const

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ENOENT"
  )
}

export function findTestFiles(rootDir: string = process.cwd()): string[] {
  const files: string[] = []
  for (const root of SCAN_ROOTS) {
    const dir = `${rootDir}/${root}`
    try {
      statSync(dir)
    } catch (err: unknown) {
      if (isEnoent(err)) {
        console.warn(`skipping missing test scan root: ${root}`)
        continue
      }
      throw err
    }
    for (const rel of TEST_FILE_GLOB.scanSync(dir)) {
      files.push(`${root}/${rel}`.replaceAll("\\", "/"))
    }
  }
  return files.sort()
}

export function classifyTestFiles(
  files: readonly string[],
  domains: readonly TestDomain[] = TEST_DOMAINS,
): {
  unmatched: string[]
  overlaps: { file: string; domains: string[] }[]
  counts: Record<string, number>
} {
  const unmatched: string[] = []
  const overlaps: { file: string; domains: string[] }[] = []
  const counts: Record<string, number> = Object.fromEntries(
    domains.map((d) => [d.name, 0]),
  )

  for (const file of files) {
    const matched = domains.filter((d) =>
      d.paths.some((p) => file === p || file.startsWith(`${p}/`)),
    )
    if (matched.length === 0) {
      unmatched.push(file)
    } else if (matched.length > 1) {
      overlaps.push({ file, domains: matched.map((d) => d.name) })
    } else {
      const [only] = matched
      counts[only.name] = (counts[only.name] ?? 0) + 1
    }
  }

  return { unmatched, overlaps, counts }
}

type PackageManifest = {
  name?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

function readPackageManifest(pkgPath: string): PackageManifest | null {
  try {
    return JSON.parse(readFileSync(pkgPath, "utf8")) as PackageManifest
  } catch (err) {
    if (
      err instanceof Error &&
      (err as NodeJS.ErrnoException).code === "ENOENT"
    )
      return null
    throw err
  }
}

function workspaceDepNames(manifest: PackageManifest): string[] {
  const groups = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ]
  const names: string[] = []
  for (const group of groups) {
    if (!group) continue
    for (const [dep, version] of Object.entries(group)) {
      if (version.startsWith("workspace:")) names.push(dep)
    }
  }
  return names
}

function buildReverseDependents(
  domains: readonly TestDomain[],
  rootDir: string,
): Map<string, string[]> {
  const pkgToDomain = new Map<string, string>()
  const domainManifests: Array<{ domain: string; manifest: PackageManifest }> =
    []

  for (const domain of domains) {
    for (const dir of domain.paths) {
      const manifest = readPackageManifest(join(rootDir, dir, "package.json"))
      if (!manifest) continue
      if (manifest.name) pkgToDomain.set(manifest.name, domain.name)
      domainManifests.push({ domain: domain.name, manifest })
    }
  }

  const dependents = new Map<string, string[]>()
  for (const { domain, manifest } of domainManifests) {
    for (const depName of workspaceDepNames(manifest)) {
      const depDomain = pkgToDomain.get(depName)
      if (!depDomain || depDomain === domain) continue
      const list = dependents.get(depDomain) ?? []
      if (!list.includes(domain)) list.push(domain)
      dependents.set(depDomain, list)
    }
  }
  return dependents
}

function expandWithDependents(
  hit: Set<string>,
  dependents: Map<string, string[]>,
): void {
  const queue = [...hit]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) continue
    for (const dep of dependents.get(current) ?? []) {
      if (!hit.has(dep)) {
        hit.add(dep)
        queue.push(dep)
      }
    }
  }
}

/**
 * Resolves which test domains are affected by a list of changed file paths.
 * Root config, `types/`, or `packages/core/` changes fan out to all domains,
 * and workspace dependents (e.g. `apps/cli` -> `@dmrzl/nkrn`) are expanded
 * transitively.
 */
export function resolveAffectedDomains(
  changedFiles: readonly string[],
  domains: readonly TestDomain[] = TEST_DOMAINS,
  rootDir = process.cwd(),
): readonly TestDomain[] {
  if (changedFiles.length === 0) return []

  const hit = new Set<string>()
  for (const rawFile of changedFiles) {
    const file = rawFile.replaceAll("\\", "/")
    if (file.length === 0) continue

    if (
      file.startsWith("types/") ||
      file.startsWith("packages/core/") ||
      file === "package.json" ||
      file === "tsconfig.json" ||
      file === "bunfig.toml" ||
      file === "bun.lock"
    ) {
      return domains
    }

    const matched = domains.filter((d) =>
      d.paths.some((p) => file === p || file.startsWith(`${p}/`)),
    )
    for (const domain of matched) {
      hit.add(domain.name)
    }
  }

  expandWithDependents(hit, buildReverseDependents(domains, rootDir))
  return domains.filter((d) => hit.has(d.name))
}

type DomainResult = {
  name: string
  exitCode: number
  durationMs: number
  output: string
  summary: string
}

function findLastMatch(
  lines: readonly string[],
  pattern: RegExp,
): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines.at(i)
    if (line !== undefined && pattern.test(line)) return line
  }
  return undefined
}

function extractSummary(output: string): string {
  const lines = output.split(/\r?\n/)
  const passLine = findLastMatch(lines, /\d+ pass/)
  const failLine = findLastMatch(lines, /\d+ fail/)
  const ranLine = findLastMatch(lines, /^Ran \d+ tests/)
  return (
    [passLine?.trim(), failLine?.trim(), ranLine?.trim()]
      .filter(Boolean)
      .join(" | ") || "no summary"
  )
}

const BUN_TEST_VALUE_FLAGS = new Set([
  "-t",
  "--test-name-pattern",
  "--timeout",
  "--rerun-each",
  "--max-concurrency",
  "--seed",
  "--preload",
  "--reporter",
  "--reporter-outfile",
  "--coverage-dir",
  "--coverage-reporter",
  "--coverage-threshold",
  "--filter",
  "--cwd",
])

export type ParsedRunArgs = {
  selected: readonly TestDomain[]
  passthrough: string[]
  verbose: boolean
  watch: boolean
  affected: boolean
  affectedBase: string | null
  unknownDomain: string | null
}

type ParseState = {
  picked: TestDomain[]
  passthrough: string[]
  verbose: boolean
  affected: boolean
  affectedBase: string | null
  unknownDomain: string | null
}

function consumeFlag(
  argv: readonly string[],
  index: number,
  state: ParseState,
): number {
  const arg = argv.at(index) ?? ""
  if (arg === "--verbose") {
    state.verbose = true
    return index
  }
  if (arg === "--affected") {
    state.affected = true
    const next = argv.at(index + 1)
    if (next !== undefined && !next.startsWith("-")) {
      state.affectedBase = next
      return index + 1
    }
    return index
  }
  if (arg === "--bail") {
    const next = argv.at(index + 1)
    if (next !== undefined && /^[1-9]\d*$/.test(next)) {
      state.passthrough.push(`--bail=${next}`)
      return index + 1
    }
    state.passthrough.push("--bail")
    return index
  }
  state.passthrough.push(arg)
  if (BUN_TEST_VALUE_FLAGS.has(arg) && index + 1 < argv.length) {
    const val = argv.at(index + 1)
    if (val !== undefined) state.passthrough.push(val)
    return index + 1
  }
  return index
}

export function parseRunArgs(
  argv: readonly string[],
  domains: readonly TestDomain[] = TEST_DOMAINS,
): ParsedRunArgs {
  const byName = new Map(domains.map((d) => [d.name, d]))
  const state: ParseState = {
    picked: [],
    passthrough: [],
    verbose: false,
    affected: false,
    affectedBase: null,
    unknownDomain: null,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv.at(i)
    if (arg === undefined) continue
    if (arg === "--") {
      state.passthrough.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith("-")) {
      i = consumeFlag(argv, i, state)
      continue
    }
    const domain = byName.get(arg)
    if (domain) {
      if (!state.picked.includes(domain)) state.picked.push(domain)
    } else {
      state.unknownDomain ??= arg
    }
  }

  return {
    selected: state.picked.length > 0 ? state.picked : domains,
    passthrough: state.passthrough,
    verbose: state.verbose,
    watch: state.passthrough.includes("--watch"),
    affected: state.affected,
    affectedBase: state.affectedBase,
    unknownDomain: state.unknownDomain,
  }
}

export function computeConcurrency(
  domainCount: number,
  cores: number = navigator.hardwareConcurrency || 2,
): number {
  return Math.min(domainCount, Math.max(2, Math.floor(cores / 2)))
}

export async function getChangedFiles(
  baseRef: string | null,
  cwd?: string,
  env?: Record<string, string | undefined>,
): Promise<string[] | null> {
  const ref = baseRef ?? "origin/main"
  const proc = Bun.spawn(
    ["git", "diff", "--name-only", "-z", `${ref}...HEAD`],
    {
      stdout: "pipe",
      stderr: "pipe",
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
    },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (exitCode !== 0) {
    const detail = stderr.trim() || `exit code ${exitCode}`
    console.warn(
      `git diff against "${ref}" failed (${detail}); running all test domains.`,
    )
    return null
  }
  return stdout.split("\0").filter((p) => p.length > 0)
}

async function runDomain(
  domain: TestDomain,
  passthrough: readonly string[],
): Promise<DomainResult> {
  const start = performance.now()
  const proc = Bun.spawn(
    [process.execPath, "test", ...domain.paths, ...passthrough],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  const output = `${stdout}${stderr}`
  return {
    name: domain.name,
    exitCode,
    durationMs: Math.round(performance.now() - start),
    output,
    summary: extractSummary(output),
  }
}

async function main(): Promise<void> {
  const parsed = parseRunArgs(process.argv.slice(2))
  if (parsed.unknownDomain !== null) {
    console.error(
      `Unknown test domain "${parsed.unknownDomain}". Valid domains: ${TEST_DOMAINS.map((d) => d.name).join(", ")}`,
    )
    process.exit(1)
  }

  const allFiles = findTestFiles()
  const classification = classifyTestFiles(allFiles)
  if (
    classification.unmatched.length > 0 ||
    classification.overlaps.length > 0
  ) {
    console.error("Test domain classification mismatch:", classification)
    process.exit(1)
  }

  let selected = parsed.selected
  if (parsed.affected) {
    const changed = await getChangedFiles(parsed.affectedBase)
    selected = changed === null ? TEST_DOMAINS : resolveAffectedDomains(changed)
    if (selected.length === 0) {
      console.log("No test domains affected by diff.")
      return
    }
  }

  const active = selected.filter(
    (d) => (classification.counts[d.name] ?? 0) > 0,
  )
  if (active.length === 0) {
    console.log("No test files found in selected domains.")
    return
  }

  if (parsed.watch) {
    const allPaths = active.flatMap((d) => [...d.paths])
    const proc = Bun.spawn(
      [process.execPath, "test", ...allPaths, ...parsed.passthrough],
      { stdio: ["inherit", "inherit", "inherit"] },
    )
    process.exit(await proc.exited)
  }

  const concurrency = computeConcurrency(active.length)
  const results: DomainResult[] = []
  let nextIdx = 0
  async function worker() {
    while (nextIdx < active.length) {
      const idx = nextIdx++
      const domain = active.at(idx)
      if (!domain) return
      results[idx] = await runDomain(domain, parsed.passthrough)
    }
  }

  const startAll = performance.now()
  await Promise.all(Array.from({ length: concurrency }, worker))
  const totalMs = Math.round(performance.now() - startAll)

  let failed = false
  for (const res of results) {
    const status = res.exitCode === 0 ? "PASS" : "FAIL"
    const seconds = (res.durationMs / 1000).toFixed(2)
    console.log(
      `[${status}] ${res.name.padEnd(9)} ${seconds.padStart(5)}s  ${res.summary}`,
    )
    if (res.exitCode !== 0 || parsed.verbose) {
      process.stdout.write(res.output)
    }
    if (res.exitCode !== 0) {
      failed = true
    }
  }

  console.log(
    `Ran ${results.length} domain(s) in ${(totalMs / 1000).toFixed(2)}s.`,
  )
  if (failed) {
    process.exit(1)
  }
}

if (import.meta.main) {
  await main()
}
