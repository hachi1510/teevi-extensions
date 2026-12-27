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
      description: `${url}\n\nSe il sito non funziona bisogna cambiare dns!`,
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
        "https://streamingcommunityz.phd/it/archive?page=2",
      )?.toString(),
    ).toBe("https://streamingcommunityz.phd/")
    expect(
      normalizeCandidateUrl("https://www.streamingcommunityz.how/it")?.toString(),
    ).toBe("https://www.streamingcommunityz.how/")
    expect(
      normalizeCandidateUrl("https://streamingcommunity-it.org/")?.toString(),
    ).toBe("https://streamingcommunity-it.org/")
  })

  it("rejects non-https URLs", () => {
    expect(
      normalizeCandidateUrl("http://streamingcommunityz.phd/"),
    ).toBeUndefined()
  })

  it("rejects non-matching hosts", () => {
    expect(normalizeCandidateUrl("https://example.com/")).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://t.me/streamingcommunity"),
    ).toBeUndefined()
    expect(normalizeCandidateUrl("https://telegra.ph/Link")).toBeUndefined()
    expect(normalizeCandidateUrl("https://1.1.1.1/")).toBeUndefined()
    expect(normalizeCandidateUrl("https://dns.google/")).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://www.cloudflare.com/"),
    ).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://cdn.streamingcommunityz.phd/images/a.webp"),
    ).toBeUndefined()
    expect(
      normalizeCandidateUrl("https://streamingcommunity.evil.com/"),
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
            attrs: { href: "https://streamingcommunityz.phd/it?foo=1" },
            children: ["Sito"],
          },
        ],
      },
    ])

    expect(result?.toString()).toBe("https://streamingcommunityz.phd/")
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
              attrs: { href: "https://t.me/streamingcommunity" },
              children: ["Telegram"],
            },
          ],
        },
      ],
      "https://streamingcommunity.evil.com/",
    )

    expect(result).toBeUndefined()
  })

  it("falls back to description when content is missing", () => {
    const result = extractApiUrlFromTelegraphContent(
      undefined,
      "Nuovo link: https://streamingcommunityz.new/it/home (usa DNS 1.1.1.1)",
    )

    expect(result?.toString()).toBe("https://streamingcommunityz.new/")
  })
})

describe("extractApiUrlFromHtml", () => {
  it("extracts streamingcommunity link from Telegraph article HTML", () => {
    const html = `
      <html>
        <body>
          <article>
            <p><a href="https://t.me/canale">Canale</a></p>
            <p><a href="https://streamingcommunityz.phd/it">https://streamingcommunityz.phd/</a></p>
          </article>
        </body>
      </html>
    `
    expect(extractApiUrlFromHtml(html)?.toString()).toBe(
      "https://streamingcommunityz.phd/",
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
        makeTelegraphApiPayload("https://streamingcommunityz.phd/"),
      )
    })

    const first = await resolveApiURL()
    expect(first.toString()).toBe("https://streamingcommunityz.phd/")
    expect(getCurrentApiURL()?.toString()).toBe(
      "https://streamingcommunityz.phd/",
    )
    expect(callCount).toBe(1)

    currentTime += DEFAULT_TTL_MS - 1
    const second = await resolveApiURL()
    expect(second.toString()).toBe("https://streamingcommunityz.phd/")
    expect(second).not.toBe(first)
    expect(callCount).toBe(1)

    currentTime += 1
    const third = await resolveApiURL()
    expect(third.toString()).toBe("https://streamingcommunityz.phd/")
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
            `<article><p><a href="https://streamingcommunityz.alt/">link</a></p></article>`,
          )
        }
        throw new Error(`Unexpected URL: ${url}`)
      })

      const resolved = await resolveApiURL()
      expect(resolved.toString()).toBe("https://streamingcommunityz.alt/")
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
        makeTelegraphApiPayload("https://streamingcommunityz.phd/"),
      )
    })

    const p1 = resolveApiURL()
    const p2 = resolveApiURL()
    const p3 = resolveApiURL()

    release()
    const [u1, u2, u3] = await Promise.all([p1, p2, p3])

    expect(callCount).toBe(1)
    expect([u1.toString(), u2.toString(), u3.toString()]).toEqual([
      "https://streamingcommunityz.phd/",
      "https://streamingcommunityz.phd/",
      "https://streamingcommunityz.phd/",
    ])
    expect(u1).not.toBe(u2)
    expect(u2).not.toBe(u3)
  })

  it("respects FORCE_REFRESH_COOLDOWN_MS on forceRefresh", async () => {
    let currentTime = 10_000
    Date.now = () => currentTime
    let callCount = 0
    const domains = [
      "https://streamingcommunityz.one/",
      "https://streamingcommunityz.two/",
    ]

    stubFetch(async () => {
      const domain = domains[Math.min(callCount, domains.length - 1)]
      callCount++
      return createJsonResponse(makeTelegraphApiPayload(domain))
    })

    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunityz.one/",
    )
    expect(callCount).toBe(1)

    currentTime += FORCE_REFRESH_COOLDOWN_MS - 1
    expect((await resolveApiURL({ forceRefresh: true })).toString()).toBe(
      "https://streamingcommunityz.one/",
    )
    expect(callCount).toBe(1)

    currentTime += 1
    expect((await resolveApiURL({ forceRefresh: true })).toString()).toBe(
      "https://streamingcommunityz.two/",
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
        makeTelegraphApiPayload("https://streamingcommunityz.phd/"),
      )
    })

    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunityz.phd/",
    )

    shouldFail = true
    currentTime += DEFAULT_TTL_MS + 1
    expect((await resolveApiURL()).toString()).toBe(
      "https://streamingcommunityz.phd/",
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
  const apiUrl = new URL("https://streamingcommunityz.phd/")

  it("rewrites streamingcommunity CDN hostname", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunityz.place/images/abc.webp?w=300",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunityz.phd/images/abc.webp?w=300")
  })

  it("strips leading www. from API hostname when building CDN origin", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunityz.place/images/abc.webp",
        new URL("https://www.streamingcommunityz.phd/"),
      ),
    ).toBe("https://cdn.streamingcommunityz.phd/images/abc.webp")
  })

  it("returns URL unchanged when already on current CDN origin", () => {
    const current = "https://cdn.streamingcommunityz.phd/images/a.webp"
    expect(rewriteCdnUrl(current, apiUrl)).toBe(current)
  })

  it("preserves CDN origin when pathname starts with //", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunityz.place//evil.com/x",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunityz.phd//evil.com/x")
  })

  it("leaves non-matching CDN hosts, non-streamingcommunity URLs, and undefined unchanged", () => {
    expect(
      rewriteCdnUrl(
        "https://cdn.streamingcommunity.evil.com/images/a.webp",
        apiUrl,
      ),
    ).toBe("https://cdn.streamingcommunity.evil.com/images/a.webp")
    expect(
      rewriteCdnUrl("https://image.tmdb.org/t/p/w780/poster.jpg", apiUrl),
    ).toBe("https://image.tmdb.org/t/p/w780/poster.jpg")
    expect(rewriteCdnUrl(undefined, apiUrl)).toBeUndefined()
  })
})
