# nkrn

interactive CLI for permanently cleaning up releases, git tags, and container
image versions across GitHub, GitLab, GHCR, GitLab Container Registry, and
Docker Hub.

![orbital bombardment of Anacreon](https://static.wikia.nocookie.net/foundation/images/8/88/Anacreon_Orbital_Bombardment.png/revision/latest/scale-to-width-down/1000?cb=20240220133150)

> **why `nkrn` (pronounced "nu-kern")?**
>
> named after [Anacreon](https://foundation.fandom.com/wiki/Anacreon), the Outer
> Reach world in _Foundation_ that was bombarded from orbit by the Galactic
> Empire after the destruction of the Star Bridge. `nkrn` does the same to stale
> releases, tags, and container images: irreversible orbital cleanup, with
> explicit confirmation before anything is erased.

## warning

`nkrn` permanently deletes releases, git tags, and container image versions.
these operations cannot be undone. every deletion requires explicit confirmation
in interactive mode.

## supported targets

- **git platforms**: GitHub releases and tags, GitLab releases and tags
- **container registries**: GitHub Container Registry (GHCR), GitLab Container
  Registry, Docker Hub
- **cross-registry grouping**: container images sharing the same base name
  across GHCR, GitLab, and Docker Hub are grouped into one menu entry so you can
  drill down and prune versions per registry

## quick start

run all repository-relative commands below (install, source, dispatcher, and
local binary build/run) from the repository root with Bun 1.5+ installed (a
downloaded standalone binary can run from any directory).

### run from source

```bash
bun install
bun packages/nkrn/src/index.ts
```

### run via unified dispatcher

```bash
bun apps/cli/src/index.ts nkrn
```

### run standalone binary

```bash
bun run build:nkrn
./packages/nkrn/dist/nkrn-linux-x64 # or the binary matching your OS/arch
```

prebuilt binaries for Linux (`x64`, `arm64`), macOS (`x64`, `arm64`), and
Windows (`x64`) are published on the
[dmrzl releases page](https://github.com/iamvikshan/dmrzl/releases) under
`nkrn-v*` tags.

## interactive flow

running `nkrn` launches the interactive wizard:

1. **scope selection**: releases only, tags only, containers only, releases and
   tags, or everything
2. **platform selection**: GitHub, GitLab, container registries, or everywhere
   (supports going back)
3. **credential review**: displays discovered config with masked tokens so you
   can confirm or edit fields
4. **item multi-select**: pick specific releases, tags, or grouped container
   versions
5. **confirmation**: container versions are confirmed and deleted per image
   group, followed by a separate confirmation for releases and tags (all
   destructive prompts default to no)

## configuration

`nkrn` loads credentials from the following sources (highest to lowest
precedence, applied per variable name — for example, `GL_TOKEN` takes priority
over `GITLAB_TOKEN` even if `GITLAB_TOKEN` is set in a higher-priority file):

1. `~/.rlscleanerrc` (dedicated cleaner config; updated when you edit values in
   the wizard)
2. `~/.atlasrc` (shared bootstrap environment)
3. `.env` (current working directory)
4. process environment variables

`GITHUB_TOKEN` (the default GitHub Actions runner token) is intentionally
ignored to avoid CI permission surprises. use `GH_TOKEN` instead.

| variable                    | required for             | notes                                                                                                     |
| --------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| `GH_TOKEN`                  | GitHub / GHCR            | PAT with `repo`, `read:packages`, and `delete:packages`                                                   |
| `GH_OWNER`                  | GitHub / GHCR            | GitHub username (GHCR supports user accounts only; orgs work for releases/tags; falls back to `GL_OWNER`) |
| `GH_REPO`                   | GitHub                   | repository name (falls back to `GL_REPO`)                                                                 |
| `GL_TOKEN` / `GITLAB_TOKEN` | GitLab / GitLab Registry | PAT with `api` scope                                                                                      |
| `GL_OWNER`                  | GitLab / GitLab Registry | GitLab namespace (falls back to `GH_OWNER`)                                                               |
| `GL_REPO`                   | GitLab                   | GitLab repository name (falls back to `GH_REPO`)                                                          |
| `GL_PROJECT`                | GitLab Registry          | GitLab project ID or full raw path (e.g. `group/subgroup/project`; URL-encoded automatically)             |
| `DOCKERHUB_TOKEN`           | Docker Hub               | Docker Hub access token with write permissions                                                            |
| `DOCKER_HUB_USERNAME`       | Docker Hub               | Docker Hub username                                                                                       |

## development

```bash
# run package tests
bun run test nkrn

# typecheck, lint, and format from repo root
bun run check

# build standalone binaries
bun run build:nkrn
```

## license

[MIT + No Capture License (MITNC-1.1)](https://github.com/iamvikshan/dmrzl/blob/main/LICENSE)
(`LicenseRef-MITNC-1.1`).
