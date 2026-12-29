import axios from "axios"

import type { APIs, Config, DockerImage, DockerImageVersion } from "../types"

type GhcrPackage = { id: number | string; name: string; created_at?: string }

type GhcrVersion = {
  id: number | string
  name: string
  created_at?: string
  metadata?: { container?: { tags?: string[] } }
}

type GitLabRegistryRepo = {
  id: number | string
  path?: string
  name: string
  created_at?: string
}

type GitLabRegistryTag = {
  name: string
  digest?: string
  created_at?: string
  total_size?: number
}

type DockerHubLoginResponse = { token: string }

type DockerHubRepo = { name: string; namespace: string; last_updated?: string }

type DockerHubReposResponse = { results: DockerHubRepo[] }

type DockerHubTag = {
  id: number | string
  name: string
  digest?: string
  last_updated?: string
  full_size?: number
}

type DockerHubTagsResponse = { results: DockerHubTag[] }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Create Docker registry API clients */
export function createDockerApis(config: Config, apis: APIs): APIs {
  if (config.docker.ghcrToken) {
    apis.ghcrApi = axios.create({
      baseURL: "https://api.github.com",
      headers: {
        Authorization: `token ${config.docker.ghcrToken}`,
        Accept: "application/vnd.github.package-deletes-preview+json",
      },
    })
  }

  if (config.docker.gitlabToken) {
    apis.gitlabRegistryApi = axios.create({
      baseURL: "https://gitlab.com/api/v4",
      headers: { "PRIVATE-TOKEN": config.docker.gitlabToken },
    })
  }

  if (config.docker.dockerHubToken) {
    apis.dockerHubApi = axios.create({ baseURL: "https://hub.docker.com/v2" })
  }

  return apis
}

async function fetchGhcrImages(
  apis: APIs,
  config: Config,
): Promise<DockerImage[]> {
  if (!apis.ghcrApi || !config.docker.ghcrOwner) return []
  const ghcrOwner = config.docker.ghcrOwner

  try {
    const response = await apis.ghcrApi.get<GhcrPackage[]>(
      `/users/${ghcrOwner}/packages?package_type=container&per_page=100`,
    )

    const packages: DockerImage[] = []
    for (const pkg of response.data) {
      try {
        const versionsResponse = await apis.ghcrApi.get<GhcrVersion[]>(
          `/users/${ghcrOwner}/packages/container/${encodeURIComponent(pkg.name)}/versions`,
        )
        const tags = versionsResponse.data.flatMap(
          (v) => v.metadata?.container?.tags ?? [],
        )
        const image: DockerImage = { id: pkg.id, name: pkg.name, tags }
        if (pkg.created_at !== undefined) image.created_at = pkg.created_at
        packages.push(image)
      } catch (err) {
        console.error(
          ` Error fetching versions for ${pkg.name}:`,
          errorMessage(err),
          "- Check network connectivity and GitHub API permissions.",
        )
      }
    }
    return packages
  } catch (error) {
    console.error(
      " Error fetching GHCR images:",
      errorMessage(error),
      "- Verify GitHub token has read:packages permission and owner name is correct.",
    )
    return []
  }
}

async function fetchGitLabRegistryImages(
  apis: APIs,
  config: Config,
): Promise<DockerImage[]> {
  if (!apis.gitlabRegistryApi || !config.docker.gitlabProject) return []

  try {
    const projectId = encodeURIComponent(config.docker.gitlabProject)
    const response = await apis.gitlabRegistryApi.get<GitLabRegistryRepo[]>(
      `/projects/${projectId}/registry/repositories`,
    )
    return response.data.map((repo) => {
      const image: DockerImage = {
        id: repo.id,
        name: repo.path && repo.path.length > 0 ? repo.path : repo.name,
      }
      if (repo.created_at !== undefined) image.created_at = repo.created_at
      return image
    })
  } catch (error) {
    console.error(
      " Error fetching GitLab images:",
      errorMessage(error),
      "- Verify GitLab token has api permission and project ID is correct.",
    )
    return []
  }
}

async function fetchDockerHubImages(
  apis: APIs,
  config: Config,
): Promise<DockerImage[]> {
  if (
    !apis.dockerHubApi ||
    !config.docker.dockerHubUsername ||
    !config.docker.dockerHubToken
  ) {
    return []
  }

  try {
    const authResponse = await axios.post<DockerHubLoginResponse>(
      "https://hub.docker.com/v2/users/login",
      {
        username: config.docker.dockerHubUsername,
        password: config.docker.dockerHubToken,
      },
    )

    apis.dockerHubApi.defaults.headers.Authorization = `Bearer ${authResponse.data.token}`

    const reposResponse = await apis.dockerHubApi.get<DockerHubReposResponse>(
      `/repositories/${config.docker.dockerHubUsername}/`,
    )

    return reposResponse.data.results.map((repo) => {
      const image: DockerImage = {
        name: repo.name,
        id: `${repo.namespace}/${repo.name}`,
        tags: [],
      }
      if (repo.last_updated !== undefined) image.created_at = repo.last_updated
      return image
    })
  } catch (error) {
    console.error(
      " Error fetching Docker Hub images:",
      errorMessage(error),
      "- Check Docker Hub credentials and ensure the token has repository read permissions.",
    )
    return []
  }
}

/** Fetch container images from multiple registries */
export async function fetchDockerImages(
  apis: APIs,
  config: Config,
  registries?: Array<"ghcr" | "gitlab" | "dockerhub">,
): Promise<{
  ghcr: DockerImage[]
  gitlab: DockerImage[]
  dockerHub: DockerImage[]
}> {
  const targetRegistries = registries ?? ["ghcr", "gitlab", "dockerhub"]

  const [ghcr, gitlab, dockerHub] = await Promise.all([
    targetRegistries.includes("ghcr")
      ? fetchGhcrImages(apis, config)
      : Promise.resolve([]),
    targetRegistries.includes("gitlab")
      ? fetchGitLabRegistryImages(apis, config)
      : Promise.resolve([]),
    targetRegistries.includes("dockerhub")
      ? fetchDockerHubImages(apis, config)
      : Promise.resolve([]),
  ])

  return { ghcr, gitlab, dockerHub }
}

/** Fetch versions for a specific Docker image */
export async function fetchDockerImageVersions(
  apis: APIs,
  config: Config,
  registry: "ghcr" | "gitlab" | "dockerhub",
  image: DockerImage,
): Promise<DockerImageVersion[]> {
  try {
    if (registry === "ghcr" && apis.ghcrApi && config.docker.ghcrOwner) {
      const response = await apis.ghcrApi.get<GhcrVersion[]>(
        `/users/${config.docker.ghcrOwner}/packages/container/${encodeURIComponent(image.name)}/versions`,
      )

      return response.data.map((v) => {
        const version: DockerImageVersion = {
          id: v.id,
          name: v.name,
          tags: v.metadata?.container?.tags ?? [],
          digest: v.name,
          package_name: image.name,
        }
        if (v.created_at !== undefined) version.created_at = v.created_at
        return version
      })
    }

    if (
      registry === "gitlab" &&
      apis.gitlabRegistryApi &&
      config.docker.gitlabProject
    ) {
      if (image.id === undefined) {
        console.error(
          ` Skipping GitLab image ${image.name}: missing repository id`,
        )
        return []
      }
      const repoId = image.id
      const projectId = encodeURIComponent(config.docker.gitlabProject)
      const response = await apis.gitlabRegistryApi.get<GitLabRegistryTag[]>(
        `/projects/${projectId}/registry/repositories/${repoId}/tags`,
      )

      return response.data.map((tag) => {
        const version: DockerImageVersion = {
          id: tag.name,
          name: tag.name,
          tags: [tag.name],
          package_name: image.name,
          repository_id: repoId,
        }
        if (tag.digest !== undefined) version.digest = tag.digest
        if (tag.created_at !== undefined) version.created_at = tag.created_at
        if (tag.total_size !== undefined) version.size = tag.total_size
        return version
      })
    }

    if (
      registry === "dockerhub" &&
      apis.dockerHubApi &&
      config.docker.dockerHubUsername
    ) {
      const response = await apis.dockerHubApi.get<DockerHubTagsResponse>(
        `/repositories/${config.docker.dockerHubUsername}/${image.name}/tags?page_size=100`,
      )

      return response.data.results.map((tag) => {
        const version: DockerImageVersion = {
          id: tag.id,
          name: tag.name,
          tags: [tag.name],
          package_name: image.name,
        }
        if (tag.digest !== undefined) version.digest = tag.digest
        if (tag.last_updated !== undefined)
          version.created_at = tag.last_updated
        if (tag.full_size !== undefined) version.size = tag.full_size
        return version
      })
    }
  } catch (error) {
    console.error(
      ` Error fetching versions for ${image.name}:`,
      errorMessage(error),
      "- Verify API credentials and network connectivity.",
    )
  }

  return []
}

async function deleteGhcrVersions(
  apis: APIs,
  config: Config,
  versions: DockerImageVersion[],
): Promise<void> {
  if (!apis.ghcrApi || !config.docker.ghcrOwner) return

  for (const version of versions) {
    const pkgName = version.package_name ?? ""
    try {
      await apis.ghcrApi.delete(
        `/users/${config.docker.ghcrOwner}/packages/container/${encodeURIComponent(pkgName)}/versions/${version.id}`,
      )
      const tagInfo =
        version.tags.length > 0 ? ` (${version.tags.join(", ")})` : ""
      console.log(` Deleted GHCR version: ${pkgName}${tagInfo}`)
    } catch (error) {
      console.error(
        ` Error deleting GHCR version ${pkgName}:`,
        errorMessage(error),
        "- Ensure GitHub token has delete:packages permission.",
      )
    }
  }
}

async function deleteGitLabRegistryTags(
  apis: APIs,
  config: Config,
  versions: DockerImageVersion[],
): Promise<void> {
  if (!apis.gitlabRegistryApi || !config.docker.gitlabProject) return
  const projectId = encodeURIComponent(config.docker.gitlabProject)

  for (const version of versions) {
    const pkgName = version.package_name ?? ""
    const tagName = version.name ?? ""
    if (!version.repository_id) {
      console.error(
        ` Skipping GitLab tag ${pkgName}:${tagName}: missing repository_id`,
      )
      continue
    }
    try {
      await apis.gitlabRegistryApi.delete(
        `/projects/${projectId}/registry/repositories/${version.repository_id}/tags/${tagName}`,
      )
      console.log(` Deleted GitLab Registry tag: ${pkgName}:${tagName}`)
    } catch (error) {
      console.error(
        ` Error deleting GitLab tag ${pkgName}:${tagName}:`,
        errorMessage(error),
        "- Verify GitLab token has api permission and repository access.",
      )
    }
  }
}

async function deleteDockerHubTags(
  apis: APIs,
  config: Config,
  versions: DockerImageVersion[],
): Promise<void> {
  if (
    !apis.dockerHubApi ||
    !config.docker.dockerHubUsername ||
    !config.docker.dockerHubToken
  ) {
    return
  }

  try {
    const authResponse = await axios.post<DockerHubLoginResponse>(
      "https://hub.docker.com/v2/users/login",
      {
        username: config.docker.dockerHubUsername,
        password: config.docker.dockerHubToken,
      },
    )

    apis.dockerHubApi.defaults.headers.Authorization = `Bearer ${authResponse.data.token}`

    for (const version of versions) {
      const pkgName = version.package_name ?? ""
      const tagName = version.name ?? ""
      try {
        await apis.dockerHubApi.delete(
          `/repositories/${config.docker.dockerHubUsername}/${pkgName}/tags/${tagName}/`,
        )
        console.log(` Deleted Docker Hub tag: ${pkgName}:${tagName}`)
      } catch (error) {
        console.error(
          ` Error deleting Docker Hub tag ${pkgName}:${tagName}:`,
          errorMessage(error),
          "- Confirm Docker Hub token has write permissions for the repository.",
        )
      }
    }
  } catch (error) {
    console.error(
      " Error authenticating with Docker Hub:",
      errorMessage(error),
      "- Verify Docker Hub username and token are correct.",
    )
  }
}

/** Delete Docker image versions across registries */
export async function deleteDockerImages(
  apis: APIs,
  config: Config,
  items: {
    ghcr?: DockerImageVersion[]
    gitlab?: DockerImageVersion[]
    dockerHub?: DockerImageVersion[]
  },
): Promise<void> {
  if (items.ghcr) {
    await deleteGhcrVersions(apis, config, items.ghcr)
  }
  if (items.gitlab) {
    await deleteGitLabRegistryTags(apis, config, items.gitlab)
  }
  if (items.dockerHub) {
    await deleteDockerHubTags(apis, config, items.dockerHub)
  }
}
