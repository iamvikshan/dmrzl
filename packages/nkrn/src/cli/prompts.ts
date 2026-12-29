import inquirer from "inquirer"

export const BACK_OPTION = "<- Go Back"

/** Step 1: Ask what to delete */
export async function selectWhatToDelete(): Promise<
  | {
      deleteReleases: boolean
      deleteTags: boolean
      deleteContainers: boolean
      goBack: false
    }
  | { goBack: true }
> {
  const { whatToDelete } = await inquirer.prompt<{ whatToDelete: string }>([
    {
      type: "select",
      name: "whatToDelete",
      message: " What do you want to delete?",
      default: "releases",
      choices: [
        { name: "Releases only", value: "releases" },
        { name: "Tags only", value: "tags" },
        { name: "Containers only", value: "containers" },
        { name: "Releases & Tags", value: "releases-tags" },
        { name: "Everything Everywhere All at Once ", value: "everything" },
        new inquirer.Separator(),
        { name: " Exit", value: "exit" },
      ],
    },
  ])

  if (whatToDelete === "exit") {
    process.exit(0)
  }

  return {
    deleteReleases: ["releases", "releases-tags", "everything"].includes(
      whatToDelete,
    ),
    deleteTags: ["tags", "releases-tags", "everything"].includes(whatToDelete),
    deleteContainers: ["containers", "everything"].includes(whatToDelete),
    goBack: false,
  }
}

/** Step 2: Ask which platforms to use */
export async function selectPlatforms(options: {
  needGitPlatforms: boolean
  needContainerRegistries: boolean
}): Promise<
  | {
      github: boolean
      gitlab: boolean
      ghcr: boolean
      gitlabRegistry: boolean
      dockerHub: boolean
      goBack: false
    }
  | { goBack: true }
> {
  const platforms = {
    github: false,
    gitlab: false,
    ghcr: false,
    gitlabRegistry: false,
    dockerHub: false,
  }

  if (options.needGitPlatforms) {
    const { gitPlatforms } = await inquirer.prompt<{ gitPlatforms: string }>([
      {
        type: "select",
        name: "gitPlatforms",
        message: " From where do you want to delete?",
        default: "github",
        choices: [
          { name: "GitHub", value: "github" },
          { name: "GitLab", value: "gitlab" },
          { name: "Everywhere", value: "everywhere" },
          new inquirer.Separator(),
          { name: BACK_OPTION, value: "back" },
        ],
      },
    ])

    if (gitPlatforms === "back") {
      return { goBack: true }
    }

    platforms.github = ["github", "everywhere"].includes(gitPlatforms)
    platforms.gitlab = ["gitlab", "everywhere"].includes(gitPlatforms)

    if (options.needContainerRegistries && gitPlatforms === "everywhere") {
      platforms.ghcr = true
      platforms.gitlabRegistry = true
      platforms.dockerHub = true
      return { ...platforms, goBack: false as const }
    }

    if (options.needContainerRegistries && platforms.github) {
      platforms.ghcr = true
    }
  }

  if (options.needContainerRegistries) {
    const choices = []

    if (!platforms.ghcr) {
      choices.push({
        name: "GitHub Container Registry (GHCR)",
        value: "ghcr",
        checked: true,
      })
    }

    choices.push(
      { name: "GitLab Container Registry", value: "gitlab-registry" },
      { name: "Docker Hub", value: "dockerhub" },
      { name: "Everywhere", value: "all-containers" },
      new inquirer.Separator(),
      { name: BACK_OPTION, value: "back" },
    )

    const { containerRegistries } = await inquirer.prompt<{
      containerRegistries: string[]
    }>([
      {
        type: "checkbox",
        name: "containerRegistries",
        message:
          " Select container registries (space to select, enter to confirm):",
        choices,
      },
    ])

    if (containerRegistries.includes("back")) {
      return { goBack: true }
    }

    if (containerRegistries.includes("all-containers")) {
      platforms.ghcr = true
      platforms.gitlabRegistry = true
      platforms.dockerHub = true
    } else {
      if (!platforms.ghcr) {
        platforms.ghcr = containerRegistries.includes("ghcr")
      }
      platforms.gitlabRegistry = containerRegistries.includes("gitlab-registry")
      platforms.dockerHub = containerRegistries.includes("dockerhub")
    }
  }

  return { ...platforms, goBack: false as const }
}
