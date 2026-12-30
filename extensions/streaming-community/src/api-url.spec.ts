import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  DEFAULT_TTL_MS,
  extractApiUrlFromHtml,
  extractApiUrlFromTelegraphContent,
  FORCE_REFRESH_COOLDOWN_MS,
  getCurrentApiURL,
  normalizeCandidateUrl,
  resetApiUrlCache,
  resolveApiURL,
  rewriteCdnUrl,
  TELEGRAPH_API_URL,
  TELEGRAPH_HTML_URL,
} from "./api-url"
import { StreamingCommunityError } from "./errors"

const originalFetch = globalThis.fetch
const originalDateNow = Date.now

function stubFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  globalThis.fetch = impl as unknown as typeof fetch
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function createHtmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html" },
  })
}

function makeTelegraphApiPayload(url: string) {
  return {
    ok: true,
    result: {
      content: [
        {
          tag: "p",
          children: [
            {
              tag: "a",
              attrs: { href: url, target: "_blank" },
              children: [url],
            },
          ],
        },
      ],
      description: `${url}\n\nExample description`,
    },
  }
}

beforeEach(() => {
  resetApiUrlCache()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  Date.now = originalDateNow
})

describe("normalizeCandidateUrl", () => {
  it("accepts matching StreamingCommunity domains and normalizes to origin/", () => {
    expect(
      normalizeCandidateUrl(
        "https://streamingcommunity.example/path?page=2",
      )?.toString(),
    ).toBe("https://streamingcommunity.example/")
    expect(
      normalizeCandidateUrl("https://www.streamingcommunity.example/path")?.toString(),
    ).toBe("https://www.streamingcommunity.example/")
    expect(
      normalizeCandidateUrl("https://streamingcommunity-sample.test/")?.toString(),
    ).toBe("https://streamingcommunity-sample.test/")
  })

  it("rejects non-https URLs", () => {
    expect(
      normalizeCandidateUrl("http://streamingcommunity.example/"),
    ).toBeUndefined()
  })

  it("rejects non-matching hosts", () => {
    expect(normalizeCandidateUrl("https://example.com/")).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://t.me/example-channel"),
    ).toBeUndefined()
    expect(normalizeCandidateUrl("https://telegra.ph/Link")).toBeUndefined()
    expect(normalizeCandidateUrl("https://1.1.1.1/")).toBeUndefined()
    expect(normalizeCandidateUrl("https://dns.google/")).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://www.cloudflare.com/"),
    ).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://cdn.streamingcommunity.example/images/a.webp"),
    ).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://streamingcommunity.evil.example/"),
    ).toBeUndefined()
  })
})

describe("extractApiUrlFromTelegraphContent", () => {
  it("returns matching streamingcommunity href and skips unrelated links", () => {
    const result = extractApiUrlFromTelegraphContent([
      {
        tag: "p",
        children: [
          {
            tag: "a",
            attrs: { href: "https://t.me/channel" },
            children: ["Telegram"],
          },
          {
            tag: "a",
            attrs: { href: "https://example.com/guide" },
            children: ["Guide"],
          },
          {
            tag: "a",
            attrs: { href: "https://streamingcommunity.example/it?foo=1" },
            children: ["Sito"],
          },
        ],
      },
    ])

    expect(result?.toString()).toBe("https://streamingcommunity.example/")
  })

  it("returns undefined when only non-matching links are present", () => {
    const result = extractApiUrlFromTelegraphContent(
      [
        {
          tag: "p",
          children: [
            {
              tag: "a",
              attrs: { href: "https://example.com/guide" },
              children: ["Guide"],
            },
            {
              tag: "a",
              attrs: { href: "https://t.me/example-channel" },
              children: ["Telegram"],
            },
          ],
        },
      ],
      "https://streamingcommunity.evil.example/",
    )

    expect(result).toBeUndefined()
  })

  it("falls back to description when content is missing", () => {
    const result = extractApiUrlFromTelegraphContent(
      undefined,
      "Nuovo link: https://streamingcommunity-alt.test/home (usa DNS 1.1.1.1)",
    )

    expect(result?.toString()).toBe("https://streamingcommunity-alt.test/")
  })
})

describe("extractApiUrlFromHtml", () => {
  it("extracts streamingcommunity link from Telegraph article HTML", () => {
    const html = `
      <html>
        <body>
          <article>
            <p><a href="https://t.me/canale">Canale</a></p>
            <p><a href="https://streamingcommunity.example/path">https://streamingcommunity.example/</a></p>
          </article>
        </body>
      </html>
    `
    expect(extractApiUrlFromHtml(html)?.toString()).toBe(
      "https://streamingcommunity.example/",
    )
  })

  it("ignores unrelated raw URLs outside article anchor hrefs", () => {
    const html = `
      <html>
        <head><meta property="og:url" content="https://www.w3.org/2000/svg" /></head>
        <body>
          <a href="https://outside.example.com/">Outside</a>
          <article>
            <p>No valid links here, only https://www.w3.org/2000/svg</p>
          </article>
        </body>
      </html>
    `
    expect(extractApiUrlFromHtml(html)).toBeUndefined()
  })
})

describe("resolveApiURL", () => {
  it("resolves from Telegraph API and caches within TTL", async () => {
    let currentTime = 1_000
    Date.now = () => currentTime
    let callCount = 0

    stubFetch(async (input) => {
      callCount++
      expect(input.toString()).toBe(TELEGRAPH_API_URL)
      return createJsonResponse(
        makeTelegraphApiPayload("https://streamingcommunity.example/"),
      )
    })

    const first = await resolveApiURL()
    expect(first.toString()).toBe("https://streamingcommunity.example/")
    expect(getCurrentApiURL()?.toString()).toBe(
      "https://streamingcommunity.example/",
    )
    expect(callCount).toBe(1)

    currentTime += DEFAULT_TTL_MS - 1
    const second = await resolveApiURL()
    expect(second.toString()).toBe("https://streamingcommunity.example/")
    expect(second).not.toBe(first)
    expect(callCount).toBe(1)

    currentTime += 1
    const third = await resolveApiURL()
    expect(third.toString()).toBe("https://streamingcommunity.example/")
    expect(callCount).toBe(2)
  })

  it("falls back to Telegraph HTML when API returns non-ok, ok:false, or throws", async () => {
    const apiFailures: Array<() => Promise<Response>> = [
      async () => createJsonResponse({ error: "server error" }, 500),
      async () => createJsonResponse({ ok: false }),
      async () => {
        throw new Error("network down")
      },
    ]

    for (const failApi of apiFailures) {
      resetApiUrlCache()
      const requestedUrls: string[] = []
      stubFetch(async (input) => {
        const url = input.toString()
        requestedUrls.push(url)
        if (url === TELEGRAPH_API_URL) {
          return failApi()
        }
        if (url === TELEGRAPH_HTML_URL) {
          return createHtmlResponse(
            `<article><p><a href="https://streamingcommunity-alt.test/">link</a></p></article>`,
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      })

      const resolved = await resolveApiURL()
      expect(resolved.toString()).toBe("https://streamingcommunity-alt.test/")
      expect(requestedUrls).toEqual([TELEGRAPH_API_URL, TELEGRAPH_HTML_URL])
    }
  })

  it("deduplicates concurrent requests and returns distinct URL instances", async () => {
    let callCount = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    stubFetch(async () => {
      callCount++
      await gate
      return createJsonResponse(
        makeTelegraphApiPayload("https://streamingcommunity.example/"),
      )
    })

    const p1 = resolveApiURL()
    const p2 = resolveApiURL()
    const p3 = resolveApiURL()

    release()
    const [u1, u2, u3] = await Promise.all([p1, p2, p3])

    expect(callCount).toBe(1)
    expect([u1.toString(), u2.toString(), u3.toString()]).toEqual([
      "https://streamingcommunity.example/",
      "https://streamingcommunity.example/",
      "https://streamingcommunity.example/",
    ])
    expect(u1).not.toBe(u2)
    expect(u2).not.toBe(u3)
  })

  it("respects FORCE_REFRESH_COOLDOWN_MS on forceRefresh", async () => {
    let currentTime = 10_000
    Date.now = () => currentTime
    let callCount = 0
    const domains = [
      "https://streamingcommunity-one.test/",
      "https://streamingcommunity-two.test/",
    ]

    stubFetch(async () => {
      const domain = domains[Math.min(callCount, domains.length - 1)]
      callCount++
      return createJsonResponse(makeTelegraphApiPayload(domain))
    })

    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunity-one.test/",
    )
    expect(callCount).toBe(1)

    currentTime += FORCE_REFRESH_COOLDOWN_MS - 1
    expect((await resolveApiURL({ forceRefresh: true })).toString()).toBe(
      "https://streamingcommunity-one.test/",
    )
    expect(callCount).toBe(1)

    currentTime += 1
    expect((await resolveApiURL({ forceRefresh: true })).toString()).toBe(
      "https://streamingcommunity-two.test/",
    )
    expect(callCount).toBe(2)
  })

  it("returns stale cached URL on failure and throws if cache is empty", async () => {
    let currentTime = 1_000
    Date.now = () => currentTime
    let shouldFail = false

    stubFetch(async () => {
      if (shouldFail) {
        throw new Error("offline")
      }
      return createJsonResponse(
        makeTelegraphApiPayload("https://streamingcommunity.example/"),
      )
    })

    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunity.example/",
    )

    shouldFail = true
    currentTime += DEFAULT_TTL_MS + 1
    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunity.example/",
    )

    resetApiUrlCache()
    await expect(resolveApiURL()).rejects.toThrow(
      "Failed to resolve StreamingCommunity API URL from Telegraph",
    )
  })

  it("classifies Telegraph failures into structured StreamingCommunityError codes", async () => {
    // Both network errors -> ADDRESS_SOURCE_UNREACHABLE
    resetApiUrlCache()
    stubFetch(async () => {
      throw new TypeError("Failed to fetch")
    })
    let err: unknown
    try {
      await resolveApiURL()
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(StreamingCommunityError)
    expect((err as StreamingCommunityError).code).toBe(
      "ADDRESS_SOURCE_UNREACHABLE",
    )

    // Both HTTP errors -> ADDRESS_SOURCE_UNAVAILABLE
    resetApiUrlCache()
    stubFetch(async (input) => {
      const status = input.toString() === TELEGRAPH_API_URL ? 500 : 503
      return new Response("Unavailable", { status })
    })
    err = undefined
    try {
      await resolveApiURL()
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(StreamingCommunityError)
    expect((err as StreamingCommunityError).code).toBe(
      "ADDRESS_SOURCE_UNAVAILABLE",
    )

    // Reachable 200 OK with no valid link -> ADDRESS_NOT_FOUND
    resetApiUrlCache()
    stubFetch(async (input) => {
      if (input.toString() === TELEGRAPH_API_URL) {
        return createJsonResponse({
          ok: true,
          result: {
            content: [{ tag: "p", children: ["No link here"] }],
          },
        })
      }
      return createHtmlResponse("<article><p>Still nothing</p></article>")
    })
    err = undefined
    try {
      await resolveApiURL()
    } catch (error) {
      err = error
    }
    expect(err).toBeInstanceOf(StreamingCommunityError)
    expect((err as StreamingCommunityError).code).toBe("ADDRESS_NOT_FOUND")
  })
})

describe("rewriteCdnUrl", () => {
  const apiUrl = new URL("https://streamingcommunity.example/")

  it("rewrites streamingcommunity CDN hostname", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunity-old.example/images/abc.webp?w=300",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunity.example/images/abc.webp?w=300")
  })

  it("strips leading www. from API hostname when building CDN origin", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunity-old.example/images/abc.webp",
        new URL("https://www.streamingcommunity.example/"),
      ),
    ).toBe("https://cdn.streamingcommunity.example/images/abc.webp")
  })

  it("returns URL unchanged when already on current CDN origin", () => {
    const current = "https://cdn.streamingcommunity.example/images/a.webp"
    expect(rewriteCdnUrl(current, apiUrl)).toBe(current)
  })

  it("preserves CDN origin when pathname starts with //", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunity-old.example//evil.com/x",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunity.example//evil.com/x")
  })

  it("leaves non-matching CDN hosts, non-streamingcommunity URLs, and undefined unchanged", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunity.evil.example/images/a.webp",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunity.evil.example/images/a.webp")
    expect(
      rewriteCdnUrl("https://image.tmdb.org/t/p/w780/poster.jpg", apiUrl),
    ).toBe("https://image.tmdb.org/t/p/w780/poster.jpg")
    expect(rewriteCdnUrl(undefined, apiUrl)).toBeUndefined()
  })

  it("handles minimal JSC URL shims without hash, search, hostname, or origin", () => {
    const NativeURL = globalThis.URL

    class MinimalURL {
      private inner: InstanceType<typeof NativeURL>

      constructor(input: string, base?: string | MinimalURL) {
        this.inner =
          base !== undefined
            ? new NativeURL(input, base.toString())
            : new NativeURL(input)
      }

      get protocol(): string {
        return this.inner.protocol
      }

      get host(): string {
        return this.inner.host
      }

      get pathname(): string {
        return this.inner.pathname
      }

      toString(): string {
        return this.inner.toString()
      }
    }

    globalThis.URL = MinimalURL as unknown as typeof URL
    try {
      const targetApiUrl = new URL("https://streamingcommunity.example/")
      expect(
        rewriteCdnUrl(
          "https://cdn.streamingcommunity-old.example/images/abc.webp",
          targetApiUrl,
        ),
      ).toBe("https://cdn.streamingcommunity.example/images/abc.webp")
      expect(
        rewriteCdnUrl(
          "https://cdn.streamingcommunity-old.example/images/abc.webp?w=300#top",
          targetApiUrl,
        ),
      ).toBe("https://cdn.streamingcommunity.example/images/abc.webp?w=300#top")
      expect(
        rewriteCdnUrl(
          "https://cdn.streamingcommunity-old.example//evil.com/x",
          targetApiUrl,
        ),
      ).toBe("https://cdn.streamingcommunity.example//evil.com/x")
    } finally {
      globalThis.URL = NativeURL
    }
  })

  it("falls back safely without appending undefined when toString lacks scheme://authority", () => {
    const NativeURL = globalThis.URL

    class NonStandardURL {
      private inner: InstanceType<typeof NativeURL>

      constructor(input: string, base?: string | NonStandardURL) {
        this.inner =
          base !== undefined
            ? new NativeURL(input, base.toString())
            : new NativeURL(input)
      }

      get protocol(): string {
        return this.inner.protocol
      }

      get host(): string {
        return this.inner.host
      }

      get hostname(): string {
        return this.inner.hostname
      }

      get pathname(): string {
        return this.inner.pathname
      }

      toString(): string {
        return this.inner.pathname
      }
    }

    globalThis.URL = NonStandardURL as unknown as typeof URL
    try {
      const targetApiUrl = new URL("https://streamingcommunity.example/")
      expect(
        rewriteCdnUrl(
          "https://cdn.streamingcommunity-old.example/images/abc.webp",
          targetApiUrl,
        ),
      ).toBe("https://cdn.streamingcommunity.example/images/abc.webp")
    } finally {
      globalThis.URL = NativeURL
    }
  })
})
