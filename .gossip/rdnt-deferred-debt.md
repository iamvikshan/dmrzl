# rdnt deferred debt

items deferred during the `iamvikshan/gitsync` (`v2.0.2`) port into
`packages/rdnt`:

- `releases.includeAssets`: release binary/asset mirroring is not yet
  implemented; currently ignored during release sync.
- `comments.syncReplies`: threaded reply mirroring is pending implementation;
  currently treated identically to `false` (top-level comments only).
- `pullRequests.autoMerge`: automatic merge after PR sync is not yet
  implemented.
- `releases.latestReleaseStrategy`: non-default strategies currently emit a
  warning and fall back to default behavior.
- `historySync.strategy: "merge-timelines"`: full merge-commit timeline
  reconciliation is not yet implemented; divergent branches are fail-safe
  skipped with a warning.
- package declaration emit: `@dmrzl/rdnt` is currently consumed only as an
  internal workspace package and bundled CLI/binary (type-only `#types/rdnt`
  imports erase cleanly). before publishing `@dmrzl/rdnt` for external TS
  library consumers, emit `.d.ts` declarations and resolve `#types/rdnt` without
  relying on the monorepo root alias.
- docs and renovate SHA pins: track updated usage/action docs in `dmrzl` and
  configure renovate to detect and update pinned SHA versions in docs when
  writing the full docs later.
