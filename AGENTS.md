# agents.md - dmrzl

dmrzl is a Bun monorepo housing standalone CLI tools and GitHub Actions for release cleanup, backup, and cross-platform git sync.

read this file before writing code or docs.

## naming and voice

### tool names

all tool names are vowel-compressed Foundation references: short, pronounceable, and terminal-native (4-5 chars).

| name    | pronounced | tool                     | source        |
| ------- | ---------- | ------------------------ | ------------- |
| `dmrzl` | demer-zel  | org / unified dispatcher | Demerzel      |
| `nkrn`  | nu-kern    | release cleaner          | Anacreon      |
| `whspr` | whis-per   | R2 backup                | Whisper Ships |
| `rdnt`  | radiant    | git sync                 | Prime Radiant |

### verbs and style

- use normal, obvious CLI verbs (`sync`, `diff`, `check`, `init`, `sweep`, `burn`, `status`, `decay`). no lore knowledge required to operate any command.
- keep git-standard verbs untouched (`add`, `rm`, `status`, `diff`, `init`, `log`).
- lowercase prose where applicable across docs, comments, logs, and commit messages (keep acronyms like CLI, API, REST, GraphQL, CI, PR, TS, YAML, JSON, SHA256 and proper nouns like GitHub, GitLab, Bun, TypeScript capitalized).
- zero emojis anywhere: terminal output, logs, comments, READMEs, and PR descriptions.
- every error message must be actionable: state what failed and what to do next.

## safety and active tool invariants

- destructive operations always require explicit confirmation in interactive mode (`nkrn sweep`) and `--yes` in non-interactive mode (`nkrn burn`, falling back to interactive when omitted).
- `nkrn` active config precedence is `~/.rlscleanerrc` -> `~/.atlasrc` -> `.env`, and `GITHUB_TOKEN` (Actions runner token) is intentionally ignored in `nkrn` to avoid CI permission surprises. do not remove these active paths unless explicitly migrating `nkrn` config.

## engineering rules (strict)

### no backwards compatibility shims

- do not add new backwards-compat wrappers, legacy fallback branches, or deprecated config aliases.
- for new packages and clean-room ports, make clean breaks and update callers directly (do not remove working runtime behavior in untouched packages like `nkrn` without an explicit migration).
- legacy standalone repos (such as `iamvikshan/gitsync`) are frozen and archived rather than bridged with compatibility layers.

### strict TypeScript and type safety

- root `tsconfig.json` enforces `strict`, `noImplicitOverride`, `noImplicitReturns`, and `noFallthroughCasesInSwitch`.
- new and migrated packages (`packages/rdnt`, `packages/whspr`) additionally enforce `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, and `verbatimModuleSyntax`. adopt these in `packages/core` and `packages/nkrn` when those packages are refactored.
- zero unsafe casts (`as any`, `as unknown as`, `as never`, `@ts-ignore`, or unreasoned `@ts-expect-error`). fix the real type boundary or validate external data with `zod`.
- zero non-null assertions (`!`) in new code.
- prefer `type` over `interface` (`typescript/consistent-type-definitions`).

### Bun-native and minimal dependencies

- runtime is Bun 1.5+. prefer built-ins over third-party packages:
  - `fetch` instead of `axios`, `@octokit/*`, or `@gitbeaker/*`
  - `Bun.spawn` instead of `@actions/exec` or `execa`
  - `Bun.YAML.parse` instead of `js-yaml`
  - `Bun.Glob`, `Bun.file`, `Bun.write`, `Bun.CryptoHasher`, `node:util` `parseArgs`
  - `bun build --compile` for standalone binaries, `bun test` for tests, `bun fmt` for formatting
- do not add `@actions/*` dependencies. when `GITHUB_ACTIONS=true`, emit native workflow commands (`::group::`, `::warning::`, `::add-mask::`) directly to stdout.
- use GraphQL for batched reads on both GitHub and GitLab to minimize N+1 queries; use REST via `fetch` only for mutations or binary uploads where GraphQL is absent or awkward.
- justify every new third-party dependency before adding it.

### testing and verification gates

- every new module and bug fix ships with deterministic `bun test` coverage (no live network calls in unit tests).
- before committing or pushing, run:
  - `bun fmt --check`
  - `oxlint` (0 errors on all new/touched files; repo-wide once legacy `core`/`nkrn` lint debt is cleared)
  - `bun run --workspaces check` (`tsc --noEmit` across all workspaces)
  - `bun test`
- `.githooks/pre-commit` enforces `bun fmt --staged`, `oxlint` on staged `.ts` files, `bun run --workspaces check`, and `bun run build:all`. never pass `--no-verify`.

### git, stack, and PR workflow

- use `gh stack` for branch management and pushing (`gh stack init`, `gh stack add`, `gh stack push`, `gh stack submit --auto`, `gh stack sync`). never use raw `git push` or manual `git rebase`.
- always `git fetch origin --prune` and check remote HEAD before pushing.
- commit messages are lowercase and prefixed with the package or scope (`rdnt: ...`, `nkrn: ...`, `whspr: ...`, `core: ...`, `cli: ...`, `chore: ...`).
- run local `qodo review --async --base main --fast` until 0 actionable findings before pushing.
- when updating a PR body, inspect the current body first and preserve any review-bot summary already written (for example, Cubic's generated description).

## monorepo layout

```
dmrzl/
  actions/        GitHub Actions (thin wrappers over precompiled binaries)
  apps/
    cli/          dmrzl unified dispatcher
  packages/
    core/         @dmrzl/core   shared config, types, validation
    nkrn/         @dmrzl/nkrn   release cleaner
    whspr/        @dmrzl/whspr  R2 backup (planned)
    rdnt/         @dmrzl/rdnt   git sync (in progress)
  scripts/
    build.ts      monorepo binary and bundle builder
    publish.ts    interactive release publisher
```

## migration roadmap

- **nkrn** (active): migrated from `iamvikshan/release-cleanup`; interactive release/tag/container cleaner.
- **rdnt** (in progress): clean-room port of `iamvikshan/gitsync` sync engine into `packages/rdnt` with GraphQL-first GitHub/GitLab clients, zero `@actions/*` deps, precompiled binaries, and `actions/rdnt/action.yml` in this repo; `iamvikshan/gitsync` will be archived at `2.0.2`.
- **whspr** (planned): R2 backup tool migrated from `iamvikshan/r2git`.
