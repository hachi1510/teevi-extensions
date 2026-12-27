import { afterEach, describe, expect, it } from "bun:test"
import {
  fetchHTMLDocument,
  HTMLFetchError,
  isBotProtectionHtml,
} from "./index"

const originalFetch = globalThis.fetch

function stubFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
) {
  globalThis.fetch = impl as unknown as typeof fetch
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("isBotProtectionHtml", () => {
  it("detects Cloudflare and anti-bot challenge markers", () => {
    expect(
      isBotProtectionHtml(
        "<html><head><title>Just a moment...</title></head><body></body></html>"
      )
    ).toBe(true)
    expect(
      isBotProtectionHtml(
        '<html><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>'
      )
    ).toBe(true)
    expect(
      isBotProtectionHtml(
        "<html><div id='cf-browser-verification'>Checking</div></html>"
      )
    ).toBe(true)
    expect(
      isBotProtectionHtml("<html><script>window.cf_chl_opt = {};</script></html>")
    ).toBe(true)
    expect(
      isBotProtectionHtml(
        "<html><head><title>Attention Required! | Cloudflare</title></head></html>"
      )
    ).toBe(true)
    expect(
      isBotProtectionHtml(
        "<html><body>Checking your browser before accessing example.com</body></html>"
      )
    ).toBe(true)
  })

  it("returns false for regular pages", () => {
    expect(
      isBotProtectionHtml(
        "<html><head><title>Catalog</title></head><body><div id='app'></div></body></html>"
      )
    ).toBe(false)
    expect(
      isBotProtectionHtml(
        "<html><head><title>Attention Required</title></head><body>Account update</body></html>"
      )
    ).toBe(false)
  })
})

describe("fetchHTMLDocument", () => {
  it("loads HTML into Cheerio on HTTP 200", async () => {
    stubFetch(async () => {
      return new Response("<html><body><h1>Hello</h1></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      })
    })

    const $ = await fetchHTMLDocument("https://example.com/")
    expect($("h1").text()).toBe("Hello")
  })

  it("throws HTMLFetchError with kind http on 404 and 500", async () => {
    stubFetch(async () => {
      return new Response("Not Found", {
        status: 404,
        statusText: "Not Found",
      })
    })

    let caught404: unknown
    try {
      await fetchHTMLDocument("https://example.com/missing")
    } catch (error) {
      caught404 = error
    }

    expect(caught404).toBeInstanceOf(HTMLFetchError)
    const err404 = caught404 as HTMLFetchError
    expect(err404.kind).toBe("http")
    expect(err404.status).toBe(404)
    expect(err404.statusText).toBe("Not Found")
    expect(err404.isBotProtection).toBe(false)
    expect(err404.message).toBe(
      "Failed to fetch HTML from https://example.com/missing: 404 Not Found"
    )

    stubFetch(async () => {
      return new Response("Server Error", {
        status: 500,
        statusText: "Internal Server Error",
      })
    })

    let caught500: unknown
    try {
      await fetchHTMLDocument("https://example.com/error")
    } catch (error) {
      caught500 = error
    }

    expect(caught500).toBeInstanceOf(HTMLFetchError)
    const err500 = caught500 as HTMLFetchError
    expect(err500.kind).toBe("http")
    expect(err500.status).toBe(500)
    expect(err500.isBotProtection).toBe(false)
  })

  it("sets isBotProtection on cf-mitigated header and challenge HTML", async () => {
    stubFetch(async () => {
      return new Response("Blocked", {
        status: 403,
        statusText: "Forbidden",
        headers: { "cf-mitigated": "challenge" },
      })
    })

    let caught403: unknown
    try {
      await fetchHTMLDocument("https://example.com/protected")
    } catch (error) {
      caught403 = error
    }

    expect(caught403).toBeInstanceOf(HTMLFetchError)
    expect((caught403 as HTMLFetchError).isBotProtection).toBe(true)
    expect((caught403 as HTMLFetchError).status).toBe(403)

    stubFetch(async () => {
      return new Response(
        "<html><head><title>Just a moment...</title></head></html>",
        {
          status: 503,
          statusText: "Service Unavailable",
        }
      )
    })

    let caught503: unknown
    try {
      await fetchHTMLDocument("https://example.com/challenge")
    } catch (error) {
      caught503 = error
    }

    expect(caught503).toBeInstanceOf(HTMLFetchError)
    expect((caught503 as HTMLFetchError).isBotProtection).toBe(true)
    expect((caught503 as HTMLFetchError).status).toBe(503)
  })

  it("throws HTMLFetchError with kind network on fetch TypeError", async () => {
    const networkErr = new TypeError("Failed to fetch")
    stubFetch(async () => {
      throw networkErr
    })

    let caught: unknown
    try {
      await fetchHTMLDocument("https://example.com/offline")
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(HTMLFetchError)
    const err = caught as HTMLFetchError
    expect(err.kind).toBe("network")
    expect(err.status).toBeUndefined()
    expect(err.isBotProtection).toBe(false)
    expect(err.cause).toBe(networkErr)
  })

  it("throws HTMLFetchError with kind timeout on AbortError and TimeoutError", async () => {
    for (const name of ["AbortError", "TimeoutError"]) {
      const timeoutErr = new Error("Request timed out")
      timeoutErr.name = name
      stubFetch(async () => {
        throw timeoutErr
      })

      let caught: unknown
      try {
        await fetchHTMLDocument("https://example.com/slow")
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(HTMLFetchError)
      const err = caught as HTMLFetchError
      expect(err.kind).toBe("timeout")
      expect(err.cause).toBe(timeoutErr)
    }
  })

  it("handles minimal JSC fetch shims without headers, statusText, or Promise text()", async () => {
    stubFetch(async () => {
      return {
        ok: false,
        status: 503,
        statusText: undefined,
        headers: undefined,
        text: () => "<html><title>Just a moment...</title></html>",
      } as unknown as Response
    })

    let caught503: unknown
    try {
      await fetchHTMLDocument("https://example.com/jsc-challenge")
    } catch (error) {
      caught503 = error
    }

    expect(caught503).toBeInstanceOf(HTMLFetchError)
    const err503 = caught503 as HTMLFetchError
    expect(err503.isBotProtection).toBe(true)
    expect(err503.message).toBe(
      "Failed to fetch HTML from https://example.com/jsc-challenge: 503"
    )
    expect(err503.message).not.toContain("undefined")

    stubFetch(async () => {
      return {
        ok: false,
        status: 403,
        statusText: "Forbidden",
        headers: { "CF-Mitigated": "challenge" },
        text: () => "",
      } as unknown as Response
    })

    let caught403: unknown
    try {
      await fetchHTMLDocument("https://example.com/jsc-headers")
    } catch (error) {
      caught403 = error
    }

    expect(caught403).toBeInstanceOf(HTMLFetchError)
    expect((caught403 as HTMLFetchError).isBotProtection).toBe(true)
  })

  it("detects URLSession-style timeout errors", async () => {
    for (const message of [
      "The request timed out.",
      "NSURLErrorDomain Code=-1001",
    ]) {
      stubFetch(async () => {
        throw new Error(message)
      })

      let caught: unknown
      try {
        await fetchHTMLDocument("https://example.com/urlsession-timeout")
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(HTMLFetchError)
      expect((caught as HTMLFetchError).kind).toBe("timeout")
    }
  })

  it("wraps response.text() rejections in HTMLFetchError", async () => {
    const cases: Array<{ err: Error; kind: "network" | "timeout" }> = [
      { err: new TypeError("Stream read failed"), kind: "network" },
      { err: new Error("The request timed out."), kind: "timeout" },
    ]

    for (const testCase of cases) {
      stubFetch(async () => {
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: new Headers(),
          text: async () => {
            throw testCase.err
          },
        } as unknown as Response
      })

      let caught: unknown
      try {
        await fetchHTMLDocument("https://example.com/body-read-error")
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(HTMLFetchError)
      const err = caught as HTMLFetchError
      expect(err.kind).toBe(testCase.kind)
      expect(err.cause).toBe(testCase.err)
    }
  })
})
