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
- docs and renovate sha pins: `gitsync` will update its readme/docs example on
  its next release (no need to complicate commit pins unless trivial), and
  renovate should detect and update pinned sha versions in docs. scope this when
  writing the full docs later.
