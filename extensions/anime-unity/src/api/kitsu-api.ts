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

export type KitsuLookupIds = {
  mal?: number | null
  anilist?: number | null
}

type KitsuMappingResponse = {
  data?: unknown[]
  included?: {
    id?: string | number
    type?: string
    attributes?: {
      posterImage?: KitsuImage | null
      coverImage?: KitsuImage | null
      averageRating?: string | null
    }
  }[]
}

type KitsuShowResponse = {
  data?: {
    id?: string | number
    attributes?: {
      posterImage?: KitsuImage | null
      coverImage?: KitsuImage | null
      averageRating?: string | null
    }
  } | null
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
      if (!id.mal) {
        throw error
      }
      console.warn(`Failed Kitsu AniList mapping for ${id.anilist}: ${error}`)
    }
  }

  if (id.mal) {
    const show = await fetchKitsuShowByExternalId("myanimelist/anime", id.mal)
    if (show) {
      return show
    }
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
