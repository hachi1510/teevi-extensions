import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { HTMLFetchError } from "@hachi/html-scraper"
import { VixcloudError } from "@hachi/vixcloud-scraper"
import type { TeeviRuntime } from "@teeviapp/core"
import {
  resetApiUrlCache,
  TELEGRAPH_API_URL,
  TELEGRAPH_HTML_URL,
} from "./api-url"
import {
  classifyError,
  type ErrorLanguage,
  getUserFacingErrorMessage,
  resolveErrorLanguage,
  type StreamingCommunityErrorCode,
  type StreamingCommunityOperation,
} from "./errors"
import extension from "./index"

const ALL_CODES: StreamingCommunityErrorCode[] = [
  "ADDRESS_SOURCE_UNREACHABLE",
  "ADDRESS_SOURCE_UNAVAILABLE",
  "ADDRESS_NOT_FOUND",
  "SITE_UNREACHABLE",
  "SITE_TIMEOUT",
  "SITE_ISP_BLOCKED",
  "SITE_ACCESS_BLOCKED",
  "RATE_LIMITED",
  "SITE_MAINTENANCE",
  "SITE_UNAVAILABLE",
  "CONTENT_NOT_FOUND",
  "SITE_DATA_UNEXPECTED",
  "INVALID_MEDIA_ID",
  "VIDEO_SOURCE_MISSING",
  "VIDEO_SOURCE_INVALID",
  "VIDEO_HOST_UNREACHABLE",
  "VIDEO_HOST_TIMEOUT",
  "VIDEO_ACCESS_BLOCKED",
  "VIDEO_HOST_UNAVAILABLE",
  "VIDEO_REMOVED",
  "VIDEO_STREAM_NOT_FOUND",
  "VIDEO_AUTHORIZATION_FAILED",
  "UNKNOWN",
]

const ALL_OPERATIONS: StreamingCommunityOperation[] = [
  "search",
  "show",
  "episodes",
  "video",
]

const ALL_LANGUAGES: ErrorLanguage[] = ["it", "en"]

const FORBIDDEN_JARGON_REGEX =
  /\b(?:http|https|403|404|410|429|500|502|503|504|api|url|json|html|dom|iframe|vixcloud|telegraph|playlist|token|dns|cdn|server|host|endpoint|parse|fetch|typeerror|syntaxerror|embed|stream)\b/i

const SC_ORIGIN = "https://streamingcommunity.example"
const originalFetch = globalThis.fetch
const originalTeevi = (globalThis as { Teevi?: TeeviRuntime }).Teevi

function setTeeviLanguage(language?: string) {
  ;(globalThis as { Teevi?: TeeviRuntime }).Teevi = {
    language,
    getInputValueById: () => undefined,
    getSession: async () => null,
    setSession: async () => {},
    clearSession: async () => {},
  }
}

function stubFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  globalThis.fetch = impl as unknown as typeof fetch
}

function createTelegraphSuccess(): Response {
  return new Response(
    JSON.stringify({
      ok: true,
      result: {
        content: [
          {
            tag: "p",
            children: [
              {
                tag: "a",
                attrs: { href: `${SC_ORIGIN}/` },
                children: [`${SC_ORIGIN}/`],
              },
            ],
          },
        ],
      },
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  )
}

function htmlResponse(
  body: string,
  status = 200,
  statusText = "OK",
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    statusText,
    headers: { "Content-Type": "text/html", ...headers },
  })
}

let consoleErrorSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  resetApiUrlCache()
  setTeeviLanguage("it")
  consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  globalThis.fetch = originalFetch
  ;(globalThis as { Teevi?: TeeviRuntime }).Teevi = originalTeevi
  consoleErrorSpy.mockRestore()
})

describe("resolveErrorLanguage", () => {
  it("resolves Italian for missing, empty, or it-* tags and English otherwise", () => {
    expect(resolveErrorLanguage("it")).toBe("it")
    expect(resolveErrorLanguage("it-IT")).toBe("it")
    expect(resolveErrorLanguage("IT-ch")).toBe("it")
    expect(resolveErrorLanguage("")).toBe("it")
    expect(resolveErrorLanguage("en")).toBe("en")
    expect(resolveErrorLanguage("en-US")).toBe("en")
    expect(resolveErrorLanguage("fr")).toBe("en")

    ;(globalThis as { Teevi?: TeeviRuntime }).Teevi = undefined
    expect(resolveErrorLanguage()).toBe("it")
  })
})

describe("getUserFacingErrorMessage", () => {
  it("returns concise, jargon-free messages for every code, operation, and language", () => {
    for (const language of ALL_LANGUAGES) {
      for (const operation of ALL_OPERATIONS) {
        const seen = new Set<string>()
        for (const code of ALL_CODES) {
          const message = getUserFacingErrorMessage(code, operation, language)
          expect(message.length).toBeGreaterThan(0)
          expect(message.length).toBeLessThanOrEqual(95)
          expect(message).not.toMatch(FORBIDDEN_JARGON_REGEX)
          expect(seen.has(message)).toBe(false)
          seen.add(message)
        }
      }
    }
  })
})

describe("extension end-to-end user-facing errors", () => {
  async function expectExtensionError(
    fn: () => Promise<unknown>,
    expectedMessage: string,
    expectedLogTag: string,
  ) {
    let caught: unknown
    try {
      await fn()
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    const err = caught as Error
    expect(err.message).toBe(expectedMessage)
    expect(err.message).not.toMatch(FORBIDDEN_JARGON_REGEX)
    expect(consoleErrorSpy).toHaveBeenCalled()
    expect(consoleErrorSpy.mock.calls[0]?.length).toBe(1)
    expect(typeof consoleErrorSpy.mock.calls[0]?.[0]).toBe("string")
    expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain(expectedLogTag)
  }

  it("handles Telegraph address resolution failures (unreachable, unavailable, not found)", async () => {
    // Unreachable
    stubFetch(async () => {
      throw new TypeError("Failed to fetch")
    })
    await expectExtensionError(
      () => extension.fetchShowsByQuery("matrix"),
      getUserFacingErrorMessage("ADDRESS_SOURCE_UNREACHABLE", "search", "it"),
      "[search][ADDRESS_SOURCE_UNREACHABLE]",
    )

    // Unavailable (English check)
    resetApiUrlCache()
    consoleErrorSpy.mockClear()
    setTeeviLanguage("en-US")
    stubFetch(async (input) => {
      const status = input.toString() === TELEGRAPH_API_URL ? 500 : 503
      return new Response("down", { status })
    })
    await expectExtensionError(
      () => extension.fetchShowsByQuery("matrix"),
      getUserFacingErrorMessage("ADDRESS_SOURCE_UNAVAILABLE", "search", "en"),
      "[search][ADDRESS_SOURCE_UNAVAILABLE]",
    )

    // Not found
    resetApiUrlCache()
    consoleErrorSpy.mockClear()
    setTeeviLanguage("it")
    stubFetch(async (input) => {
      if (input.toString() === TELEGRAPH_API_URL) {
        return new Response(JSON.stringify({ ok: true, result: { content: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      }
      if (input.toString() === TELEGRAPH_HTML_URL) {
        return htmlResponse("<article><p>Empty</p></article>")
      }
      return htmlResponse("")
    })
    await expectExtensionError(
      () => extension.fetchShowsByQuery("matrix"),
      getUserFacingErrorMessage("ADDRESS_NOT_FOUND", "search", "it"),
      "[search][ADDRESS_NOT_FOUND]",
    )
  })

  it("handles StreamingCommunity network, timeout, HTTP, and HTML issue errors", async () => {
    const cases: Array<{
      name: string
      respond: () => Promise<Response>
      op: StreamingCommunityOperation
      run: () => Promise<unknown>
      code: StreamingCommunityErrorCode
    }> = [
      {
        name: "network error",
        respond: async () => {
          throw new TypeError("Failed to fetch")
        },
        op: "search",
        run: () => extension.fetchShowsByQuery("dune"),
        code: "SITE_UNREACHABLE",
      },
      {
        name: "timeout",
        respond: async () => {
          const e = new Error("Aborted")
          e.name = "TimeoutError"
          throw e
        },
        op: "show",
        run: () => extension.fetchShow("1-dune"),
        code: "SITE_TIMEOUT",
      },
      {
        name: "HTTP 403",
        respond: async () => htmlResponse("Forbidden", 403, "Forbidden"),
        op: "search",
        run: () => extension.fetchShowsByQuery("dune"),
        code: "SITE_ACCESS_BLOCKED",
      },
      {
        name: "Cloudflare 200",
        respond: async () =>
          htmlResponse(
            "<html><head><title>Just a moment...</title></head><body></body></html>",
          ),
        op: "show",
        run: () => extension.fetchShow("1-dune"),
        code: "SITE_ACCESS_BLOCKED",
      },
      {
        name: "AGCOM ISP block 200",
        respond: async () =>
          htmlResponse(
            "<html><head><title>Avviso</title></head><body>Sito bloccato ai sensi della delibera AGCOM</body></html>",
          ),
        op: "search",
        run: () => extension.fetchShowsByQuery("dune"),
        code: "SITE_ISP_BLOCKED",
      },
      {
        name: "maintenance 200",
        respond: async () =>
          htmlResponse(
            "<html><head><title>Manutenzione</title></head><body><h1>Stiamo tornando</h1></body></html>",
          ),
        op: "show",
        run: () => extension.fetchShow("1-dune"),
        code: "SITE_MAINTENANCE",
      },
      {
        name: "HTTP 429",
        respond: async () => htmlResponse("Too Many Requests", 429),
        op: "search",
        run: () => extension.fetchShowsByQuery("dune"),
        code: "RATE_LIMITED",
      },
      {
        name: "HTTP 404",
        respond: async () => htmlResponse("Not Found", 404, "Not Found"),
        op: "show",
        run: () => extension.fetchShow("999-missing"),
        code: "CONTENT_NOT_FOUND",
      },
      {
        name: "HTTP 503",
        respond: async () => htmlResponse("Unavailable", 503),
        op: "episodes",
        run: () => extension.fetchEpisodes("1-dune", 1),
        code: "SITE_UNAVAILABLE",
      },
      {
        name: "unexpected HTML",
        respond: async () =>
          htmlResponse("<html><body>Unexpected page</body></html>"),
        op: "show",
        run: () => extension.fetchShow("1-dune"),
        code: "SITE_DATA_UNEXPECTED",
      },
    ]

    for (const testCase of cases) {
      resetApiUrlCache()
      consoleErrorSpy.mockClear()
      stubFetch(async (input) => {
        if (input.toString() === TELEGRAPH_API_URL) {
          return createTelegraphSuccess()
        }
        return testCase.respond()
      })

      await expectExtensionError(
        testCase.run,
        getUserFacingErrorMessage(testCase.code, testCase.op, "it"),
        `[${testCase.op}][${testCase.code}]`,
      )
    }
  })

  it("handles video pipeline errors without SC HTML", async () => {
    // Invalid media ID
    await expectExtensionError(
      () => extension.fetchVideoAssets("   "),
      getUserFacingErrorMessage("INVALID_MEDIA_ID", "video", "it"),
      "[video][INVALID_MEDIA_ID]",
    )

    const cases: Array<{
      name: string
      scResponse: () => Promise<Response>
      code: StreamingCommunityErrorCode
    }> = [
      {
        name: "SC 404",
        scResponse: async () => htmlResponse("Not Found", 404, "Not Found"),
        code: "CONTENT_NOT_FOUND",
      },
      {
        name: "missing video source",
        scResponse: async () => htmlResponse("<html><body>No video</body></html>"),
        code: "VIDEO_SOURCE_MISSING",
      },
    ]

    for (const testCase of cases) {
      resetApiUrlCache()
      consoleErrorSpy.mockClear()
      stubFetch(async (input) => {
        const url = input.toString()
        if (url === TELEGRAPH_API_URL) {
          return createTelegraphSuccess()
        }
        return testCase.scResponse()
      })

      await expectExtensionError(
        () => extension.fetchVideoAssets("123-movie"),
        getUserFacingErrorMessage(testCase.code, "video", "it"),
        `[video][${testCase.code}]`,
      )
    }
  })

  it("works with minimal JSC fetch shims and URLSession timeouts", async () => {
    resetApiUrlCache()
    consoleErrorSpy.mockClear()
    stubFetch(async (input) => {
      if (input.toString() === TELEGRAPH_API_URL) {
        return createTelegraphSuccess()
      }
      throw new Error("The request timed out.")
    })

    await expectExtensionError(
      () => extension.fetchShow("1-dune"),
      getUserFacingErrorMessage("SITE_TIMEOUT", "show", "it"),
      "[show][SITE_TIMEOUT]",
    )

    resetApiUrlCache()
    consoleErrorSpy.mockClear()
    stubFetch(async (input) => {
      if (input.toString() === TELEGRAPH_API_URL) {
        return createTelegraphSuccess()
      }
      return {
        ok: false,
        status: 503,
        statusText: undefined,
        headers: undefined,
        text: () => "<html><title>Just a moment...</title></html>",
      } as unknown as Response
    })

    await expectExtensionError(
      () => extension.fetchShow("1-dune"),
      getUserFacingErrorMessage("SITE_ACCESS_BLOCKED", "show", "it"),
      "[show][SITE_ACCESS_BLOCKED]",
    )
  })
})

describe("classifyError", () => {
  it("maps VixcloudError codes and wrapped HTMLFetchError causes distinctly", () => {
    const syntheticUrl = "https://video.example/embed/1"

    expect(
      classifyError(new VixcloudError("INVALID_EMBED_URL", "invalid")),
    ).toBe("VIDEO_SOURCE_INVALID")
    expect(
      classifyError(new VixcloudError("ACCESS_BLOCKED", "blocked")),
    ).toBe("VIDEO_ACCESS_BLOCKED")
    expect(
      classifyError(new VixcloudError("PLAYLIST_NOT_FOUND", "missing")),
    ).toBe("VIDEO_STREAM_NOT_FOUND")
    expect(
      classifyError(new VixcloudError("PLAYLIST_TOKEN_NOT_FOUND", "no token")),
    ).toBe("VIDEO_AUTHORIZATION_FAILED")

    const fetchCases: Array<{
      cause: HTMLFetchError
      expected: StreamingCommunityErrorCode
    }> = [
      {
        cause: new HTMLFetchError("network", {
          kind: "network",
          url: syntheticUrl,
        }),
        expected: "VIDEO_HOST_UNREACHABLE",
      },
      {
        cause: new HTMLFetchError("timeout", {
          kind: "timeout",
          url: syntheticUrl,
        }),
        expected: "VIDEO_HOST_TIMEOUT",
      },
      {
        cause: new HTMLFetchError("forbidden", {
          kind: "http",
          url: syntheticUrl,
          status: 403,
        }),
        expected: "VIDEO_ACCESS_BLOCKED",
      },
      {
        cause: new HTMLFetchError("rate limited", {
          kind: "http",
          url: syntheticUrl,
          status: 429,
        }),
        expected: "RATE_LIMITED",
      },
      {
        cause: new HTMLFetchError("not found", {
          kind: "http",
          url: syntheticUrl,
          status: 404,
        }),
        expected: "VIDEO_REMOVED",
      },
      {
        cause: new HTMLFetchError("unavailable", {
          kind: "http",
          url: syntheticUrl,
          status: 503,
        }),
        expected: "VIDEO_HOST_UNAVAILABLE",
      },
    ]

    for (const { cause, expected } of fetchCases) {
      expect(
        classifyError(new VixcloudError("FETCH_FAILED", "failed", cause)),
      ).toBe(expected)
    }
  })
})
