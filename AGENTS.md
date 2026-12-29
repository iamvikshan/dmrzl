# agents.md - dmrzl

dmrzl is a Bun monorepo housing standalone CLI tools and GitHub Actions for
release cleanup, backup, and cross-platform git sync.

read this file and `openwiki/INSTRUCTIONS.md` before writing code or docs.

## naming and voice

### tool names

all tool names are vowel-compressed Foundation references: short, pronounceable,
and terminal-native (4-5 chars).

| name    | pronounced | tool                     | source        |
| ------- | ---------- | ------------------------ | ------------- |
| `dmrzl` | demer-zel  | org / unified dispatcher | Demerzel      |
| `nkrn`  | nu-kern    | release cleaner          | Anacreon      |
| `whspr` | whis-per   | R2 backup                | Whisper Ships |
| `rdnt`  | radiant    | git sync                 | Prime Radiant |

### verbs and style

- use normal, obvious CLI verbs (`sync`, `diff`, `check`, `init`, `sweep`,
  `burn`, `status`, `decay`). no lore knowledge required to operate any command.
- keep git-standard verbs untouched (`add`, `rm`, `status`, `diff`, `init`,
  `log`).
- lowercase prose where applicable across docs, comments, logs, and commit
  messages (keep acronyms like CLI, API, REST, GraphQL, CI, PR, TS, YAML, JSON,
  SHA256, AOT, MITNC and proper nouns like GitHub, GitLab, Bun, TypeScript,
  Foundation, Demerzel capitalized).
- zero emojis anywhere: terminal output, logs, comments, READMEs, and PR
  descriptions.
- every error message must be actionable: state what failed and what to do next.

## safety and active tool invariants

- `nkrn` currently runs as a single interactive command
  (`packages/nkrn/src/index.ts` calls `cleanup()` directly and ignores CLI
  arguments): it asks for explicit confirmation per container group and
  separately for releases and tags, with all destructive prompts defaulting to
  no.
- non-interactive subcommands (`nkrn sweep`, `nkrn burn --yes`) are **planned**
  and not yet implemented; when added, destructive operations must still require
  explicit confirmation in interactive mode and `--yes` in unattended mode.
- `nkrn` active config precedence is `~/.rlscleanerrc` -> `~/.atlasrc` -> `.env`
  -> `process.env`, and `GITHUB_TOKEN` (Actions runner token) is intentionally
  ignored in `nkrn` to avoid CI permission surprises. do not remove these active
  paths unless explicitly migrating `nkrn` config.

## engineering rules (strict)

### no backwards compatibility shims

- do not add new backwards-compat wrappers, legacy fallback branches, or
  deprecated config aliases.
- for new packages and clean-room ports, make clean breaks and update callers
  directly (do not remove working runtime behavior in untouched packages like
  `nkrn` without an explicit migration; `whspr` is unreleased and stubbed, so no
  legacy `~/.r2gitrc` compatibility is required).
- legacy standalone repos (such as `iamvikshan/gitsync`) are frozen and archived
  rather than bridged with compatibility layers.

### strict TypeScript and type safety

- root `tsconfig.json` enforces `strict`, `noImplicitOverride`,
  `noImplicitReturns`, and `noFallthroughCasesInSwitch`.
- new and migrated packages (`packages/rdnt`, `packages/whspr`) additionally
  enforce `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and
  `verbatimModuleSyntax`. adopt these in `packages/core` and `packages/nkrn`
  when those packages are refactored.
- zero unsafe casts (`as any`, `as unknown as`, `as never`, `@ts-ignore`, or
  unreasoned `@ts-expect-error`). fix the real type boundary or validate
  external data with `zod`.
- zero non-null assertions (`!`) in new code.
- prefer `type` over `interface` (`typescript/consistent-type-definitions`).
- shared and package-scoped type declarations live under root `types/`
  (`types/core/`, `types/nkrn/`, `types/rdnt/`, `types/whspr/`) and are imported
  via `#types/*`.

### Bun-native and minimal dependencies

- runtime is Bun 1.5+. prefer built-ins over third-party packages:
  - `fetch` instead of `axios`, `@octokit/*`, or `@gitbeaker/*`
  - `Bun.spawn` instead of `@actions/exec` or `execa`
  - `Bun.YAML.parse` instead of `js-yaml`
  - `Bun.Glob`, `Bun.file`, `Bun.write`, `Bun.CryptoHasher`, `node:util`
    `parseArgs`
  - `bun build --compile --aot` for native standalone binaries, `bun test` for
    tests, `bun fmt` for formatting
- do not add `@actions/*` dependencies. when `GITHUB_ACTIONS=true`, emit native
  workflow commands (`::group::`, `::warning::`, `::add-mask::`) directly to
  stdout.
- use GraphQL for batched reads on both GitHub and GitLab to minimize N+1
  queries; use REST via `fetch` only for mutations or binary uploads where
  GraphQL is absent or awkward.
- justify every new third-party dependency before adding it.

### testing, linting, and verification gates

- every new module and bug fix ships with deterministic colocated `*.test.ts`
  coverage (no live network calls in unit tests).
- `bun run test` executes `scripts/runTests.ts`, which splits colocated tests by
  domain (`core`, `nkrn`, `rdnt`, `whspr`, `cli`, `tooling`) and runs them in
  parallel.
- `.oxlintrc.jsonc` loads `@e18e/eslint-plugin` and
  `scripts/oxlintPluginDmrzl.mts` (`dmrzl/no-emoji`, `dmrzl/no-silent-catch`,
  `dmrzl/require-scoped-suppression`, `dmrzl/no-archaeology`,
  `dmrzl/no-double-assertion`).
- before committing or pushing, run:
  - `bun run fmt:check`
  - `bun run lint`
  - `bun run --workspaces check` (`tsc --noEmit` across all workspaces)
  - `bun run test`
- `.githooks/pre-commit` runs `bun fmt --staged`, staged `oxlint`, colocated
  tests for staged files, `bun run --workspaces check`, and regenerates
  `openwiki/tree.md` via `scripts/genTree.ts`. `.githooks/pre-push` runs
  `scripts/runTests.ts` for affected domains. never pass `--no-verify`.

### git, stack, and PR workflow

- use `gh stack` for branch management and pushing (`gh stack init`,
  `gh stack add`, `gh stack push`, `gh stack submit --auto`, `gh stack sync`,
  `gh stack rebase`). never use raw `git push` or manual `git rebase`.
- always `git fetch origin --prune` and check remote HEAD before pushing.
- commit messages are lowercase and prefixed with the package or scope
  (`rdnt: ...`, `nkrn: ...`, `whspr: ...`, `core: ...`, `cli: ...`,
  `chore: ...`).
- run local `qodo review --async --base main --fast` until 0 actionable findings
  before pushing.
- when updating a PR body, inspect the current body first and preserve any
  review-bot summary already written (for example, Cubic's generated
  description).

## monorepo layout

see `openwiki/tree.md` for the live generated directory tree.

## migration roadmap

- **nkrn** (active): migrated from `iamvikshan/release-cleanup`; interactive
  release/tag/container cleaner.
- **rdnt** (in progress): clean-room port of `iamvikshan/gitsync` sync engine
  into `packages/rdnt` with GraphQL-first GitHub/GitLab clients, zero
  `@actions/*` deps, precompiled binaries, and `actions/rdnt/action.yml` in this
  repo; `iamvikshan/gitsync` will be archived at `2.0.2`.
- **whspr** (planned): R2 backup tool migrated from `iamvikshan/r2git`.
