import { afterEach, describe, expect, it, spyOn } from "bun:test"

import { createLogger } from "./logger"

const spies: Array<{ mockRestore(): void }> = []

function captureConsole() {
  const info: string[] = []
  const warn: string[] = []
  const error: string[] = []

  const infoSpy = spyOn(console, "info").mockImplementation(
    (...args: unknown[]) => {
      info.push(args.map(String).join(" "))
    },
  )
  const warnSpy = spyOn(console, "warn").mockImplementation(
    (...args: unknown[]) => {
      warn.push(args.map(String).join(" "))
    },
  )
  const errorSpy = spyOn(console, "error").mockImplementation(
    (...args: unknown[]) => {
      error.push(args.map(String).join(" "))
    },
  )
  spies.push(infoSpy, warnSpy, errorSpy)
  return { info, warn, error }
}

afterEach(() => {
  while (spies.length > 0) {
    spies.pop()?.mockRestore()
  }
})

describe("createLogger", () => {
  it("formats plain CLI output and gates debug behind debug env flags", () => {
    const out = captureConsole()
    const log = createLogger("rdnt", {})
    log.info("hello")
    log.debug("hidden")
    log.warning("careful")
    log.error("boom")
    log.maskSecret("secret")

    expect(out.info).toEqual(["[rdnt] hello"])
    expect(out.warn).toEqual(["[rdnt] warning: careful"])
    expect(out.error).toEqual(["[rdnt] error: boom"])

    const debugLog = createLogger("rdnt", { ACTIONS_STEP_DEBUG: "true" })
    debugLog.debug("visible")
    expect(out.info).toContain("[rdnt] [debug] visible")
  })

  it("preserves percent on GHA info, neutralizes ##[ in scope and message, and emits commands on stdout", () => {
    const out = captureConsole()
    const log = createLogger("rdnt##[bad", {
      GITHUB_ACTIONS: "true",
      ACTIONS_STEP_DEBUG: "true",
    })
    log.info(".github/sync-100%.yml\r\n::error::spoofed ##[error]injected")
    log.debug("dbg\nnext")
    log.warning("warn\rnext%100")
    log.error("err%done")
    log.maskSecret("tok\n100%")

    expect(out.info[0]).toBe(
      "[rdnt##\\[bad] .github/sync-100%.yml%0D%0A::error::spoofed ##\\[error]injected",
    )
    expect(out.info[1]).toBe("::debug::[rdnt##[bad] dbg%0Anext")
    expect(out.info[2]).toBe("::warning::[rdnt##[bad] warn%0Dnext%25100")
    expect(out.info[3]).toBe("::error::[rdnt##[bad] err%25done")
    expect(out.info[4]).toBe("::add-mask::tok%0A100%25")
    expect(out.warn).toEqual([])
    expect(out.error).toEqual([])
  })

  it("emits ::endgroup:: even when group callback rejects", async () => {
    const out = captureConsole()
    const log = createLogger("rdnt", { GITHUB_ACTIONS: "true" })

    const err = await log
      .group("sync", () => {
        throw new Error("failed")
      })
      .catch((error: unknown) => error)

    expect(err).toBeInstanceOf(Error)
    expect(out.info).toEqual(["::group::[rdnt] sync", "::endgroup::"])
  })
})
