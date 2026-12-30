import { afterEach, describe, expect, it } from "bun:test"
import {
  getApiUrl,
  getImageCdnOrigin,
  resetApiUrlCache,
  rewriteImageUrl,
  updateResolvedApiUrl,
} from "./api/api-url"
import {
  type AUAnime,
  fetchAUShowEpisodes,
  fetchAUShowPage,
  fetchAUShowsByQuery,
  fetchAUShowsFromArchive,
  fetchAUVideoAssets,
  formatAUShowId,
  orderAULanguages,
  orderEpisodeVideos,
  parseAUShowId,
  pickPlayableVideo,
} from "./api/au-api"
import { AnimeUnityError } from "./errors"

const originalFetch = globalThis.fetch

function stubFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  globalThis.fetch = impl as unknown as typeof fetch
}

function createJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  })
}

function createInertiaHtml(pageData: Record<string, unknown>): string {
  const encoded = JSON.stringify(pageData).replace(/"/g, "&quot;")
  return `<!DOCTYPE html><html><head><title>AnimeUnity</title></head><body><div id="app" data-page="${encoded}"></div></body></html>`
}

function createVixcloudHtml(embedId: string): string {
  const streams = JSON.stringify([
    { name: "Server 1", active: true, url: `https://vixcloud.cc/playlist/${embedId}?ub=1` },
    { name: "Server 2", active: false, url: `https://vixcloud.cc/playlist/${embedId}?ab=1` },
  ])
  return `<!DOCTYPE html><html><body><script>
window.canPlayFHD = true;
window.streams = ${streams};
window.masterPlaylist = {
  params: {
    token: 'abc123token',
    expires: '1803556800'
  }
};
</script></body></html>`
}

const sampleAnime: AUAnime = {
  id: 7771,
  slug: "black-clover-2",
  title: "Black Clover 2",
  type: "tv",
  season: "fall",
  year: 2026,
  total_episodes: 13,
  episode_runtime: 23,
  default_status: "ongoing",
  score: "9.21",
  images: {
    poster: "https://img.animeunity.cv/anime/poster.jpg",
    banner: "https://img.animeunity.cv/anime/banner.jpg",
    cover: "https://img.animeunity.cv/anime/cover.jpg",
    logo: "https://img.animeunity.cv/anime/logo.png",
  },
  variants: [
    { language: "ita", status: "ongoing", episodes_count: 10 },
    { language: "jpn", status: "completed", episodes_count: 13 },
  ],
  genres: [{ id: 1, name: "Action" }],
  plot: "Seconda stagione di Black Clover",
  mal_id: 61967,
  anilist_id: 195604,
}

afterEach(() => {
  globalThis.fetch = originalFetch
  resetApiUrlCache()
})

describe("api-url helpers", () => {
  it("rewrites img.animeunity.* URLs to the current image CDN origin", () => {
    const apiUrl = new URL("https://animeunity.cv/")
    expect(getImageCdnOrigin(apiUrl)).toBe("https://img.animeunity.cv")
    expect(
      rewriteImageUrl("https://img.animeunity.so/anime/poster.jpg?v=1", apiUrl),
    ).toBe("https://img.animeunity.cv/anime/poster.jpg?v=1")
    expect(
      rewriteImageUrl("https://img.animeunity.cv/anime/poster.jpg", apiUrl),
    ).toBe("https://img.animeunity.cv/anime/poster.jpg")
    expect(
      rewriteImageUrl("https://image.tmdb.org/t/p/w780/abc.jpg", apiUrl),
    ).toBe("https://image.tmdb.org/t/p/w780/abc.jpg")
    expect(rewriteImageUrl(undefined, apiUrl)).toBeUndefined()
  })

  it("updates cached API URL only for valid https animeunity hosts", () => {
    updateResolvedApiUrl("https://www.animeunity.cx/anime/123-test")
    expect(getApiUrl().toString()).toBe("https://www.animeunity.cx/")

    updateResolvedApiUrl("https://evil.example.com/")
    expect(getApiUrl().toString()).toBe("https://www.animeunity.cx/")

    updateResolvedApiUrl("http://animeunity.cv/")
    expect(getApiUrl().toString()).toBe("https://www.animeunity.cx/")
  })
})

describe("parseAUShowId, formatAUShowId, and language ordering", () => {
  it("parses standard, legacy ?lang=, and legacy -ita IDs", () => {
    expect(parseAUShowId("7771-black-clover-2")).toEqual({
      baseId: "7771-black-clover-2",
      numericId: 7771,
      slug: "black-clover-2",
      requestedLanguage: undefined,
      isLegacyItaSlug: false,
    })

    expect(parseAUShowId("7771-black-clover-2?lang=ITA")).toEqual({
      baseId: "7771-black-clover-2",
      numericId: 7771,
      slug: "black-clover-2",
      requestedLanguage: "ita",
      isLegacyItaSlug: false,
    })

    expect(parseAUShowId("336-il-castello-errante-di-howl-ita")).toEqual({
      baseId: "336-il-castello-errante-di-howl-ita",
      numericId: 336,
      slug: "il-castello-errante-di-howl-ita",
      requestedLanguage: undefined,
      isLegacyItaSlug: true,
    })
  })

  it("throws INVALID_MEDIA_ID on invalid IDs", () => {
    for (const invalid of ["", "abc-test", "0-zero", "-5-neg"]) {
      expect(() => parseAUShowId(invalid)).toThrow(AnimeUnityError)
    }
  })

  it("always formats unified show ID without ?lang=", () => {
    expect(formatAUShowId(sampleAnime)).toBe("7771-black-clover-2")
  })

  it("orders languages with optional preference, then primary, then ita", () => {
    expect(orderAULanguages(["ita", "jpn", "eng", "JPN"])).toEqual([
      "jpn",
      "ita",
      "eng",
    ])
    expect(orderAULanguages(["ita", "chn"])).toEqual(["chn", "ita"])
    expect(orderAULanguages(["jpn", "ita"], "ita")).toEqual(["ita", "jpn"])
    expect(orderAULanguages(["ita", "chn"], undefined, "chn")).toEqual([
      "chn",
      "ita",
    ])
  })

  it("orders visible episode videos and filters hidden entries", () => {
    const ordered = orderEpisodeVideos(
      [
        { id: 1, language: "ita", scws_id: 10 },
        { id: 2, language: "eng", scws_id: 20, is_hidden: true },
        { id: 3, language: "jpn", scws_id: 30 },
        { id: 4, language: "eng", scws_id: 40 },
      ],
      "jpn",
    )
    expect(ordered.map((v) => v.id)).toEqual([3, 1, 4])
  })
})

describe("fetchAUShowsByQuery & fetchAUShowsFromArchive", () => {
  it("returns empty array for blank query without fetching", async () => {
    let called = false
    stubFetch(async () => {
      called = true
      return createJsonResponse({ data: [] })
    })

    const result = await fetchAUShowsByQuery("   ")
    expect(result).toEqual([])
    expect(called).toBe(false)
  })

  it("queries /api/search?q= and validates data array", async () => {
    let requestedUrl = ""
    stubFetch(async (input) => {
      requestedUrl = String(input)
      return createJsonResponse({ data: [sampleAnime] })
    })

    const result = await fetchAUShowsByQuery("black clover")
    expect(requestedUrl).toContain("/api/search?q=black+clover")
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe(7771)
  })

  it("queries /api/archive and /api/top-anime with expected parameters", async () => {
    const requestedUrls: string[] = []
    stubFetch(async (input) => {
      requestedUrls.push(String(input))
      return createJsonResponse({ data: [sampleAnime] })
    })

    await fetchAUShowsFromArchive({
      source: "archive",
      sortBy: "score",
      type: "movie",
      language: "ita",
      page: 2,
    })
    await fetchAUShowsFromArchive({
      source: "top-anime",
      sortBy: "views",
      period: "month",
    })

    expect(requestedUrls[0]).toContain("/api/archive?")
    expect(requestedUrls[0]).toContain("page=2")
    expect(requestedUrls[0]).toContain("sort_by=score")
    expect(requestedUrls[0]).toContain("type=movie")
    expect(requestedUrls[0]).toContain("language=ita")

    expect(requestedUrls[1]).toContain("/api/top-anime?")
    expect(requestedUrls[1]).toContain("sort_by=views")
    expect(requestedUrls[1]).toContain("period=month")
  })
})

describe("fetchAUShowPage & fetchAUShowEpisodes", () => {
  it("parses Inertia anime page and updates cached API origin from ziggy.location", async () => {
    stubFetch(async () => {
      return new Response(
        createInertiaHtml({
          component: "Anime",
          props: {
            ziggy: { location: "https://animeunity.cv/anime/7771-black-clover-2" },
            anime: sampleAnime,
            loadedEpisodes: { episodes: [], start: 1, tab_size: 120, total: 13 },
            relatedAnimes: [],
            recommendedAnimes: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })

    const page = await fetchAUShowPage("7771-black-clover-2")
    expect(page.anime.title).toBe("Black Clover 2")
    expect(page.loadedEpisodes?.total).toBe(13)
  })

  it("throws CONTENT_NOT_FOUND for Inertia Error component", async () => {
    stubFetch(async () => {
      return new Response(
        createInertiaHtml({
          component: "Error",
          props: { status: 404 },
        }),
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })

    let caught: unknown
    try {
      await fetchAUShowPage("999999-missing")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AnimeUnityError)
    expect((caught as AnimeUnityError).code).toBe("CONTENT_NOT_FOUND")
  })

  it("throws SITE_ACCESS_BLOCKED on bot protection HTML without #app[data-page]", async () => {
    stubFetch(async () => {
      return new Response(
        "<html><head><title>Just a moment...</title></head><body>cf_chl_opt</body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      )
    })

    let caught: unknown
    try {
      await fetchAUShowPage("7771-black-clover-2")
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(AnimeUnityError)
    expect((caught as AnimeUnityError).code).toBe("SITE_ACCESS_BLOCKED")
  })

  it("fetches episode ranges from /api/anime/{id}/episodes?start=", async () => {
    let requestedUrl = ""
    stubFetch(async (input) => {
      requestedUrl = String(input)
      return createJsonResponse({
        episodes: [
          {
            id: 1,
            number: "101",
            videos: [{ id: 500, language: "jpn", scws_id: 900, runtime: 1400 }],
          },
        ],
      })
    })

    const eps = await fetchAUShowEpisodes({ showId: 1469, start: 101 })
    expect(requestedUrl).toContain("/api/anime/1469/episodes?start=101")
    expect(eps).toHaveLength(1)
    expect(eps[0].number).toBe("101")
  })

  it("skips hidden videos in pickPlayableVideo", () => {
    const picked = pickPlayableVideo(
      [
        { id: 1, language: "ita", scws_id: 1, is_hidden: true },
        { id: 2, language: "jpn", scws_id: 2, is_hidden: false },
      ],
      "ita",
      false,
    )
    expect(picked).toBeUndefined()

    const fallback = pickPlayableVideo(
      [
        { id: 1, language: "ita", scws_id: 1, is_hidden: true },
        { id: 2, language: "jpn", scws_id: 2, is_hidden: false },
      ],
      "ita",
      true,
    )
    expect(fallback?.id).toBe(2)
  })
})

describe("fetchAUVideoAssets", () => {
  it("resolves all language versions and fallback mirrors for a multi-language episode", async () => {
    const calls: Array<{ url: string; referer?: string }> = []
    stubFetch(async (input, init) => {
      const url = String(input)
      const headers = init?.headers as Record<string, string> | undefined
      calls.push({ url, referer: headers?.Referer })

      if (url.endsWith("/anime/7771-black-clover-2/110408")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: sampleAnime,
              episode: {
                id: 89286,
                number: "1",
                videos: [
                  { id: 110811, language: "ita", scws_id: 796702 },
                  { id: 110408, language: "jpn", scws_id: 792556 },
                ],
              },
              video: { id: 110408, language: "jpn", scws_id: 792556 },
              embedUrl:
                "https://vixcloud.cc/embed/792556?token=jpntok&expires=1803556800&canPlayFHD=1",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.endsWith("/anime/7771-black-clover-2/110811")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: sampleAnime,
              embedUrl:
                "https://vixcloud.cc/embed/796702?token=itatok&expires=1803556800&canPlayFHD=1",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.startsWith("https://vixcloud.cc/embed/792556")) {
        return new Response(createVixcloudHtml("792556"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      if (url.startsWith("https://vixcloud.cc/embed/796702")) {
        return new Response(createVixcloudHtml("796702"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      throw new Error(`Unexpected URL: ${url}`)
    })

    const assets = await fetchAUVideoAssets("7771-black-clover-2/110408")
    expect(calls).toHaveLength(4)
    expect(calls.every((c) => c.referer === "https://animeunity.cv/")).toBe(true)
    expect(assets).toHaveLength(4)

    expect(assets[0]).toMatchObject({
      language: "jpn",
      server: "Server 1",
      referer: "https://vixcloud.cc/",
    })
    expect(assets[0].url).toContain("/playlist/792556?")
    expect(assets[0].url).toContain("ub=1")

    expect(assets[1]).toMatchObject({
      language: "jpn",
      server: "Server 2",
      referer: "https://vixcloud.cc/",
    })
    expect(assets[1].url).toContain("ab=1")

    expect(assets[2]).toMatchObject({
      language: "ita",
      server: "Server 1",
      referer: "https://vixcloud.cc/",
    })
    expect(assets[2].url).toContain("/playlist/796702?")

    expect(assets[3]).toMatchObject({
      language: "ita",
      server: "Server 2",
      referer: "https://vixcloud.cc/",
    })
  })

  it("returns working version when another language fails transiently", async () => {
    stubFetch(async (input) => {
      const url = String(input)

      if (url.endsWith("/anime/7771-black-clover-2/110408")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: sampleAnime,
              episode: {
                id: 89286,
                number: "1",
                videos: [
                  { id: 110811, language: "ita", scws_id: 796702 },
                  { id: 110408, language: "jpn", scws_id: 792556 },
                ],
              },
              video: { id: 110408, language: "jpn", scws_id: 792556 },
              embedUrl: "https://vixcloud.cc/embed/792556?token=jpntok",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.endsWith("/anime/7771-black-clover-2/110811")) {
        return new Response("Forbidden", { status: 403 })
      }

      if (url.startsWith("https://vixcloud.cc/embed/792556")) {
        return new Response(createVixcloudHtml("792556"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      throw new Error(`Unexpected URL: ${url}`)
    })

    const assets = await fetchAUVideoAssets("7771-black-clover-2/110408")
    expect(assets).toHaveLength(2)
    expect(assets.every((a) => a.language === "jpn")).toBe(true)
  })

  it("uses 1 anime request for single-language episode", async () => {
    const calls: string[] = []
    stubFetch(async (input) => {
      const url = String(input)
      calls.push(url)

      if (url.endsWith("/anime/7771-black-clover-2/110408")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: {
                ...sampleAnime,
                variants: [{ language: "jpn", episodes_count: 13 }],
              },
              episode: {
                id: 89298,
                number: "13",
                videos: [{ id: 110408, language: "jpn", scws_id: 792556 }],
              },
              video: { id: 110408, language: "jpn", scws_id: 792556 },
              embedUrl: "https://vixcloud.cc/embed/792556?token=t&expires=123",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.startsWith("https://vixcloud.cc/embed/792556")) {
        return new Response(createVixcloudHtml("792556"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      throw new Error(`Unexpected URL: ${url}`)
    })

    const assets = await fetchAUVideoAssets("7771-black-clover-2/110408")
    expect(calls).toHaveLength(2)
    expect(assets).toHaveLength(2)
    expect(assets[0].language).toBe("jpn")
    expect(assets[0].server).toBe("Server 1")
  })

  it("resolves all versions for movie and prioritizes ita on legacy ?lang=ita", async () => {
    stubFetch(async (input) => {
      const url = String(input)

      if (url.endsWith("/anime/5657-il-castello-errante-di-howl")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: {
                id: 5657,
                slug: "il-castello-errante-di-howl",
                title: "Il castello errante di Howl",
                type: "movie",
                variants: [
                  { language: "ita", episodes_count: 1 },
                  { language: "jpn", episodes_count: 1 },
                ],
              },
              episode: {
                id: 8189,
                number: "1",
                videos: [
                  { id: 7903, language: "ita", scws_id: 262414 },
                  { id: 85771, language: "jpn", scws_id: 262413 },
                ],
              },
              video: { id: 85771, language: "jpn", scws_id: 262413 },
              embedUrl: "https://vixcloud.cc/embed/262413?token=jpn",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.endsWith("/anime/5657-il-castello-errante-di-howl/7903")) {
        return new Response(
          createInertiaHtml({
            component: "Anime",
            props: {
              anime: {
                id: 5657,
                slug: "il-castello-errante-di-howl",
                title: "Il castello errante di Howl",
                type: "movie",
              },
              embedUrl: "https://vixcloud.cc/embed/262414?token=ita",
            },
          }),
          { status: 200, headers: { "Content-Type": "text/html" } },
        )
      }

      if (url.startsWith("https://vixcloud.cc/embed/262413")) {
        return new Response(createVixcloudHtml("262413"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      if (url.startsWith("https://vixcloud.cc/embed/262414")) {
        return new Response(createVixcloudHtml("262414"), {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      throw new Error(`Unexpected URL: ${url}`)
    })

    const standard = await fetchAUVideoAssets("5657-il-castello-errante-di-howl")
    expect(standard).toHaveLength(4)
    expect(standard.map((a) => `${a.language}:${a.server}`)).toEqual([
      "jpn:Server 1",
      "jpn:Server 2",
      "ita:Server 1",
      "ita:Server 2",
    ])

    const legacyIta = await fetchAUVideoAssets(
      "5657-il-castello-errante-di-howl?lang=ita",
    )
    expect(legacyIta).toHaveLength(4)
    expect(legacyIta.map((a) => `${a.language}:${a.server}`)).toEqual([
      "ita:Server 1",
      "ita:Server 2",
      "jpn:Server 1",
      "jpn:Server 2",
    ])
  })

  it("handles minimal JSC fetch shims without headers.get or Promise text()", async () => {
    stubFetch(async () => {
      return {
        ok: true,
        status: 200,
        text: () => JSON.stringify({ data: [sampleAnime] }),
      } as unknown as Response
    })

    const result = await fetchAUShowsByQuery("black")
    expect(result).toHaveLength(1)
  })
})
