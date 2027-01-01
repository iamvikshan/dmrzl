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

  it("escapes CR, LF, and percent in GitHub Actions mode including info", () => {
    const out = captureConsole()
    const log = createLogger("rdnt", {
      GITHUB_ACTIONS: "true",
      ACTIONS_STEP_DEBUG: "true",
    })
    log.info("100%\r\n::error::spoofed")
    log.debug("dbg\nnext")
    log.warning("warn\rnext")
    log.error("err%done")
    log.maskSecret("tok\n100%")

    expect(out.info[0]).toBe("[rdnt] 100%25%0D%0A::error::spoofed")
    expect(out.info[1]).toBe("::debug::[rdnt] dbg%0Anext")
    expect(out.warn[0]).toBe("::warning::[rdnt] warn%0Dnext")
    expect(out.error[0]).toBe("::error::[rdnt] err%25done")
    expect(out.info[2]).toBe("::add-mask::tok%0A100%25")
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
