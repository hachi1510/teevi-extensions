import { type CheerioAPI, fetchHTMLDocument } from "@hachi/html-scraper"
import { fetchVixcloudPlaylists } from "@hachi/vixcloud-scraper"
import { getCdnOrigin, getCurrentApiURL, resolveApiURL } from "./api-url"
import { detectHtmlIssueCode, StreamingCommunityError } from "./errors"

function extractInertiaPageData<T>(html: CheerioAPI, context: string): T {
  const json = html("#app").attr("data-page")
  if (!json) {
    const htmlIssue = detectHtmlIssueCode(html)
    throw new StreamingCommunityError(
      htmlIssue ?? "SITE_DATA_UNEXPECTED",
      `Failed to extract page data for ${context}`,
    )
  }

  try {
    return JSON.parse(json) as T
  } catch (error) {
    throw new StreamingCommunityError(
      "SITE_DATA_UNEXPECTED",
      `Failed to parse JSON data for ${context}`,
      error,
    )
  }
}

async function withApiUrl<T>(
  operation: (apiUrl: URL) => Promise<T>,
): Promise<T> {
  const initialUrl = await resolveApiURL()
  try {
    return await operation(initialUrl)
  } catch (error) {
    let refreshedUrl: URL
    try {
      refreshedUrl = await resolveApiURL({ forceRefresh: true })
    } catch {
      throw error
    }

    if (refreshedUrl.origin === initialUrl.origin) {
      throw error
    }

    return await operation(refreshedUrl)
  }
}

export type SCImage = {
  filename: string
  type: "poster" | "cover" | "cover_mobile" | "background" | "logo"
}

export const SCGenres = {
  drama: 1,
  crime: 2,
  action: 4,
  thriller: 5,
  mystery: 6,
  horror: 7,
  fantasy: 8,
  war: 9,
  science_fiction: 10,
  adventure: 11,
  comedy: 12,
  action_adventure: 13,
  musical: 14,
  romantic: 15,
  family: 16,
  animation: 19,
  documentary: 24,
  korean_drama: 26,
}

export type SCShowType = "movie" | "tv"

export type SCShowEntry = {
  name: string
  id: number
  slug: string
  type: SCShowType
  last_air_date?: string // YYYY-MM-DD
  images: SCImage[]
  translations: SCShowEntryTranslationItem[]
}

export type SCShowTranslationKey =
  | "last_air_date"
  | "name"
  | "plot"
  | "release_date"

export type SCShowEntryTranslationItem = {
  locale: string
  key: SCShowTranslationKey | string
  value: string
}

export function findTranslation(
  entry: SCShowEntry,
  key: SCShowTranslationKey,
  locale: string,
): SCShowEntryTranslationItem | undefined {
  return entry.translations.find((t) => t.key === key && t.locale === locale)
}

export type SCShow = {
  name: string
  plot: string
  type: SCShowType
  release_date: string
  status?: string
  seasons_count: number // Number of seasons, or 0 if the type is 'movie'
  seasons?: SCSeason[]
  genres: { name: string }[]
  runtime?: number // minutes
  score?: number | string
  images: SCImage[]
  imdb_id?: string
  tmdb_id?: number
  related?: SCShowEntry[]
}

export type SCSeason = {
  number: number
  name?: string
}

export type SCEpisode = {
  id: number
  number: number
  name?: string
  plot?: string
  duration?: number
  images: SCImage[]
}

export type SCArchiveRequest = {
  sorting: "score" | "views" | "release_date" | "last_air_date"
  type?: SCShowType
  genres?: number[]
  year?: number
  minimumViews?: "25k" | "50k" | "75k" | "100k" | "250k" | "500k" | "1M"
  service?: "apple" | "disney" | "netflix" | "prime" | "now"
  maximumPagesToFetch?: number
}

export type SCVideoAsset = {
  url: string
  referer: string
}

export function findImageURL(
  images: SCImage[],
  type: SCImage["type"],
  apiURL: URL | undefined = getCurrentApiURL(),
): string | undefined {
  const filename = images.find((img) => img.type === type)?.filename
  if (!filename || !apiURL) {
    return undefined
  }
  return new URL(`/images/${filename}`, getCdnOrigin(apiURL)).toString()
}

export async function fetchShowsFromArchive(
  request: SCArchiveRequest,
): Promise<SCShowEntry[]> {
  type JSONData = {
    props: {
      titles: SCShowEntry[]
    }
  }

  function createEndpoint(
    request: SCArchiveRequest,
    page: number,
    apiUrl: URL,
  ): URL {
    const endpoint = new URL(`it/archive`, apiUrl)
    if (request.sorting !== "release_date") {
      endpoint.searchParams.append("sort", request.sorting)
    }
    if (request.type) {
      endpoint.searchParams.append("type", request.type)
    }
    if (request.genres && request.genres.length > 0) {
      for (const genre of request.genres) {
        endpoint.searchParams.append("genre[]", genre.toString())
      }
    }
    if (request.year) {
      endpoint.searchParams.append("year", request.year.toString())
    }
    if (request.minimumViews) {
      // Convert string view values to their numeric representation
      const viewsMap: Record<
        NonNullable<SCArchiveRequest["minimumViews"]>,
        string
      > = {
        "25k": "25000",
        "50k": "50000",
        "75k": "75000",
        "100k": "100000",
        "250k": "250000",
        "500k": "500000",
        "1M": "1000000",
      }
      endpoint.searchParams.append("views", viewsMap[request.minimumViews])
    }
    if (request.service) {
      endpoint.searchParams.append("service", request.service)
    }
    if (page > 0) {
      endpoint.searchParams.append("page", (page + 1).toString())
    }
    return endpoint
  }

  const maximumPagesToFetch = request.maximumPagesToFetch ?? 1
  let pageToFetch = 0
  let shows: SCShowEntry[] = []

  while (pageToFetch < maximumPagesToFetch) {
    const data = await withApiUrl(async (apiUrl) => {
      const endpoint = createEndpoint(request, pageToFetch, apiUrl)

      const html = await fetchHTMLDocument(endpoint)
      const data = extractInertiaPageData<JSONData>(html, "archive")
      if (!Array.isArray(data?.props?.titles)) {
        throw new StreamingCommunityError(
          "SITE_DATA_UNEXPECTED",
          "Archive response is missing titles list",
        )
      }

      return data
    })

    shows.push(...data.props.titles)
    pageToFetch++

    if (data.props.titles.length < 60) {
      break
    }
  }

  // Remove duplicate shows by id
  const seen = new Set()

  return shows.filter((show) => {
    if (seen.has(show.id)) {
      return false
    } else {
      seen.add(show.id)
      return true
    }
  })
}

export async function fetchShowsByQuery(query: string): Promise<SCShowEntry[]> {
  type JSONData = {
    props: {
      titles: SCShowEntry[]
    }
  }

  return withApiUrl(async (apiUrl) => {
    const endpoint = new URL(`it/search`, apiUrl)
    endpoint.searchParams.append("q", query)
    const html = await fetchHTMLDocument(endpoint)

    const data = extractInertiaPageData<JSONData>(html, "search")
    if (!Array.isArray(data?.props?.titles)) {
      throw new StreamingCommunityError(
        "SITE_DATA_UNEXPECTED",
        "Search response is missing titles list",
      )
    }

    return data.props.titles
  })
}

export async function fetchShow(id: string): Promise<SCShow> {
  type JSONData = {
    component?: string
    props?: {
      status?: number
      title?: Omit<SCShow, "related">
      sliders?: {
        name: string
        titles: SCShowEntry[]
      }[]
    }
  }

  return withApiUrl(async (apiUrl) => {
    const endpoint = new URL(`it/titles/${id}`, apiUrl)
    const html = await fetchHTMLDocument(endpoint)

    const data = extractInertiaPageData<JSONData>(html, `show ${id}`)
    const show = data?.props?.title
    if (!show) {
      if (
        data?.component?.toLowerCase().includes("error") ||
        data?.props?.status === 404
      ) {
        throw new StreamingCommunityError(
          "CONTENT_NOT_FOUND",
          `Show not found: ${id}`,
        )
      }
      throw new StreamingCommunityError(
        "SITE_DATA_UNEXPECTED",
        `Show response is missing title data for ${id}`,
      )
    }

    const related = data.props?.sliders?.find((s) => s.name === "related")?.titles

    return { ...show, related } satisfies SCShow
  })
}

export async function fetchEpisodes(
  id: string,
  season: number,
): Promise<SCEpisode[]> {
  type JSONData = {
    props?: {
      loadedSeason?: {
        episodes?: SCEpisode[]
      } | null
    }
  }

  return withApiUrl(async (apiUrl) => {
    const endpoint = new URL(`it/titles/${id}/season-${season}`, apiUrl)
    const html = await fetchHTMLDocument(endpoint)

    const data = extractInertiaPageData<JSONData>(
      html,
      `episodes for ${id} season ${season}`,
    )
    const loadedSeason = data?.props?.loadedSeason
    if (!loadedSeason) {
      throw new StreamingCommunityError(
        "CONTENT_NOT_FOUND",
        `Season ${season} not found for ${id}`,
      )
    }

    if (!Array.isArray(loadedSeason.episodes)) {
      throw new StreamingCommunityError(
        "SITE_DATA_UNEXPECTED",
        `Episodes response is missing episodes list for ${id} season ${season}`,
      )
    }

    return loadedSeason.episodes
  })
}

function normalizeIframeMediaId(id: string): string {
  const trimmed = id.trim()
  const [pathPart, queryPart] = trimmed.split("?", 2)
  const [showId] = pathPart.split("-")
  if (!showId) {
    throw new StreamingCommunityError(
      "INVALID_MEDIA_ID",
      `Invalid video asset ID: ${id}`,
    )
  }
  return queryPart ? `${showId}?${queryPart}` : showId
}

function getOriginReferer(url: URL): string {
  const origin =
    url.origin && url.origin !== "null"
      ? url.origin
      : `${url.protocol}//${url.host}`
  return `${origin.replace(/\/+$/, "")}/`
}

function resolveIframeURL(raw: string, apiUrl: URL): URL {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return new URL(raw)
  }
  if (raw.startsWith("//")) {
    return new URL(`${apiUrl.protocol}${raw}`)
  }
  return new URL(raw, apiUrl)
}

export async function fetchVideoAssets(id: string): Promise<SCVideoAsset[]> {
  const normalizedId = normalizeIframeMediaId(id)
  const { apiUrl, iframeURL } = await withApiUrl(async (apiUrl) => {
    const endpoint = new URL(`it/iframe/${normalizedId}`, apiUrl)
    const html = await fetchHTMLDocument(endpoint, {
      referer: getOriginReferer(apiUrl),
    })

    const rawIframeURL = html("iframe").attr("src")?.trim()
    if (!rawIframeURL) {
      const htmlIssue = detectHtmlIssueCode(html)
      throw new StreamingCommunityError(
        htmlIssue ?? "VIDEO_SOURCE_MISSING",
        "Failed to find video request URL",
      )
    }

    let iframeURL: URL
    try {
      iframeURL = resolveIframeURL(rawIframeURL, apiUrl)
    } catch (error) {
      throw new StreamingCommunityError(
        "VIDEO_SOURCE_INVALID",
        `Invalid video iframe URL: ${rawIframeURL}`,
        error,
      )
    }

    return {
      apiUrl,
      iframeURL,
    }
  })

  const playlistURLs = await fetchVixcloudPlaylists(iframeURL, {
    referer: getOriginReferer(apiUrl),
  })

  if (playlistURLs.length === 0) {
    throw new StreamingCommunityError(
      "VIDEO_STREAM_NOT_FOUND",
      "No playable video streams found",
    )
  }

  const playlistReferer = getOriginReferer(iframeURL)
  return playlistURLs.map((playlistURL) => ({
    url: playlistURL.toString(),
    referer: playlistReferer,
  }))
}
