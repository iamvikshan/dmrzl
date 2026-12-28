import inquirer from "inquirer"

import type {
  GitHubRelease,
  GitHubTag,
  GitLabRelease,
  GitLabTag,
} from "../types"

function formatItemChoice(
  item: GitHubRelease | GitHubTag | GitLabRelease | GitLabTag,
  type: "releases" | "tags",
): string {
  if (type === "releases" && "tag_name" in item) {
    const title = item.name && item.name.length > 0 ? item.name : "No title"
    return `${item.tag_name} - ${title}`
  }
  return item.name ?? ""
}

/** Step 3: Select specific releases or tags to delete */
export async function selectItems<
  T extends GitHubRelease | GitHubTag | GitLabRelease | GitLabTag,
>(items: T[], type: "releases" | "tags", platform: string): Promise<T[]> {
  if (items.length === 0) {
    console.log(` No ${type} found on ${platform}`)
    return []
  }

  const choices = items.map((item) => ({
    name: formatItemChoice(item, type),
    value: item,
  }))

  const { selected } = await inquirer.prompt<{ selected: T[] }>([
    {
      type: "checkbox",
      name: "selected",
      message: ` Select ${platform} ${type} to delete (space to select, enter to confirm):`,
      choices,
      pageSize: 15,
    },
  ])

  if (selected.length === 0) {
    console.log(` No ${type} selected from ${platform}. Skipping...`)
    return []
  }

  return selected
}
