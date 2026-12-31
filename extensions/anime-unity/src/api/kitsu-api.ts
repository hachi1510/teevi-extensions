const API_URL = new URL(
  import.meta.env.VITE_KITSU_API_URL || "https://kitsu.io/api/edge/"
)

const KITSU_API_HEADERS: HeadersInit = {
  Accept: "application/vnd.api+json",
  "Content-Type": "application/vnd.api+json",
}

export const KITSU_PAGE_LIMIT = 20

export type KitsuImage = {
  original?: string
  tiny?: string
  small?: string
  medium?: string
  large?: string
}

export type KitsuShow = {
  id: string
  posterImage?: KitsuImage | null
  coverImage?: KitsuImage | null
  averageRating?: string | null
}

export type KitsuEpisode = {
  number: number
  title?: string
  thumbnail?: string
  overview?: string
  length?: number
}

export type KitsuSearchCriteria = {
  title?: string | null
  titleJa?: string | null
  year?: number | null
  season?: string | null
  type?: string | null
  episodesCount?: number | null
}

export type KitsuLookupIds = {
  mal?: number | null
  anilist?: number | null
  search?: KitsuSearchCriteria
}

type KitsuAnimeItem = {
  id?: string | number
  type?: string
  attributes?: {
    canonicalTitle?: string | null
    titles?: {
      en?: string | null
      en_us?: string | null
      en_jp?: string | null
      ja_jp?: string | null
    } | null
    abbreviatedTitles?: string[] | null
    startDate?: string | null
    subtype?: string | null
    episodeCount?: number | null
    posterImage?: KitsuImage | null
    coverImage?: KitsuImage | null
    averageRating?: string | null
  }
}

type KitsuMappingResponse = {
  data?: unknown[]
  included?: KitsuAnimeItem[]
}

type KitsuShowResponse = {
  data?: KitsuAnimeItem | null
}

type KitsuSearchResponse = {
  data?: KitsuAnimeItem[]
}

type KitsuEpisodesResponse = {
  data?: {
    attributes?: {
      number?: number
      canonicalTitle?: string | null
      titles?: {
        en?: string | null
        en_us?: string | null
        en_jp?: string | null
        ja_jp?: string | null
      } | null
      thumbnail?: KitsuImage | null
      synopsis?: string | null
      description?: string | null
      length?: number | null
    }
  }[]
}

function getBaseApiUrl(): string {
  const base = API_URL.toString()
  return base.endsWith("/") ? base : `${base}/`
}

async function fetchKitsuShowByExternalId(
  site: "anilist/anime" | "myanimelist/anime",
  externalId: number
): Promise<KitsuShow | null> {
  const url = `${getBaseApiUrl()}mappings?filter%5BexternalSite%5D=${encodeURIComponent(site)}&filter%5BexternalId%5D=${encodeURIComponent(String(externalId))}&include=item`

  const response = await fetch(url, {
    headers: KITSU_API_HEADERS,
  })

  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch Kitsu mapping (${response.status})`)
  }

  const payload = (await response.json()) as KitsuMappingResponse
  const included = Array.isArray(payload?.included) ? payload.included : []
  const item =
    included.find((entry) => entry?.type === "anime") ?? included[0]

  if (!item || item.id === undefined || item.id === null) {
    return null
  }

  return {
    id: String(item.id),
    posterImage: item.attributes?.posterImage ?? null,
    coverImage: item.attributes?.coverImage ?? null,
    averageRating: item.attributes?.averageRating ?? null,
  }
}

async function fetchKitsuShowById(
  kitsuId: number | string
): Promise<KitsuShow | null> {
  const url = `${getBaseApiUrl()}anime/${encodeURIComponent(String(kitsuId))}`
  const response = await fetch(url, {
    headers: KITSU_API_HEADERS,
  })

  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch show data from Kitsu API (${response.status})`)
  }

  const payload = (await response.json()) as KitsuShowResponse
  const item = payload?.data
  if (!item || item.id === undefined || item.id === null) {
    return null
  }

  return {
    id: String(item.id),
    posterImage: item.attributes?.posterImage ?? null,
    coverImage: item.attributes?.coverImage ?? null,
    averageRating: item.attributes?.averageRating ?? null,
  }
}

const SEASON_MONTHS: Record<string, number[]> = {
  winter: [12, 1, 2],
  inverno: [12, 1, 2],
  spring: [3, 4, 5],
  primavera: [3, 4, 5],
  summer: [6, 7, 8],
  estate: [6, 7, 8],
  fall: [9, 10, 11],
  autumn: [9, 10, 11],
  autunno: [9, 10, 11],
}

function normalizeTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(?:season|stagione)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function computeTitleScore(
  queryTitles: string[],
  candidateTitles: string[]
): number {
  let best = 0

  for (const query of queryTitles) {
    for (const candidate of candidateTitles) {
      if (query === candidate) {
        return 100
      }

      const shorter = query.length <= candidate.length ? query : candidate
      const longer = query.length <= candidate.length ? candidate : query
      if (shorter.length >= 4 && longer.includes(shorter)) {
        const score = 70 + Math.round(20 * (shorter.length / longer.length))
        if (score > best) {
          best = score
        }
        continue
      }

      const queryTokens = new Set(query.split(" ").filter(Boolean))
      const candidateTokens = new Set(candidate.split(" ").filter(Boolean))
      if (queryTokens.size === 0 || candidateTokens.size === 0) {
        continue
      }

      let shared = 0
      for (const token of queryTokens) {
        if (candidateTokens.has(token)) {
          shared++
        }
      }
      if (shared > 0) {
        const score = Math.round(
          (shared / Math.max(queryTokens.size, candidateTokens.size)) * 60
        )
        if (score > best) {
          best = score
        }
      }
    }
  }

  return best
}

function parseStartDate(
  startDate?: string | null
): { year?: number; month?: number } {
  if (!startDate || typeof startDate !== "string") {
    return {}
  }
  const match = startDate.match(/^(\d{4})(?:-(\d{2}))?/)
  if (!match) {
    return {}
  }
  const year = Number(match[1])
  const month = match[2] ? Number(match[2]) : undefined
  return {
    year: Number.isFinite(year) ? year : undefined,
    month: month && Number.isFinite(month) ? month : undefined,
  }
}

function normalizeSubtype(value?: string | null): string | undefined {
  if (!value || typeof value !== "string") {
    return undefined
  }
  const normalized = value.trim().toLowerCase()
  if (!normalized) {
    return undefined
  }
  return normalized === "tv_short" ? "tv" : normalized
}

function scoreKitsuCandidate(
  item: KitsuAnimeItem,
  criteria: KitsuSearchCriteria,
  queryTitles: string[]
): number {
  const attrs = item.attributes
  if (!attrs) {
    return -Infinity
  }

  const rawCandidateTitles = [
    attrs.canonicalTitle,
    attrs.titles?.en,
    attrs.titles?.en_us,
    attrs.titles?.en_jp,
    attrs.titles?.ja_jp,
    ...(Array.isArray(attrs.abbreviatedTitles) ? attrs.abbreviatedTitles : []),
  ]
  const candidateTitles = rawCandidateTitles
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map(normalizeTitle)
    .filter(Boolean)

  if (candidateTitles.length === 0) {
    return -Infinity
  }

  let score = computeTitleScore(queryTitles, candidateTitles)
  if (score < 55) {
    return -Infinity
  }

  const { year: candidateYear, month: candidateMonth } = parseStartDate(
    attrs.startDate
  )
  if (
    typeof criteria.year === "number" &&
    criteria.year > 0 &&
    candidateYear !== undefined
  ) {
    const diff = Math.abs(candidateYear - criteria.year)
    if (diff === 0) {
      score += 40
    } else if (diff === 1) {
      score += 5
    } else {
      score -= 80
    }
  }

  if (criteria.season && candidateMonth !== undefined) {
    const expectedMonths = SEASON_MONTHS[criteria.season.trim().toLowerCase()]
    if (expectedMonths) {
      score += expectedMonths.includes(candidateMonth) ? 15 : -10
    }
  }

  const expectedType = normalizeSubtype(criteria.type)
  const candidateType = normalizeSubtype(attrs.subtype)
  if (expectedType && candidateType) {
    score += expectedType === candidateType ? 15 : -15
  }

  if (
    typeof criteria.episodesCount === "number" &&
    criteria.episodesCount > 0 &&
    typeof attrs.episodeCount === "number" &&
    attrs.episodeCount > 0
  ) {
    const epDiff = Math.abs(attrs.episodeCount - criteria.episodesCount)
    if (epDiff === 0) {
      score += 15
    } else if (epDiff === 1) {
      score += 5
    } else {
      score -= 10
    }
  }

  return score
}

export async function searchKitsuShow(
  criteria: KitsuSearchCriteria
): Promise<KitsuShow | null> {
  const rawQueries = [criteria.title, criteria.titleJa]
    .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
    .map((q) => q.trim())

  const uniqueQueries = Array.from(new Set(rawQueries))
  if (uniqueQueries.length === 0) {
    return null
  }

  const queryTitles = Array.from(
    new Set(uniqueQueries.map(normalizeTitle).filter(Boolean))
  )
  if (queryTitles.length === 0) {
    return null
  }

  const minThreshold =
    typeof criteria.year === "number" && criteria.year > 0 ? 110 : 95

  let bestItem: KitsuAnimeItem | null = null
  let bestScore = -Infinity

  for (const query of uniqueQueries) {
    const url = `${getBaseApiUrl()}anime?filter%5Btext%5D=${encodeURIComponent(query)}&page%5Blimit%5D=10`
    const response = await fetch(url, {
      headers: KITSU_API_HEADERS,
    })

    if (!response.ok) {
      throw new Error(`Failed to search Kitsu API (${response.status})`)
    }

    const payload = (await response.json()) as KitsuSearchResponse
    const items = Array.isArray(payload?.data) ? payload.data : []

    for (const item of items) {
      if (!item || item.id === undefined || item.id === null) {
        continue
      }
      const score = scoreKitsuCandidate(item, criteria, queryTitles)
      if (score > bestScore) {
        bestScore = score
        bestItem = item
      }
    }

    if (bestScore >= 150) {
      break
    }
  }

  if (!bestItem || bestItem.id === undefined || bestItem.id === null || bestScore < minThreshold) {
    return null
  }

  return {
    id: String(bestItem.id),
    posterImage: bestItem.attributes?.posterImage ?? null,
    coverImage: bestItem.attributes?.coverImage ?? null,
    averageRating: bestItem.attributes?.averageRating ?? null,
  }
}

export async function fetchKitsuShow(
  id: { kitsu: number | string } | KitsuLookupIds
): Promise<KitsuShow | null> {
  if ("kitsu" in id) {
    return fetchKitsuShowById(id.kitsu)
  }

  if (id.anilist) {
    try {
      const show = await fetchKitsuShowByExternalId("anilist/anime", id.anilist)
      if (show) {
        return show
      }
    } catch (error) {
      if (!id.mal && !id.search) {
        throw error
      }
      console.warn(`Failed Kitsu AniList mapping for ${id.anilist}: ${error}`)
    }
  }

  if (id.mal) {
    try {
      const show = await fetchKitsuShowByExternalId("myanimelist/anime", id.mal)
      if (show) {
        return show
      }
    } catch (error) {
      if (!id.search) {
        throw error
      }
      console.warn(`Failed Kitsu MAL mapping for ${id.mal}: ${error}`)
    }
  }

  if (id.search) {
    return searchKitsuShow(id.search)
  }

  return null
}

export async function resolveKitsuId(
  lookup: KitsuLookupIds
): Promise<string | null> {
  const show = await fetchKitsuShow(lookup)
  return show?.id ?? null
}

export async function fetchKitsuShowEpisodes(
  options: KitsuLookupIds & { start: number; count: number }
): Promise<KitsuEpisode[]> {
  if (options.count <= 0) {
    return []
  }

  const kitsuId = await resolveKitsuId(options)
  if (!kitsuId) {
    return []
  }

  const baseOffset = Math.max(0, options.start - 1)
  const cappedCount = Math.min(options.count, 100)
  const offsets: number[] = []
  for (
    let offset = baseOffset;
    offset < baseOffset + cappedCount;
    offset += KITSU_PAGE_LIMIT
  ) {
    offsets.push(offset)
  }

  const pageResults = await Promise.allSettled(
    offsets.map(async (offset): Promise<KitsuEpisode[]> => {
      const url = `${getBaseApiUrl()}anime/${encodeURIComponent(kitsuId)}/episodes?page%5Blimit%5D=${KITSU_PAGE_LIMIT}&page%5Boffset%5D=${offset}&sort=number`
      const response = await fetch(url, {
        headers: KITSU_API_HEADERS,
      })

      if (!response.ok) {
        throw new Error(
          `Failed to fetch Kitsu episodes offset=${offset} (${response.status})`
        )
      }

      const payload = (await response.json()) as KitsuEpisodesResponse
      const items = Array.isArray(payload?.data) ? payload.data : []

      return items.flatMap((entry): KitsuEpisode[] => {
        const attrs = entry?.attributes
        if (
          !attrs ||
          typeof attrs.number !== "number" ||
          !Number.isFinite(attrs.number)
        ) {
          return []
        }

        const title =
          attrs.canonicalTitle?.trim() ||
          attrs.titles?.en?.trim() ||
          attrs.titles?.en_us?.trim() ||
          attrs.titles?.en_jp?.trim() ||
          undefined

        const thumbnail =
          attrs.thumbnail?.original || attrs.thumbnail?.large || undefined

        const overview =
          attrs.synopsis?.trim() || attrs.description?.trim() || undefined

        const length =
          typeof attrs.length === "number" && Number.isFinite(attrs.length)
            ? attrs.length
            : undefined

        return [
          {
            number: attrs.number,
            ...(title ? { title } : {}),
            ...(thumbnail ? { thumbnail } : {}),
            ...(overview ? { overview } : {}),
            ...(length ? { length } : {}),
          },
        ]
      })
    })
  )

  const seen = new Set<number>()
  const episodes: KitsuEpisode[] = []

  for (let i = 0; i < pageResults.length; i++) {
    const result = pageResults[i]
    if (result.status === "fulfilled") {
      for (const ep of result.value) {
        if (seen.has(ep.number)) {
          continue
        }
        seen.add(ep.number)
        episodes.push(ep)
      }
    } else {
      console.warn(
        `Failed to fetch Kitsu episodes page offset=${offsets[i]}: ${result.reason}`
      )
    }
  }

  return episodes.sort((a, b) => a.number - b.number)
}
