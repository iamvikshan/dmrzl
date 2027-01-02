import inquirer from "inquirer"

import { deleteDockerImages, fetchDockerImageVersions } from "../api"
import type {
  APIs,
  Config,
  DockerImageVersion,
  GroupedVersionSelection,
  ImageGroup,
} from "../types"

/** Format version display name with tag/digest and localized date */
function formatVersionChoice(version: DockerImageVersion): string {
  const digestPrefix =
    version.digest && version.digest.length > 0
      ? version.digest.substring(0, 12)
      : undefined
  const identifier =
    version.tags.length > 0
      ? version.tags.join(", ")
      : (digestPrefix ?? version.id)
  const date = version.created_at
    ? new Date(version.created_at).toLocaleDateString()
    : "unknown date"
  return `${identifier} (${date})`
}

/** Select image groups to work with */
export async function selectImageGroups(
  groups: ImageGroup[],
): Promise<ImageGroup[]> {
  if (groups.length === 0) {
    console.log(" No container images found")
    return []
  }

  const choices = groups.map((group, index) => {
    const registries: string[] = []
    if (group.registries.ghcr) registries.push("GHCR")
    if (group.registries.gitlab) registries.push("GitLab")
    if (group.registries.dockerHub) registries.push("Docker Hub")

    return {
      name: `${group.baseName} (${registries.join(", ")}) - ${group.totalVersions} total versions`,
      value: group,
      checked: index === 0,
    }
  })

  const { selected } = await inquirer.prompt<{ selected: ImageGroup[] }>([
    {
      type: "checkbox",
      name: "selected",
      message:
        " Select image groups to clean up (space to select, enter to confirm):",
      choices,
      pageSize: 15,
    },
  ])

  return selected
}

async function promptRegistryVersions(
  label: string,
  baseName: string,
  versions: DockerImageVersion[],
): Promise<DockerImageVersion[]> {
  if (versions.length === 0) return []

  const versionChoices = versions.map((version) => ({
    name: formatVersionChoice(version),
    value: version,
  }))

  const { selectedVersions } = await inquirer.prompt<{
    selectedVersions: DockerImageVersion[]
  }>([
    {
      type: "checkbox",
      name: "selectedVersions",
      message: ` [${label}] Select versions of "${baseName}" to delete:`,
      choices: versionChoices,
      pageSize: 15,
    },
  ])

  return selectedVersions
}

/** Select versions for an image group across all registries */
export async function selectVersionsForGroup(
  group: ImageGroup,
  apis: APIs,
  config: Config,
): Promise<GroupedVersionSelection> {
  console.log(`\n Working on: ${group.baseName}`)

  const selection: GroupedVersionSelection = {
    baseName: group.baseName,
    ghcr: [],
    gitlab: [],
    dockerHub: [],
  }

  if (group.registries.ghcr) {
    console.log(`\n Fetching GHCR versions...`)
    const versions = await fetchDockerImageVersions(
      apis,
      config,
      "ghcr",
      group.registries.ghcr,
    )
    selection.ghcr = await promptRegistryVersions(
      "GHCR",
      group.baseName,
      versions,
    )
  }

  if (group.registries.gitlab) {
    console.log(`\n Fetching GitLab Registry versions...`)
    const versions = await fetchDockerImageVersions(
      apis,
      config,
      "gitlab",
      group.registries.gitlab,
    )
    selection.gitlab = await promptRegistryVersions(
      "GitLab",
      group.baseName,
      versions,
    )
  }

  if (group.registries.dockerHub) {
    console.log(`\n Fetching Docker Hub versions...`)
    const versions = await fetchDockerImageVersions(
      apis,
      config,
      "dockerhub",
      group.registries.dockerHub,
    )
    selection.dockerHub = await promptRegistryVersions(
      "Docker Hub",
      group.baseName,
      versions,
    )
  }

  return selection
}

/** Confirm and delete one image group */
export async function confirmAndDeleteGroup(
  selection: GroupedVersionSelection,
  apis: APIs,
  config: Config,
): Promise<void> {
  const totalVersions =
    selection.ghcr.length + selection.gitlab.length + selection.dockerHub.length

  if (totalVersions === 0) {
    console.log(
      `\n No versions selected for "${selection.baseName}". Skipping...`,
    )
    return
  }

  console.log(`\n Summary for "${selection.baseName}":`)
  if (selection.ghcr.length > 0) {
    console.log(` - GHCR: ${selection.ghcr.length} versions`)
  }
  if (selection.gitlab.length > 0) {
    console.log(` - GitLab: ${selection.gitlab.length} versions`)
  }
  if (selection.dockerHub.length > 0) {
    console.log(` - Docker Hub: ${selection.dockerHub.length} versions`)
  }

  const { confirm } = await inquirer.prompt<{ confirm: boolean }>([
    {
      type: "confirm",
      name: "confirm",
      message: ` Delete ${totalVersions} total versions of "${selection.baseName}"?`,
      default: false,
    },
  ])

  if (!confirm) {
    console.log(` Skipped "${selection.baseName}"`)
    return
  }

  await deleteDockerImages(apis, config, {
    ghcr: selection.ghcr,
    gitlab: selection.gitlab,
    dockerHub: selection.dockerHub,
  })

  console.log(` Deleted versions of "${selection.baseName}"`)
}
