# @dmrzl/rdnt

Bun-native, GraphQL-first GitHub and GitLab mirror engine.

## usage

```sh
bun packages/rdnt/src/cli.ts <command> [options]
```

or via the unified CLI:

```sh
dmrzl rdnt <command> [options]
```

### commands

- `sync` — mirror repository state between GitHub and GitLab.
- `diff` / `status` — preview changes without mutating the target
  (`sync --dry-run`).
- `check` — validate config file and required environment tokens.
- `init` — write a starter `.github/sync-config.yml`.

### options

- `--config <path>` — config file path (default: `.github/sync-config.yml`).
- `--direction <dir>` — `github-to-gitlab` | `gitlab-to-github` | `both`.
- `--dry-run` — log planned actions without mutating the target.
- `--force` — overwrite an existing file during `init`.

### environment variables

- `GH_TOKEN` (or `GITHUB_TOKEN`) — GitHub personal access token.
- `GITLAB_TOKEN` (or `GL_TOKEN`) — GitLab personal access token.
- `GITLAB_HOST` — optional self-hosted GitLab base URL.
- `GITHUB_REPOSITORY` — fallback `owner/repo` slug.
- `CONFIG_PATH` — fallback config file path.
- `SYNC_DIRECTION` — fallback sync direction.
- `DRY_RUN` — set to `true` for dry-run mode.

## config schema

```yaml
github:
  enabled: true
  owner: iamvikshan
  repo: dmrzl

gitlab:
  enabled: true
  owner: vikshan
  repo: dmrzl
```

## composite action

run directly from source in GitHub Actions:

```yaml
- uses: ./actions/rdnt
  with:
    GH_TOKEN: ${{ secrets.GH_TOKEN }}
    GITLAB_TOKEN: ${{ secrets.GITLAB_TOKEN }}
```
