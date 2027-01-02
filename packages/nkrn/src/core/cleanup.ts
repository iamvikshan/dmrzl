import inquirer from "inquirer"

import {
  createApis,
  deleteGithubItems,
  deleteGitlabItems,
  fetchDockerImages,
  fetchGithubItems,
  fetchGitlabItems,
} from "../api"
import {
  confirmAndDeleteGroup,
  selectImageGroups,
  selectItems,
  selectPlatforms,
  selectVersionsForGroup,
  selectWhatToDelete,
} from "../cli"
import { groupImagesByName } from "../helpers"
import type {
  APIs,
  Config,
  Items,
  ItemsToDelete,
  PlatformNeeds,
} from "../types"
import { getConfig } from "./config"

type DeleteScope = {
  deleteReleases: boolean
  deleteTags: boolean
  deleteContainers: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function promptScopeAndPlatforms(): Promise<{
  whatToDelete: DeleteScope
  platforms: PlatformNeeds
}> {
  for (;;) {
    const scope = await selectWhatToDelete()
    if (scope.goBack) continue

    const platformsResult = await selectPlatforms({
      needGitPlatforms: scope.deleteReleases || scope.deleteTags,
      needContainerRegistries: scope.deleteContainers,
    })

    if (platformsResult.goBack) {
      console.log("\n")
      continue
    }

    return { whatToDelete: scope, platforms: platformsResult }
  }
}

function printConfigSummary(
  whatToDelete: DeleteScope,
  platforms: PlatformNeeds,
): void {
  console.log("\n Configuration Summary:")
  console.log("-".repeat(50))
  if (whatToDelete.deleteReleases) console.log(" [x] Deleting releases")
  if (whatToDelete.deleteTags) console.log(" [x] Deleting tags")
  if (whatToDelete.deleteContainers) console.log(" [x] Deleting containers")
  console.log("\n From platforms:")
  if (platforms.github) console.log(" - GitHub")
  if (platforms.gitlab) console.log(" - GitLab")
  if (platforms.ghcr) console.log(" - GitHub Container Registry (GHCR)")
  if (platforms.gitlabRegistry) console.log(" - GitLab Container Registry")
  if (platforms.dockerHub) console.log(" - Docker Hub")
  console.log("-".repeat(50) + "\n")
}

async function fetchSelectedItems(
  apis: APIs,
  config: Config,
  platforms: PlatformNeeds,
): Promise<Items> {
  const registries: Array<"ghcr" | "gitlab" | "dockerhub"> = [
    ...(platforms.ghcr ? (["ghcr"] as const) : []),
    ...(platforms.gitlabRegistry ? (["gitlab"] as const) : []),
    ...(platforms.dockerHub ? (["dockerhub"] as const) : []),
  ]

  return {
    github: platforms.github
      ? await fetchGithubItems(apis.githubApi, config)
      : null,
    gitlab: platforms.gitlab
      ? await fetchGitlabItems(apis.gitlabApi, config)
      : null,
    docker:
      registries.length > 0
        ? await fetchDockerImages(apis, config, registries)
        : null,
  }
}

async function selectGitItemsToDelete(
  items: Items,
  whatToDelete: DeleteScope,
  platforms: PlatformNeeds,
): Promise<ItemsToDelete> {
  return {
    github:
      items.github && platforms.github
        ? {
            releases: whatToDelete.deleteReleases
              ? await selectItems(items.github.releases, "releases", "GitHub")
              : [],
            tags: whatToDelete.deleteTags
              ? await selectItems(items.github.tags, "tags", "GitHub")
              : [],
          }
        : null,
    gitlab:
      items.gitlab && platforms.gitlab
        ? {
            releases: whatToDelete.deleteReleases
              ? await selectItems(items.gitlab.releases, "releases", "GitLab")
              : [],
            tags: whatToDelete.deleteTags
              ? await selectItems(items.gitlab.tags, "tags", "GitLab")
              : [],
          }
        : null,
    docker: null,
  }
}

async function handleContainerCleanup(
  dockerItems: NonNullable<Items["docker"]>,
  apis: APIs,
  config: Config,
): Promise<void> {
  const imageGroups = groupImagesByName(dockerItems)
  if (imageGroups.length === 0) return

  const selectedGroups = await selectImageGroups(imageGroups)
  for (let index = 0; index < selectedGroups.length; index++) {
    const group = selectedGroups[index]
    if (!group) continue

    const versionSelection = await selectVersionsForGroup(group, apis, config)
    await confirmAndDeleteGroup(versionSelection, apis, config)

    if (index < selectedGroups.length - 1) {
      const { continueNext } = await inquirer.prompt<{ continueNext: boolean }>(
        [
          {
            type: "confirm",
            name: "continueNext",
            message: " Continue with next image group?",
            default: true,
          },
        ],
      )

      if (!continueNext) {
        console.log("\n Skipping remaining groups...")
        break
      }
    }
  }
}

function countGitItemsToDelete(toDelete: ItemsToDelete): number {
  const gh = toDelete.github
  const gl = toDelete.gitlab
  return (
    (gh ? gh.releases.length + gh.tags.length : 0) +
    (gl ? gl.releases.length + gl.tags.length : 0)
  )
}

async function confirmAndDeleteGitItems(
  toDelete: ItemsToDelete,
  apis: APIs,
  config: Config,
): Promise<void> {
  const totalToDelete = countGitItemsToDelete(toDelete)

  if (totalToDelete === 0) {
    console.log("\n Cleanup completed.")
    return
  }

  console.log(`\n Total releases/tags to delete: ${totalToDelete}`)

  const { confirm } = await inquirer.prompt<{ confirm: boolean }>([
    {
      type: "confirm",
      name: "confirm",
      message: " Are you sure you want to delete the selected releases/tags?",
      default: false,
    },
  ])

  if (!confirm) {
    console.log(" Operation cancelled")
    return
  }

  console.log("\n Starting cleanup...\n")

  const operations: Array<Promise<void>> = []

  if (
    toDelete.github &&
    (toDelete.github.releases.length > 0 || toDelete.github.tags.length > 0)
  ) {
    operations.push(
      deleteGithubItems(apis.githubApi, config, toDelete.github).catch(
        (error: unknown) => {
          console.error(" GitHub Error:", errorMessage(error))
        },
      ),
    )
  }

  if (
    toDelete.gitlab &&
    (toDelete.gitlab.releases.length > 0 || toDelete.gitlab.tags.length > 0)
  ) {
    operations.push(
      deleteGitlabItems(apis.gitlabApi, config, toDelete.gitlab).catch(
        (error: unknown) => {
          console.error(" GitLab Error:", errorMessage(error))
        },
      ),
    )
  }

  await Promise.all(operations)
  console.log("\n Cleanup completed successfully!")
}

/** Main cleanup orchestration function */
export async function cleanup(): Promise<void> {
  try {
    console.log(" Welcome to Release Cleanup Tool!\n")

    const { whatToDelete, platforms } = await promptScopeAndPlatforms()
    const anyPlatformSelected =
      platforms.github ||
      platforms.gitlab ||
      platforms.ghcr ||
      platforms.gitlabRegistry ||
      platforms.dockerHub

    if (!anyPlatformSelected) {
      console.log(" No platforms selected. Exiting...")
      return
    }

    printConfigSummary(whatToDelete, platforms)

    const config = await getConfig(platforms)
    const apis = createApis(config)

    console.log(" Fetching items...\n")
    const items = await fetchSelectedItems(apis, config, platforms)
    const toDelete = await selectGitItemsToDelete(
      items,
      whatToDelete,
      platforms,
    )

    if (items.docker && whatToDelete.deleteContainers) {
      await handleContainerCleanup(items.docker, apis, config)
    }

    await confirmAndDeleteGitItems(toDelete, apis, config)
  } catch (error) {
    console.error("\n Error:", errorMessage(error))
    process.exit(1)
  }
}
