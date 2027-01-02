import { homedir } from "node:os"
import { join } from "node:path"

import inquirer from "inquirer"

import type { Config, PlatformNeeds } from "../types"
import { validateRequired } from "../validation"
import { DEFAULT_RC_PATH, saveConfig } from "./saver"

export type { PlatformNeeds }

type ConfigField = {
  id: string
  key: string
  label: string
  val: string
  isSecret?: boolean
  msg: string
}

type EnvMap = Record<string, string | undefined>

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    if (value && value.length > 0) return value
  }
  return ""
}

function buildConfigFields(
  platforms: PlatformNeeds,
  mergedEnv: EnvMap,
): ConfigField[] {
  const fields: ConfigField[] = []

  if (platforms.github || platforms.ghcr) {
    fields.push(
      {
        id: "githubToken",
        key: "GH_TOKEN",
        label: "GitHub Token",
        val: mergedEnv.GH_TOKEN ?? "",
        isSecret: true,
        msg: "Enter GitHub PAT:",
      },
      {
        id: "githubOwner",
        key: "GH_OWNER",
        label: "GitHub Owner",
        val: firstNonEmpty(mergedEnv.GH_OWNER, mergedEnv.GL_OWNER),
        msg: "Enter GitHub username/org:",
      },
    )
    if (platforms.github) {
      fields.push({
        id: "githubRepo",
        key: "GH_REPO",
        label: "GitHub Repo",
        val: firstNonEmpty(mergedEnv.GH_REPO, mergedEnv.GL_REPO),
        msg: "Enter GitHub repo name:",
      })
    }
  }

  if (platforms.gitlab || platforms.gitlabRegistry) {
    fields.push(
      {
        id: "gitlabToken",
        key: "GL_TOKEN",
        label: "GitLab Token",
        val: firstNonEmpty(mergedEnv.GL_TOKEN, mergedEnv.GITLAB_TOKEN),
        isSecret: true,
        msg: "Enter GitLab PAT:",
      },
      {
        id: "gitlabOwner",
        key: "GL_OWNER",
        label: "GitLab Namespace",
        val: firstNonEmpty(mergedEnv.GL_OWNER, mergedEnv.GH_OWNER),
        msg: "Enter GitLab namespace:",
      },
    )
    if (platforms.gitlab) {
      fields.push({
        id: "gitlabRepo",
        key: "GL_REPO",
        label: "GitLab Repo",
        val: firstNonEmpty(mergedEnv.GL_REPO, mergedEnv.GH_REPO),
        msg: "Enter GitLab repo name:",
      })
    }
    if (platforms.gitlabRegistry) {
      fields.push({
        id: "gitlabProject",
        key: "GL_PROJECT",
        label: "GitLab Project ID",
        val: mergedEnv.GL_PROJECT ?? "",
        msg: "Enter GitLab project ID/path:",
      })
    }
  }

  if (platforms.dockerHub) {
    fields.push(
      {
        id: "dockerHubToken",
        key: "DOCKERHUB_TOKEN",
        label: "Docker Hub Token",
        val: mergedEnv.DOCKERHUB_TOKEN ?? "",
        isSecret: true,
        msg: "Enter Docker Hub token:",
      },
      {
        id: "dockerHubUsername",
        key: "DOCKER_HUB_USERNAME",
        label: "Docker Hub Username",
        val: mergedEnv.DOCKER_HUB_USERNAME ?? "",
        msg: "Enter Docker Hub username:",
      },
    )
  }

  return fields
}

function buildDockerConfig(
  finalVals: Record<string, string>,
  mergedEnv: EnvMap,
): Config["docker"] {
  const docker: Config["docker"] = {}
  if (finalVals.githubToken !== undefined)
    docker.ghcrToken = finalVals.githubToken
  if (finalVals.githubOwner !== undefined)
    docker.ghcrOwner = finalVals.githubOwner
  if (mergedEnv.GHCR_PACKAGE !== undefined)
    docker.ghcrPackage = mergedEnv.GHCR_PACKAGE
  if (finalVals.gitlabToken !== undefined)
    docker.gitlabToken = finalVals.gitlabToken
  if (finalVals.gitlabProject !== undefined)
    docker.gitlabProject = finalVals.gitlabProject
  if (finalVals.dockerHubToken !== undefined)
    docker.dockerHubToken = finalVals.dockerHubToken
  if (finalVals.dockerHubUsername !== undefined)
    docker.dockerHubUsername = finalVals.dockerHubUsername
  if (mergedEnv.DOCKER_HUB_REPO !== undefined)
    docker.dockerHubRepository = mergedEnv.DOCKER_HUB_REPO
  return docker
}

export async function readRcFile(
  filePath: string,
): Promise<Record<string, string>> {
  const file = Bun.file(filePath)
  if (!(await file.exists())) return {}

  const content = await file.text()
  const result: Record<string, string> = {}

  for (const line of content.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue

    const eqIdx = trimmed.indexOf("=")
    if (eqIdx === -1) continue

    const key = trimmed.slice(0, eqIdx).trim()
    let value = trimmed.slice(eqIdx + 1).trim()

    if (/^['"].*['"]$/.test(value)) {
      value = value.slice(1, -1)
    }

    result[key] = value
  }
  return result
}

export function maskSecret(val: string): string {
  if (!val) return ""
  if (val.length <= 8) return "********"
  return `${val.slice(0, 4)}********${val.slice(-4)}`
}

export async function getConfig(platforms: PlatformNeeds): Promise<Config> {
  const localEnv = await readRcFile(join(process.cwd(), ".env"))
  const atlasRc = await readRcFile(join(homedir(), ".atlasrc"))
  const rlsCleanerRc = await readRcFile(DEFAULT_RC_PATH)

  const { GITHUB_TOKEN: _ignoredGithubToken, ...mergedEnv }: EnvMap = {
    ...process.env,
    ...localEnv,
    ...atlasRc,
    ...rlsCleanerRc,
  }

  const fields = buildConfigFields(platforms, mergedEnv)
  const existingFields = fields.filter((f) => f.val.trim() !== "")
  const missingFields = fields.filter((f) => f.val.trim() === "")

  const fieldsToPrompt = missingFields.map((f) => f.id)
  let userAnswers: Record<string, string> = {}

  if (existingFields.length > 0) {
    console.log("")

    const { selectedToEdit } = await inquirer.prompt<{
      selectedToEdit: string[]
    }>([
      {
        type: "checkbox",
        name: "selectedToEdit",
        message:
          "Review configuration. Select fields to edit (Space to select, Enter to confirm all):",
        choices: existingFields.map((f) => ({
          name: `${f.label}: ${f.isSecret ? maskSecret(f.val) : f.val}`,
          value: f.id,
        })),
        pageSize: 15,
      },
    ])

    if (selectedToEdit.length > 0) {
      fieldsToPrompt.push(...selectedToEdit)
    }
  }

  if (fieldsToPrompt.length > 0) {
    console.log("")
    const questions = fields
      .filter((f) => fieldsToPrompt.includes(f.id))
      .map((f) => ({
        type: f.isSecret ? "password" : "input",
        name: f.id,
        message: f.msg,
        default: f.val || undefined,
        validate: (input: string) => validateRequired(input, f.label),
      }))

    userAnswers = await inquirer.prompt<Record<string, string>>(questions)
  }

  const finalVals = fields.reduce<Record<string, string>>((acc, f) => {
    acc[f.id] = userAnswers[f.id] ?? f.val
    return acc
  }, {})

  const finalConfig: Config = {
    github: {
      token: finalVals.githubToken ?? "",
      owner: finalVals.githubOwner ?? "",
      repo: finalVals.githubRepo ?? "",
    },
    gitlab: {
      token: finalVals.gitlabToken ?? "",
      owner: finalVals.gitlabOwner ?? "",
      repo: finalVals.gitlabRepo ?? "",
    },
    docker: buildDockerConfig(finalVals, mergedEnv),
  }

  if (Object.keys(userAnswers).length > 0) {
    console.log("\nSaving updated context to ~/.rlscleanerrc...")
    await saveConfig(userAnswers, platforms)
    console.log("Configuration updated for future runs.\n")
  }

  return finalConfig
}
