import {
  type CheerioAPI,
  fetchHTMLDocument,
  isBotProtectionHtml,
} from "@hachi/html-scraper"
import { fetchVixcloudPlaylists } from "@hachi/vixcloud-scraper"
import { AnimeUnityError, detectHtmlIssueCode } from "../errors"
import {
  extractAnimeUnityOrigin,
  getApiUrl,
  getOriginReferer,
} from "./api-url"

export type AULanguage = "ita" | "jpn" | "chn" | "kor" | "eng" | string
export type AUShowType =
  | "tv"
  | "movie"
  | "ova"
  | "ona"
  | "tv_short"
  | "special"
  | string
export type AUShowStatus =
  | "ongoing"
  | "completed"
  | "upcoming"
  | "dropped"
  | string
export type AUSeason = "winter" | "spring" | "summer" | "fall" | string
export type AUSortBy =
  | "title_az"
  | "title_za"
  | "latest"
  | "members"
  | "score"
  | "views"
export type AUTopPeriod = "day" | "week" | "month"

export type AUAnimeImages = {
  banner?: string | null
  cover?: string | null
  poster?: string | null
  logo?: string | null
}

export type AUAnimeImageVariants = {
  banner?: Record<string, string> | null
  cover?: Record<string, string> | null
  poster?: Record<string, string> | null
  logo?: Record<string, string> | null
}

export type AUAnimeVariant = {
  language: AULanguage
  status?: AUShowStatus | null
  airing_day?: string | null
  episodes_count?: number | null
}

export type AUAnime = {
  id: number
  slug: string
  title: string
  title_ja?: string | null
  title_it?: string | null
  type: AUShowType
  season?: AUSeason | null
  year?: number | null
  total_episodes?: number | null
  episode_runtime?: number | null
  default_status?: AUShowStatus | null
  score?: string | number | null
  views?: number | null
  images?: AUAnimeImages | null
  image_variants?: AUAnimeImageVariants | null
  variants?: AUAnimeVariant[] | null
  genres?: {
    id: number
    name: string
  }[] | null
  plot?: string | null
  mal_id?: number | null
  anilist_id?: number | null
}

export type AUEpisodeVideo = {
  id: number
  language: AULanguage
  runtime?: number | null
  scws_id: number
  is_hidden?: boolean
}

export type AUEpisode = {
  id: number
  number: string
  seq_number_start?: number | null
  seq_number_end?: number | null
  is_filler?: boolean
  videos?: AUEpisodeVideo[]
}

export type AULoadedEpisodes = {
  episodes: AUEpisode[]
  start?: number
  tab_size?: number
  total?: number
  offset?: number
}

export type AUShowPageData = {
  anime: AUAnime
  episode?: AUEpisode | null
  video?: AUEpisodeVideo | null
  loadedEpisodes?: AULoadedEpisodes | null
  relatedAnimes?: AUAnime[] | null
  recommendedAnimes?: AUAnime[] | null
  embedUrl?: string | null
  resolvedApiUrl?: URL
}

export type AUVideoAsset = {
  url: string
  referer: string
  language?: AULanguage
  server?: string
}

export type ParsedAUShowId = {
  baseId: string
  numericId: number
  slug: string
  requestedLanguage?: AULanguage
  isLegacyItaSlug: boolean
}

type InertiaPage<T> = {
  component?: string
  props?: T & {
    status?: number
    ziggy?: {
      location?: string
    }
  }
}

export type AUArchiveOptions = {
  page?: number
  source?: "archive" | "top-anime"
  sortBy?: AUSortBy
  period?: AUTopPeriod
  type?: AUShowType
  language?: AULanguage
  query?: string
}

function getHeaderCaseInsensitive(
  headers: unknown,
  name: string,
): string | undefined {
  if (!headers || typeof headers !== "object") {
    return undefined
  }

  const headerObj = headers as { get?: unknown }
  if (typeof headerObj.get === "function") {
    try {
      const value = (headerObj.get as (k: string) => unknown)(name)
      return typeof value === "string" ? value : undefined
    } catch {
      return undefined
    }
  }

  const target = name.toLowerCase()
  const record = headers as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === target) {
      const value = record[key]
      return typeof value === "string" ? value : undefined
    }
  }

  return undefined
}

async function readResponseTextSafely(response: Response): Promise<string> {
  if (!response || typeof response.text !== "function") {
    return ""
  }

  try {
    const text = await response.text()
    return typeof text === "string" ? text : ""
  } catch {
    return ""
  }
}

function isTimeoutError(error: unknown): boolean {
  if (error && typeof error === "object" && "name" in error) {
    const name = (error as { name?: unknown }).name
    if (name === "AbortError" || name === "TimeoutError") {
      return true
    }
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error &&
            typeof error === "object" &&
            "message" in error &&
            typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : ""

  return /\btimed?\s*out\b|code=-1001/i.test(message)
}

function appendQueryParam(
  url: URL,
  key: string,
  value: string,
): URL {
  if (typeof url.searchParams?.append === "function") {
    url.searchParams.append(key, value)
    return url
  }

  const raw = url.toString()
  const hashIndex = raw.indexOf("#")
  const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex)
  const hashPart = hashIndex === -1 ? "" : raw.slice(hashIndex)
  const separator = beforeHash.includes("?") ? "&" : "?"
  return new URL(
    `${beforeHash}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hashPart}`,
  )
}

function parseQueryParam(queryString: string, targetKey: string): string | undefined {
  if (!queryString) {
    return undefined
  }

  for (const pair of queryString.split("&")) {
    if (!pair) {
      continue
    }
    const eqIndex = pair.indexOf("=")
    const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex)
    const rawValue = eqIndex === -1 ? "" : pair.slice(eqIndex + 1)

    let key = rawKey
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "))
    } catch {
      // Keep raw key
    }

    if (key === targetKey) {
      try {
        const decoded = decodeURIComponent(rawValue.replace(/\+/g, " ")).trim()
        return decoded || undefined
      } catch {
        const trimmed = rawValue.trim()
        return trimmed || undefined
      }
    }
  }

  return undefined
}

export function extractInertiaPageData<T>(
  html: CheerioAPI,
  context: string,
): InertiaPage<T> {
  const json = html("#app").attr("data-page")
  if (!json) {
    const htmlIssue = detectHtmlIssueCode(html)
    throw new AnimeUnityError(
      htmlIssue ?? "SITE_DATA_UNEXPECTED",
      `Failed to extract page data for ${context}`,
    )
  }

  let parsed: InertiaPage<T>
  try {
    parsed = JSON.parse(json) as InertiaPage<T>
  } catch (error) {
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Failed to parse JSON data for ${context}`,
      error,
    )
  }

  return parsed
}

async function fetchAUJson<T>(endpoint: URL, context: string): Promise<T> {
  const apiUrl = getApiUrl()
  const url = endpoint.toString()
  let response: Response

  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "Accept-Language": "it-IT,it;q=0.9,en-US;q=0.8",
        Referer: getOriginReferer(apiUrl),
      },
    })
  } catch (error) {
    const code = isTimeoutError(error) ? "SITE_TIMEOUT" : "SITE_UNREACHABLE"
    throw new AnimeUnityError(
      code,
      `Failed to fetch JSON for ${context} from ${url}`,
      error,
    )
  }

  if (!response.ok) {
    let isBotProtection =
      getHeaderCaseInsensitive(
        response.headers,
        "cf-mitigated",
      )?.toLowerCase() === "challenge"

    if (
      !isBotProtection &&
      (response.status === 403 ||
        response.status === 429 ||
        response.status === 503)
    ) {
      const body = await readResponseTextSafely(response)
      isBotProtection = isBotProtectionHtml(body)
    }

    if (isBotProtection || response.status === 403) {
      throw new AnimeUnityError(
        "SITE_ACCESS_BLOCKED",
        `Access blocked for ${context}: ${response.status}`,
      )
    }
    if (response.status === 429) {
      throw new AnimeUnityError(
        "RATE_LIMITED",
        `Rate limited for ${context}: ${response.status}`,
      )
    }
    if (response.status === 404 || response.status === 410) {
      throw new AnimeUnityError(
        "CONTENT_NOT_FOUND",
        `Not found for ${context}: ${response.status}`,
      )
    }
    throw new AnimeUnityError(
      "SITE_UNAVAILABLE",
      `Failed to fetch ${context}: ${response.status}`,
    )
  }

  const text = await readResponseTextSafely(response)
  if (!text) {
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Empty JSON response for ${context}`,
    )
  }

  try {
    return JSON.parse(text) as T
  } catch (error) {
    if (isBotProtectionHtml(text)) {
      throw new AnimeUnityError(
        "SITE_ACCESS_BLOCKED",
        `Bot protection challenge returned for ${context}`,
        error,
      )
    }
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Failed to parse JSON response for ${context}`,
      error,
    )
  }
}

export function resolveEmbedUrl(raw: string, apiUrl: URL): URL {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new AnimeUnityError(
      "VIDEO_SOURCE_INVALID",
      "Empty video embed URL",
    )
  }

  try {
    let parsed: URL
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      parsed = new URL(trimmed)
    } else if (trimmed.startsWith("//")) {
      parsed = new URL(`${apiUrl.protocol}${trimmed}`)
    } else {
      parsed = new URL(trimmed, apiUrl)
    }

    if (
      parsed.href === "about:blank" ||
      (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    ) {
      throw new AnimeUnityError(
        "VIDEO_SOURCE_INVALID",
        `Invalid video embed URL: ${raw}`,
      )
    }

    return parsed
  } catch (error) {
    if (error instanceof AnimeUnityError) {
      throw error
    }
    throw new AnimeUnityError(
      "VIDEO_SOURCE_INVALID",
      `Invalid video embed URL: ${raw}`,
      error,
    )
  }
}

export function parseAUShowId(rawId: string): ParsedAUShowId {
  const trimmed = rawId.trim()
  if (!trimmed) {
    throw new AnimeUnityError("INVALID_MEDIA_ID", `Invalid show ID: ${rawId}`)
  }

  const [beforeQuery, queryString = ""] = trimmed.split("?", 2)
  const baseId = beforeQuery.trim().replace(/^\/+|\/+$/g, "")
  const dashIndex = baseId.indexOf("-")
  const numericPart = dashIndex === -1 ? baseId : baseId.slice(0, dashIndex)
  const slug = dashIndex === -1 ? "" : baseId.slice(dashIndex + 1)

  if (!/^\d+$/.test(numericPart)) {
    throw new AnimeUnityError("INVALID_MEDIA_ID", `Invalid show ID: ${rawId}`)
  }

  const numericId = Number(numericPart)
  if (!Number.isSafeInteger(numericId) || numericId <= 0) {
    throw new AnimeUnityError("INVALID_MEDIA_ID", `Invalid show ID: ${rawId}`)
  }

  const rawLang = parseQueryParam(queryString, "lang")
  const requestedLanguage = rawLang ? rawLang.toLowerCase() : undefined
  const isLegacyItaSlug = !requestedLanguage && /-ita$/i.test(baseId)

  return {
    baseId,
    numericId,
    slug,
    requestedLanguage,
    isLegacyItaSlug,
  }
}

export function getPrimaryVariantLanguage(
  anime: Pick<AUAnime, "variants">,
): AULanguage | undefined {
  const variants = anime.variants
  if (!Array.isArray(variants) || variants.length === 0) {
    return undefined
  }

  const jpn = variants.find((v) => v.language?.toLowerCase() === "jpn")
  if (jpn) {
    return jpn.language.toLowerCase()
  }

  const nonIta = variants.find((v) => v.language?.toLowerCase() !== "ita")
  if (nonIta) {
    return nonIta.language.toLowerCase()
  }

  return variants[0].language?.toLowerCase()
}

export function orderAULanguages(
  languages: AULanguage[],
  preferredLanguage?: AULanguage,
  primaryLanguage?: AULanguage,
): AULanguage[] {
  const seen = new Set<string>()
  const unique: AULanguage[] = []

  for (const language of languages) {
    const normalized = language?.trim().toLowerCase()
    if (!normalized || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    unique.push(normalized)
  }

  if (unique.length <= 1) {
    return unique
  }

  const normalizedPreferred = preferredLanguage?.trim().toLowerCase()
  const normalizedPrimary =
    primaryLanguage?.trim().toLowerCase() ??
    unique.find((l) => l === "jpn") ??
    unique.find((l) => l !== "ita") ??
    unique[0]

  const rank = (lang: AULanguage): number => {
    if (normalizedPreferred && lang === normalizedPreferred) return 0
    if (lang === normalizedPrimary) return 1
    if (lang === "ita") return 2
    return 3
  }

  const originalIndex = new Map<AULanguage, number>()
  unique.forEach((lang, idx) => originalIndex.set(lang, idx))

  return unique.slice().sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    return (originalIndex.get(a) ?? 0) - (originalIndex.get(b) ?? 0)
  })
}

export function orderEpisodeVideos(
  videos: AUEpisodeVideo[] | undefined,
  primaryLanguage?: AULanguage,
  preferredLanguage?: AULanguage,
): AUEpisodeVideo[] {
  if (!Array.isArray(videos) || videos.length === 0) {
    return []
  }

  const visible = videos.filter((v) => !v.is_hidden)
  if (visible.length <= 1) {
    return visible
  }

  const orderedLanguages = orderAULanguages(
    visible.map((v) => v.language),
    preferredLanguage,
    primaryLanguage,
  )
  const langRank = new Map<string, number>()
  orderedLanguages.forEach((lang, idx) => langRank.set(lang, idx))

  return visible
    .map((video, index) => ({ video, index }))
    .sort((a, b) => {
      const rankA =
        langRank.get(a.video.language?.trim().toLowerCase() ?? "") ??
        orderedLanguages.length
      const rankB =
        langRank.get(b.video.language?.trim().toLowerCase() ?? "") ??
        orderedLanguages.length
      if (rankA !== rankB) return rankA - rankB
      return a.index - b.index
    })
    .map(({ video }) => video)
}

export function formatAUShowId(
  anime: Pick<AUAnime, "id" | "slug">,
): string {
  return `${anime.id}-${anime.slug}`
}

export function pickPlayableVideo(
  videos: AUEpisodeVideo[] | undefined,
  preferredLanguage?: AULanguage,
  allowFallback: boolean = true,
): AUEpisodeVideo | undefined {
  if (!Array.isArray(videos) || videos.length === 0) {
    return undefined
  }

  const visible = videos.filter((v) => !v.is_hidden)
  if (visible.length === 0) {
    return undefined
  }

  if (preferredLanguage) {
    const normalized = preferredLanguage.toLowerCase()
    const exactMatch = visible.find(
      (v) => v.language?.toLowerCase() === normalized,
    )
    if (exactMatch) {
      return exactMatch
    }
    if (!allowFallback) {
      return undefined
    }
  }

  return visible[0]
}

export function selectBestImageVariant(
  variants?: Record<string, string> | null,
): string | undefined {
  if (!variants || typeof variants !== "object") {
    return undefined
  }

  let bestNumericSize = -1
  let bestNumericUrl: string | undefined
  let lastValidUrl: string | undefined

  for (const [key, value] of Object.entries(variants)) {
    if (typeof value !== "string") {
      continue
    }
    const trimmed = value.trim()
    if (!trimmed) {
      continue
    }
    lastValidUrl = trimmed

    const numericSize = Number(key)
    if (Number.isFinite(numericSize) && numericSize > bestNumericSize) {
      bestNumericSize = numericSize
      bestNumericUrl = trimmed
    }
  }

  return bestNumericUrl ?? lastValidUrl
}

function normalizeAnimeImages(anime: AUAnime): AUAnime {
  const coverVariant = selectBestImageVariant(anime.image_variants?.cover) ?? null
  const existingImages = anime.images ?? null

  if (!existingImages && coverVariant === null) {
    return anime
  }

  return {
    ...anime,
    images: {
      ...(existingImages ?? {}),
      cover: coverVariant,
    },
  }
}

export async function fetchAUShowsByQuery(query: string): Promise<AUAnime[]> {
  const trimmed = query.trim()
  if (!trimmed) {
    return []
  }

  const endpoint = appendQueryParam(
    new URL("api/search", getApiUrl()),
    "q",
    trimmed,
  )
  const payload = await fetchAUJson<{ data?: AUAnime[] }>(
    endpoint,
    `search "${trimmed}"`,
  )

  if (!Array.isArray(payload?.data)) {
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Search response is missing data array for "${trimmed}"`,
    )
  }

  return payload.data.map(normalizeAnimeImages)
}

export async function fetchAUShowsFromArchive(
  options: AUArchiveOptions = {},
): Promise<AUAnime[]> {
  const path = options.source === "top-anime" ? "api/top-anime" : "api/archive"
  let endpoint = new URL(path, getApiUrl())

  if (options.page && options.page > 1) {
    endpoint = appendQueryParam(endpoint, "page", options.page.toString())
  }
  if (options.sortBy) {
    endpoint = appendQueryParam(endpoint, "sort_by", options.sortBy)
  }
  if (options.period) {
    endpoint = appendQueryParam(endpoint, "period", options.period)
  }
  if (options.type) {
    endpoint = appendQueryParam(endpoint, "type", options.type)
  }
  if (options.language) {
    endpoint = appendQueryParam(endpoint, "language", options.language)
  }
  if (options.query) {
    endpoint = appendQueryParam(endpoint, "query", options.query)
  }

  const payload = await fetchAUJson<{ data?: AUAnime[] }>(endpoint, path)
  if (!Array.isArray(payload?.data)) {
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `${path} response is missing data array`,
    )
  }

  return payload.data.map(normalizeAnimeImages)
}

async function fetchAUShowPageByPath(
  path: string,
  context: string,
): Promise<AUShowPageData> {
  const apiUrl = getApiUrl()
  const endpoint = new URL(path, apiUrl)
  const html = await fetchHTMLDocument(endpoint, {
    referer: getOriginReferer(apiUrl),
  })

  const page = extractInertiaPageData<AUShowPageData>(html, context)
  const anime = page?.props?.anime

  if (!anime) {
    if (
      page?.component?.toLowerCase().includes("error") ||
      page?.props?.status === 404
    ) {
      throw new AnimeUnityError(
        "CONTENT_NOT_FOUND",
        `Show not found: ${path}`,
      )
    }
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Show response is missing anime data for ${path}`,
    )
  }

  const resolvedApiUrl = extractAnimeUnityOrigin(page?.props?.ziggy?.location)

  return {
    anime: normalizeAnimeImages(anime),
    episode: page.props?.episode ?? null,
    video: page.props?.video ?? null,
    loadedEpisodes: page.props?.loadedEpisodes ?? null,
    relatedAnimes: Array.isArray(page.props?.relatedAnimes)
      ? page.props.relatedAnimes.map(normalizeAnimeImages)
      : null,
    recommendedAnimes: Array.isArray(page.props?.recommendedAnimes)
      ? page.props.recommendedAnimes.map(normalizeAnimeImages)
      : null,
    embedUrl: page.props?.embedUrl ?? null,
    resolvedApiUrl,
  }
}

export async function fetchAUShowPage(
  baseId: string,
): Promise<AUShowPageData> {
  return fetchAUShowPageByPath(`anime/${baseId}`, `show ${baseId}`)
}

export async function fetchAUShowEpisodes(options: {
  showId: number
  start?: number
}): Promise<AUEpisode[]> {
  const start = options.start ?? 1
  const endpoint = appendQueryParam(
    new URL(`api/anime/${options.showId}/episodes`, getApiUrl()),
    "start",
    start.toString(),
  )

  const payload = await fetchAUJson<{ episodes?: AUEpisode[] }>(
    endpoint,
    `episodes for show ${options.showId} start=${start}`,
  )

  if (!Array.isArray(payload?.episodes)) {
    throw new AnimeUnityError(
      "SITE_DATA_UNEXPECTED",
      `Episodes response is missing episodes array for show ${options.showId}`,
    )
  }

  return payload.episodes
}

export async function fetchAUVideoEmbedUrl(
  baseId: string,
  videoId?: number,
  apiUrlOverride?: URL,
): Promise<{ apiUrl: URL; embedUrl: URL }> {
  const apiUrl = apiUrlOverride ?? getApiUrl()
  const path =
    videoId !== undefined ? `anime/${baseId}/${videoId}` : `anime/${baseId}`
  const endpoint = new URL(path, apiUrl)

  const html = await fetchHTMLDocument(endpoint, {
    referer: getOriginReferer(apiUrl),
  })

  const page = extractInertiaPageData<AUShowPageData>(html, `video ${path}`)
  if (
    page?.component?.toLowerCase().includes("error") ||
    page?.props?.status === 404
  ) {
    throw new AnimeUnityError(
      "CONTENT_NOT_FOUND",
      `Video page not found: ${path}`,
    )
  }

  const rawEmbedUrl = page?.props?.embedUrl?.trim()
  if (!rawEmbedUrl) {
    const htmlIssue = detectHtmlIssueCode(html)
    throw new AnimeUnityError(
      htmlIssue ?? "VIDEO_SOURCE_MISSING",
      `Embed URL missing for ${path}`,
    )
  }

  const resolvedApiUrl =
    extractAnimeUnityOrigin(page?.props?.ziggy?.location) ?? apiUrl
  return {
    apiUrl: resolvedApiUrl,
    embedUrl: resolveEmbedUrl(rawEmbedUrl, resolvedApiUrl),
  }
}

function collectCandidateVideos(page: AUShowPageData): AUEpisodeVideo[] {
  const byId = new Map<number, AUEpisodeVideo>()
  const baseVideos =
    page.episode?.videos ?? page.loadedEpisodes?.episodes?.[0]?.videos ?? []

  for (const video of baseVideos) {
    if (video && typeof video.id === "number") {
      byId.set(video.id, video)
    }
  }

  if (page.video && typeof page.video.id === "number" && !byId.has(page.video.id)) {
    byId.set(page.video.id, page.video)
  }

  return Array.from(byId.values())
}

type ResolvedEmbedTarget = {
  language?: AULanguage
  apiUrl: URL
  embedUrl: URL
}

export async function fetchAUVideoAssets(
  mediaId: string,
): Promise<AUVideoAsset[]> {
  const trimmed = mediaId.trim()
  if (!trimmed) {
    throw new AnimeUnityError(
      "INVALID_MEDIA_ID",
      `Invalid media ID: ${mediaId}`,
    )
  }

  const slashIndex = trimmed.indexOf("/")
  let parsedShow: ParsedAUShowId
  let page: AUShowPageData

  if (slashIndex !== -1) {
    const showPart = trimmed.slice(0, slashIndex)
    const videoPart = trimmed.slice(slashIndex + 1).trim()
    parsedShow = parseAUShowId(showPart)

    if (!/^\d+$/.test(videoPart)) {
      throw new AnimeUnityError(
        "INVALID_MEDIA_ID",
        `Invalid episode video ID in media ID: ${mediaId}`,
      )
    }
    const videoId = Number(videoPart)
    if (!Number.isSafeInteger(videoId) || videoId <= 0) {
      throw new AnimeUnityError(
        "INVALID_MEDIA_ID",
        `Invalid episode video ID in media ID: ${mediaId}`,
      )
    }

    const path = `anime/${parsedShow.baseId}/${videoId}`
    page = await fetchAUShowPageByPath(path, `video ${path}`)
  } else {
    parsedShow = parseAUShowId(trimmed)
    page = await fetchAUShowPage(parsedShow.baseId)
  }

  const currentApiUrl = page.resolvedApiUrl ?? getApiUrl()
  const pageEmbedUrl = page.embedUrl?.trim()
  const primaryLanguage = getPrimaryVariantLanguage(page.anime)
  const preferredLanguage =
    parsedShow.requestedLanguage ??
    (parsedShow.isLegacyItaSlug ? "ita" : undefined)

  const orderedVideos = orderEpisodeVideos(
    collectCandidateVideos(page),
    primaryLanguage,
    preferredLanguage,
  )

  const embedTargets: ResolvedEmbedTarget[] = []
  let firstError: unknown = undefined

  if (orderedVideos.length === 0) {
    if (!pageEmbedUrl) {
      throw new AnimeUnityError(
        "VIDEO_SOURCE_MISSING",
        `No playable video found for ${mediaId}`,
      )
    }
    embedTargets.push({
      language: page.video?.language?.toLowerCase(),
      apiUrl: currentApiUrl,
      embedUrl: resolveEmbedUrl(pageEmbedUrl, currentApiUrl),
    })
  } else {
    const canonicalBaseId = formatAUShowId(page.anime)
    const embedResults = await Promise.allSettled(
      orderedVideos.map(async (video): Promise<ResolvedEmbedTarget> => {
        const language = video.language?.toLowerCase()
        if (pageEmbedUrl && page.video?.id === video.id) {
          return {
            language,
            apiUrl: currentApiUrl,
            embedUrl: resolveEmbedUrl(pageEmbedUrl, currentApiUrl),
          }
        }
        const resolved = await fetchAUVideoEmbedUrl(
          canonicalBaseId,
          video.id,
          currentApiUrl,
        )
        return {
          language,
          apiUrl: resolved.apiUrl,
          embedUrl: resolved.embedUrl,
        }
      }),
    )

    for (let i = 0; i < embedResults.length; i++) {
      const result = embedResults[i]
      if (result.status === "fulfilled") {
        embedTargets.push(result.value)
      } else {
        if (firstError === undefined) {
          firstError = result.reason
        }
        console.warn(
          `[AnimeUnity] Failed to resolve embed for video ${orderedVideos[i].id} (${orderedVideos[i].language}): ${result.reason}`,
        )
      }
    }
  }

  if (embedTargets.length === 0) {
    if (firstError !== undefined) {
      throw firstError
    }
    throw new AnimeUnityError(
      "VIDEO_SOURCE_MISSING",
      `No playable video embed found for ${mediaId}`,
    )
  }

  const playlistResults = await Promise.allSettled(
    embedTargets.map((target) =>
      fetchVixcloudPlaylists(target.embedUrl, {
        referer: getOriginReferer(target.apiUrl),
      }),
    ),
  )

  const assets: AUVideoAsset[] = []
  for (let i = 0; i < playlistResults.length; i++) {
    const target = embedTargets[i]
    const result = playlistResults[i]
    if (result.status === "fulfilled") {
      const playlistReferer = getOriginReferer(target.embedUrl)
      result.value.forEach((playlistURL, idx) => {
        assets.push({
          url: playlistURL.toString(),
          referer: playlistReferer,
          language: target.language,
          server: `Server ${idx + 1}`,
        })
      })
    } else {
      if (firstError === undefined) {
        firstError = result.reason
      }
      console.warn(
        `[AnimeUnity] Failed to fetch VixCloud playlists for ${target.language ?? "unknown"}: ${result.reason}`,
      )
    }
  }

  if (assets.length > 0) {
    return assets
  }

  if (firstError !== undefined) {
    throw firstError
  }

  throw new AnimeUnityError(
    "VIDEO_STREAM_NOT_FOUND",
    "No playable video streams found",
  )
}
