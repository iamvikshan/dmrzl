# dmrzl

> named after [Demerzel](https://foundation.fandom.com/wiki/Demerzel) — the
> enduring majordomo and advisor who quietly holds the empire's machinery
> together across millennia. `dmrzl` (pronounced _demer-zel_) is the Bun
> monorepo and unified dispatcher behind a suite of standalone DevEx CLI tools
> and GitHub Actions.

## tools

each tool ships with its own `README.md` covering installation, configuration,
and usage.

| tool    | pronounced | status      | summary                                                               | docs                                                   |
| ------- | ---------- | ----------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| `nkrn`  | nu-kern    | active      | release, tag, and container registry cleaner across GitHub and GitLab | [`packages/nkrn/README.md`](./packages/nkrn/README.md) |
| `rdnt`  | radiant    | in progress | cross-platform GitHub to GitLab sync engine and GitHub Action         | `packages/rdnt`                                        |
| `whspr` | whis-per   | planned     | Cloudflare R2 backup CLI                                              | `packages/whspr`                                       |

## repository layout

see [`openwiki/tree.md`](./openwiki/tree.md) for the live tracked file tree.

- `apps/cli` — `dmrzl` unified dispatcher
- `packages/core` — `@dmrzl/core` shared config, helpers, and validation
- `packages/nkrn` — `@dmrzl/nkrn` release cleaner
- `packages/rdnt` — `@dmrzl/rdnt` git sync
- `packages/whspr` — `@dmrzl/whspr` R2 backup
- `types/` — shared and per-package TypeScript declarations (`#types/*`)
- `actions/` — GitHub Actions wrappers over precompiled binaries
- `scripts/` — monorepo build, publish, test runner, tree generator, and oxlint
  plugin
- `openwiki/` — living architecture wiki and generated directory tree

## development

requires Bun 1.5+.

```bash
bun install
bun run fmt:check
bun run lint
bun run --workspaces check
bun run test
```

run a single test domain:

```bash
bun run test nkrn
```

## license

[MIT + No Capture License (MITNC-1.1)](./LICENSE) (`LicenseRef-MITNC-1.1`).
