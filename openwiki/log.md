---
type: Log
title: dmrzl Change Log
description: Reverse-chronological log of architectural and governance changes.
tags: [log, decisions]
---

# openwiki log

**TL;DR** reverse-chronological log of repository governance, architecture, and
wiki updates.

## [2026-12-29] strict governance, openwiki, and pedie-aligned tooling

- adopted `MITNC-1.1` (`LicenseRef-MITNC-1.1`) license and Demerzel-themed root
  `README.md`.
- added `openwiki/` with custom `scripts/genTree.ts` regenerating
  `openwiki/tree.md` on pre-commit.
- aligned `bunfig.toml` and `.oxlintrc.jsonc` with `pedie`, adding
  `@e18e/eslint-plugin` and `scripts/oxlintPluginDmrzl.mts`.
- added root `types/` (`#types/*`), domain-split `scripts/runTests.ts`,
  affected-domain `.githooks/pre-push`, and hardened GitHub Actions (`ci.yml`,
  `release.yml` native `--aot` matrix, `sync.yml`, `openwiki-update.yml`).
