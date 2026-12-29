a code wiki for `dmrzl`. prioritize concise architecture overviews, source maps,
package invariants, workflows, and runbook notes. keep every page grounded in
the current repository structure and code.

## wiki rules

- **keep docs alive**: agents may hand-edit `openwiki/*` and should fix drift on
  contact. preserve YAML frontmatter (`type`, `title`, `description`, `tags`).
- **generated vs hand-authored**: `openwiki/tree.md` is regenerated on commit by
  `scripts/genTree.ts` (invoked by `.githooks/pre-commit`) — never hand-edit it.
- **`openwiki/log.md`** is strictly reverse-chronological (newest entry first):
  always prepend new `## [YYYY-MM-DD]` blocks directly under the TL;DR line.
- lowercase prose where applicable; zero emojis anywhere.
