const API_URL = new URL(
  import.meta.env.VITE_ANILIST_API_URL || "https://graphql.anilist.co/"
)

const ANILIST_API_HEADERS: HeadersInit = {
  Accept: "application/json",
  "Content-Type": "application/json",
}

const SHOW_BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    coverImage {
      extraLarge
      large
    }
    bannerImage
    weightedScore
    meanScore
  }
}
`

const SHOW_BY_MAL_ID_QUERY = `
query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME) {
    coverImage {
      extraLarge
      large
    }
    bannerImage
    weightedScore
    meanScore
  }
}
`

const EPISODES_BY_ID_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    streamingEpisodes {
      title
      thumbnail
    }
  }
}
`

const EPISODES_BY_MAL_ID_QUERY = `
query ($idMal: Int) {
  Media(idMal: $idMal, type: ANIME) {
    streamingEpisodes {
      title
      thumbnail
    }
  }
}
`

export type AnilistLookupIds = {
  anilist?: number | null
  mal?: number | null
}

export type AnilistShow = {
  coverImage?: {
    extraLarge?: string | null
    large?: string | null
  } | null
  bannerImage?: string | null
  weightedScore?: number | null
  meanScore?: number | null
}

export type AnilistShowEpisode = {
  title?: string
  number: number
  thumbnail?: string
}

type AnilistMediaPayload = AnilistShow & {
  streamingEpisodes?: {
    title?: string | null
    thumbnail?: string | null
  }[] | null
}

type AnilistGraphQLResponse = {
  data?: {
    Media?: AnilistMediaPayload | null
  } | null
  errors?: {
    message?: string
    status?: number
  }[]
}

function normalizeLookup(
  lookup: number | AnilistLookupIds
): AnilistLookupIds {
  return typeof lookup === "number" ? { anilist: lookup } : lookup
}

function parseStreamingEpisodes(
  streamingEpisodes: AnilistMediaPayload["streamingEpisodes"]
): AnilistShowEpisode[] {
  if (!Array.isArray(streamingEpisodes)) {
    return []
  }

  return streamingEpisodes.flatMap((ep): AnilistShowEpisode[] => {
    if (!ep || typeof ep.title !== "string") {
      return []
    }
    const match = ep.title.match(/Episode\s+(\d+)(?:\s*-\s*(.+))?/i)
    if (!match) {
      return []
    }
    const number = Number(match[1])
    if (!Number.isFinite(number)) {
      return []
    }
    const title = match[2]?.trim() || undefined
    return [
      {
        number,
        ...(title ? { title } : {}),
        ...(ep.thumbnail ? { thumbnail: ep.thumbnail } : {}),
      },
    ]
  })
}

async function queryAnilistMedia(
  lookupInput: number | AnilistLookupIds,
  byIdQuery: string,
  byMalIdQuery: string
): Promise<AnilistMediaPayload | null> {
  const lookup = normalizeLookup(lookupInput)

  let query: string
  let variables: Record<string, number>

  if (lookup.anilist) {
    query = byIdQuery
    variables = { id: lookup.anilist }
  } else if (lookup.mal) {
    query = byMalIdQuery
    variables = { idMal: lookup.mal }
  } else {
    return null
  }

  const response = await fetch(API_URL.toString(), {
    method: "POST",
    headers: ANILIST_API_HEADERS,
    body: JSON.stringify({
      query,
      variables,
    }),
  })

  if (response.status === 404) {
    return null
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch data from Anilist API (${response.status})`
    )
  }

  const payload = (await response.json()) as AnilistGraphQLResponse
  const media = payload?.data?.Media

  if (!media) {
    const errors = Array.isArray(payload?.errors) ? payload.errors : []
    if (errors.length > 0) {
      const isNotFound = errors.every(
        (err) =>
          err?.status === 404 ||
          err?.message?.toLowerCase().includes("not found")
      )
      if (isNotFound) {
        return null
      }
      throw new Error(
        `AniList GraphQL error: ${errors.map((e) => e?.message ?? "Unknown error").join("; ")}`
      )
    }
    return null
  }

  return media
}

export async function fetchAnilistShow(
  lookup: number | AnilistLookupIds
): Promise<AnilistShow | null> {
  const media = await queryAnilistMedia(
    lookup,
    SHOW_BY_ID_QUERY,
    SHOW_BY_MAL_ID_QUERY
  )
  if (!media) {
    return null
  }

  return {
    coverImage: media.coverImage ?? null,
    bannerImage: media.bannerImage ?? null,
    weightedScore: media.weightedScore ?? null,
    meanScore: media.meanScore ?? null,
  }
}

export async function fetchAnilistShowEpisodes(
  lookup: number | AnilistLookupIds
): Promise<AnilistShowEpisode[]> {
  const media = await queryAnilistMedia(
    lookup,
    EPISODES_BY_ID_QUERY,
    EPISODES_BY_MAL_ID_QUERY
  )
  if (!media) {
    return []
  }

  return parseStreamingEpisodes(media.streamingEpisodes)
}
