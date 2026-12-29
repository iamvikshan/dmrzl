import type { DockerImage, ImageGroup } from "../types"

/**
 * Extract base image name from a full registry path.
 *
 * Examples:
 *
 * - `ghcr.io/user/gitpod-bun` -> `gitpod-bun`
 * - `registry.gitlab.com/user/project/gitpod-bun` -> `gitpod-bun`
 * - `user/gitpod-bun` -> `gitpod-bun`
 * - `devcontainers/bun-node` -> `bun-node`
 */
export function extractBaseName(fullName: string): string {
  const parts = fullName.split("/")
  const last = parts.at(-1)
  return last && last.length > 0 ? last : fullName
}

function addImagesToGroupMap(
  groupMap: Map<string, ImageGroup>,
  images: DockerImage[],
  registryKey: "ghcr" | "gitlab" | "dockerHub",
): void {
  for (const image of images) {
    const baseName = extractBaseName(image.name)
    let group = groupMap.get(baseName)
    if (!group) {
      group = { baseName, registries: {}, totalVersions: 0 }
      groupMap.set(baseName, group)
    }
    group.registries[registryKey] = image
    group.totalVersions += image.tags?.length ?? 0
  }
}

/**
 * Group images by base name across all registries Images with the same base
 * name from different registries are grouped together
 */
export function groupImagesByName(dockerImages: {
  ghcr: DockerImage[]
  gitlab: DockerImage[]
  dockerHub: DockerImage[]
}): ImageGroup[] {
  const groupMap = new Map<string, ImageGroup>()

  addImagesToGroupMap(groupMap, dockerImages.ghcr, "ghcr")
  addImagesToGroupMap(groupMap, dockerImages.gitlab, "gitlab")
  addImagesToGroupMap(groupMap, dockerImages.dockerHub, "dockerHub")

  return [...groupMap.values()].sort((a, b) =>
    a.baseName.localeCompare(b.baseName),
  )
}
