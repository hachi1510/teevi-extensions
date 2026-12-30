import { afterEach, describe, expect, it } from "bun:test"
import { fetchAnilistShowEpisodes } from "./api/anilist-api"
import type { AUAnime } from "./api/au-api"
import extension from "./index"
import {
  createReleaseDate,
  createSeasons,
  extractAnimeLanguages,
  mapAnimeToShowEntry,
  mapAULanguageToIso,
  mapAUStatus,
  mapAUVideoAssetToTeeviVideoAsset,
  parseEpisodeNumber,
  resolveShowKind,
  resolveUnifiedEpisodesCount,
  sanitizeTitle,
} from "./mappers"

const originalFetch = globalThis.fetch

function createInertiaHtml(pageData: Record<string, unknown>): string {
  const encoded = JSON.stringify(pageData).replace(/"/g, "&quot;")
  return `<!DOCTYPE html><html><head><title>AnimeUnity</title></head><body><div id="app" data-page="${encoded}"></div></body></html>`
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("anime-unity mappers", () => {
  it("maps languages, statuses, and release dates", () => {
    expect(mapAULanguageToIso("ita")).toBe("it")
    expect(mapAULanguageToIso("jpn")).toBe("ja")
    expect(mapAULanguageToIso("chn")).toBe("zh")
    expect(mapAULanguageToIso("kor")).toBe("ko")
    expect(mapAULanguageToIso("eng")).toBe("en")
    expect(mapAULanguageToIso(undefined)).toBeUndefined()

    expect(mapAUStatus("ongoing")).toBe("airing")
    expect(mapAUStatus("completed")).toBe("ended")
    expect(mapAUStatus("upcoming")).toBe("upcoming")
    expect(mapAUStatus("dropped")).toBe("canceled")
    expect(mapAUStatus("In Corso")).toBe("airing")

    expect(createReleaseDate(2026, "fall")).toBe("2026-10-01")
    expect(createReleaseDate(2026, "winter")).toBe("2026-01-01")
    expect(createReleaseDate(2026, "Primavera")).toBe("2026-04-01")
    expect(createReleaseDate(null, "fall")).toBe("")
  })

  it("distinguishes single-episode movies from multi-part movies and series", () => {
    expect(resolveShowKind({ type: "movie" }, 1)).toBe("movie")
    expect(resolveShowKind({ type: "movie" }, 0)).toBe("movie")
    expect(resolveShowKind({ type: "movie" }, 3)).toBe("series")
    expect(resolveShowKind({ type: "tv" }, 12)).toBe("series")
  })

  it("resolves unified episode counts taking the maximum across all variants", () => {
    const anime: AUAnime = {
      id: 7771,
      slug: "black-clover-2",
      title: "Black Clover 2",
      type: "tv",
      total_episodes: 12,
      variants: [
        { language: "ita", episodes_count: 10 },
        { language: "jpn", episodes_count: 13 },
      ],
    }
    expect(resolveUnifiedEpisodesCount(anime)).toBe(13)
    expect(resolveUnifiedEpisodesCount(anime, 15)).toBe(15)
    expect(createSeasons(220)).toEqual([
      { number: 0, name: "1-100" },
      { number: 1, name: "101-200" },
      { number: 2, name: "201-220" },
    ])
  })

  it("parses episode numbers including ranges and decimals", () => {
    expect(parseEpisodeNumber("1")).toBe(1)
    expect(parseEpisodeNumber("135-136")).toBe(135)
    expect(parseEpisodeNumber("13.5")).toBe(13.5)
    expect(parseEpisodeNumber("OVA", 4)).toBe(4)
    expect(parseEpisodeNumber(undefined, undefined)).toBeUndefined()
  })

  it("maps unified show entries with language and ordered languages[]", () => {
    const naruto: AUAnime = {
      id: 1469,
      slug: "naruto",
      title: "Naruto (ITA)",
      type: "tv",
      year: 2002,
      images: { poster: "https://img.animeunity.cv/anime/naruto.jpg" },
      variants: [
        { language: "ita", episodes_count: 220 },
        { language: "jpn", episodes_count: 220 },
      ],
    }

    expect(sanitizeTitle(naruto.title)).toBe("Naruto")
    expect(extractAnimeLanguages(naruto)).toEqual(["ja", "it"])
    expect(mapAnimeToShowEntry(naruto)).toEqual({
      kind: "series",
      id: "1469-naruto",
      title: "Naruto",
      language: "ja",
      languages: ["ja", "it"],
      posterURL: "https://img.animeunity.cv/anime/naruto.jpg",
      year: 2002,
    })

    const itaOnly: AUAnime = {
      id: 10,
      slug: "ita-only",
      title: "ITA Only",
      type: "tv",
      variants: [{ language: "ita", episodes_count: 12 }],
    }
    expect(mapAnimeToShowEntry(itaOnly)).toMatchObject({
      id: "10-ita-only",
      language: "it",
      languages: ["it"],
    })

    const donghua: AUAnime = {
      id: 20,
      slug: "donghua",
      title: "Donghua",
      type: "tv",
      variants: [
        { language: "ita", episodes_count: 5 },
        { language: "chn", episodes_count: 12 },
      ],
    }
    expect(mapAnimeToShowEntry(donghua)).toMatchObject({
      id: "20-donghua",
      language: "zh",
      languages: ["zh", "it"],
    })
  })

  it("maps AUVideoAsset to TeeviVideoAsset with hardsubLanguage only for non-it audio", () => {
    expect(
      mapAUVideoAssetToTeeviVideoAsset(
        {
          url: "https://vixcloud.cc/playlist/1?ub=1",
          referer: "https://vixcloud.cc/",
          language: "jpn",
          server: "Server 1",
        },
        "Teevi/1.0",
      ),
    ).toEqual({
      url: "https://vixcloud.cc/playlist/1?ub=1",
      headers: {
        Referer: "https://vixcloud.cc/",
        "User-Agent": "Teevi/1.0",
      },
      language: "ja",
      hardsubLanguage: "it",
      server: "Server 1",
    })

    const itaAsset = mapAUVideoAssetToTeeviVideoAsset({
      url: "https://vixcloud.cc/playlist/2?ub=1",
      referer: "https://vixcloud.cc/",
      language: "ita",
      server: "Server 1",
    })
    expect(itaAsset).toEqual({
      url: "https://vixcloud.cc/playlist/2?ub=1",
      headers: { Referer: "https://vixcloud.cc/" },
      language: "it",
      server: "Server 1",
    })
    expect("hardsubLanguage" in itaAsset).toBe(false)

    expect(
      mapAUVideoAssetToTeeviVideoAsset({
        url: "https://vixcloud.cc/playlist/3?ub=1",
        referer: "https://vixcloud.cc/",
        language: "chn",
        server: "Server 2",
      }),
    ).toEqual({
      url: "https://vixcloud.cc/playlist/3?ub=1",
      headers: { Referer: "https://vixcloud.cc/" },
      language: "zh",
      hardsubLanguage: "it",
      server: "Server 2",
    })
  })
})

describe("fetchEpisodes per-episode languages", () => {
  it("reports available languages[] on each episode without duplicating shows", async () => {
    globalThis.fetch = (async () =>
      new Response(
        createInertiaHtml({
          component: "Anime",
          props: {
            anime: {
              id: 7771,
              slug: "black-clover-2",
              title: "Black Clover 2",
              type: "tv",
              variants: [
                { language: "ita", episodes_count: 1 },
                { language: "jpn", episodes_count: 2 },
              ],
            },
            loadedEpisodes: {
              start: 1,
              offset: 1,
              total: 2,
              episodes: [
                {
                  id: 1,
                  number: "1",
                  is_filler: false,
                  videos: [
                    { id: 101, language: "ita", scws_id: 1, runtime: 1430 },
                    { id: 102, language: "jpn", scws_id: 2, runtime: 1430 },
                  ],
                },
                {
                  id: 2,
                  number: "2",
                  is_filler: true,
                  videos: [
                    { id: 202, language: "jpn", scws_id: 3, runtime: 1420 },
                  ],
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "text/html" } },
      )) as unknown as typeof fetch

    const episodes = await extension.fetchEpisodes("7771-black-clover-2", 0)
    expect(episodes).toEqual([
      {
        id: "7771-black-clover-2/102",
        number: 1,
        title: undefined,
        thumbnailURL: undefined,
        duration: 1430,
        isFiller: false,
        languages: ["ja", "it"],
      },
      {
        id: "7771-black-clover-2/202",
        number: 2,
        title: undefined,
        thumbnailURL: undefined,
        duration: 1420,
        isFiller: true,
        languages: ["ja"],
      },
    ])
  })
})

describe("fetchAnilistShowEpisodes resilience", () => {
  it("skips malformed episode titles instead of throwing", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            Media: {
              streamingEpisodes: [
                { title: "Special Preview", thumbnail: "https://x/0.jpg" },
                { title: "Episode 1 - Start", thumbnail: "https://x/1.jpg" },
                { title: "Episode 2", thumbnail: "https://x/2.jpg" },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as unknown as typeof fetch

    const episodes = await fetchAnilistShowEpisodes(123)
    expect(episodes).toEqual([
      { number: 1, title: "Start", thumbnail: "https://x/1.jpg" },
      { number: 2, title: "Episode 2", thumbnail: "https://x/2.jpg" },
    ])
  })
})
