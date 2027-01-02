/**
 * Zero-dep logger supporting GitHub Actions workflow commands and plain CLI
 * output.
 */

export type ScopedLogger = {
  info(message: string): void
  debug(message: string): void
  warning(message: string): void
  error(message: string): void
  maskSecret(secret: string): void
  group<T>(title: string, fn: () => Promise<T> | T): Promise<T>
}

function isGitHubActions(env: Record<string, string | undefined>): boolean {
  return env.GITHUB_ACTIONS === "true"
}

function isDebugEnabled(env: Record<string, string | undefined>): boolean {
  return (
    env.ACTIONS_STEP_DEBUG === "true" ||
    env.RUNNER_DEBUG === "1" ||
    env.RDNT_DEBUG === "1"
  )
}

function escapePlainLine(value: string): string {
  return value
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A")
    .replaceAll("##[", "##\\[")
}

function escapeCommandValue(value: string): string {
  return value
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A")
}

export function createLogger(
  scope: string,
  env: Record<string, string | undefined> = process.env,
): ScopedLogger {
  const prefix = `[${scope}]`
  const gha = isGitHubActions(env)
  const debugOn = isDebugEnabled(env)

  return {
    info(message: string) {
      if (gha) {
        console.info(escapePlainLine(`${prefix} ${message}`))
      } else {
        console.info(`${prefix} ${message}`)
      }
    },
    debug(message: string) {
      if (!debugOn) return
      if (gha) {
        console.info(`::debug::${escapeCommandValue(`${prefix} ${message}`)}`)
      } else {
        console.info(`${prefix} [debug] ${message}`)
      }
    },
    warning(message: string) {
      if (gha) {
        console.info(`::warning::${escapeCommandValue(`${prefix} ${message}`)}`)
      } else {
        console.warn(`${prefix} warning: ${message}`)
      }
    },
    error(message: string) {
      if (gha) {
        console.info(`::error::${escapeCommandValue(`${prefix} ${message}`)}`)
      } else {
        console.error(`${prefix} error: ${message}`)
      }
    },
    maskSecret(secret: string) {
      if (!secret || !gha) return
      console.info(`::add-mask::${escapeCommandValue(secret)}`)
    },
    async group<T>(title: string, fn: () => Promise<T> | T): Promise<T> {
      if (gha) {
        console.info(`::group::${escapeCommandValue(`${prefix} ${title}`)}`)
      }
      try {
        return await fn()
      } finally {
        if (gha) console.info("::endgroup::")
      }
    },
  }
}
