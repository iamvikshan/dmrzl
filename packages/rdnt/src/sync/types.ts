/** Shared result types for rdnt sync steps and orchestrator reports. */

export type SyncStepResult = {
  created: number
  updated: number
  deleted: number
  skipped: number
  errors: string[]
}

export function emptyStepResult(): SyncStepResult {
  return { created: 0, updated: 0, deleted: 0, skipped: 0, errors: [] }
}

export type SyncReport = {
  descriptionUpdated: boolean
  branches: SyncStepResult
  tags: SyncStepResult
  releases: SyncStepResult
  issues: SyncStepResult
  pullRequests: SyncStepResult
  comments: SyncStepResult
}
