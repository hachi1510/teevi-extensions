import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type {
  TeeviFeedCategory,
  TeeviFeedCollection,
  TeeviShow,
} from "@teeviapp/core"
import {
  fetchShow as apiFetchShow,
  fetchShowsFromArchive as apiFetchShowsFromArchive,
  type SCArchiveRequest,
  SCGenres,
} from "../api.ts"
import { fetchImages as tmdbFetchImages } from "../data-providers/tmdb.ts"
import {
  mapSCShowEntryToTeeviShowEntry,
  mapSCShowToTeeviShow,
} from "../mappers.ts"

export const DEFAULT_MAX_PAGES = 1
export const MAX_SHOWS_PER_COLLECTION = 40
export const TARGET_TRENDING_COUNT = 10
export const MIN_TRENDING_COUNT = 3
export const MIN_COLLECTIONS_RATIO = 0.75
export const MAX_FAILED_COLLECTIONS_RATIO = 0.25

export type CollectionRequest = {
  name: string
  type?: SCArchiveRequest["type"]
  genres?: SCArchiveRequest["genres"]
  year?: SCArchiveRequest["year"]
  service?: SCArchiveRequest["service"]
  minimumViews?: SCArchiveRequest["minimumViews"]
  sorting?: SCArchiveRequest["sorting"]
  category?: TeeviFeedCategory
  maximumPagesToFetch?: SCArchiveRequest["maximumPagesToFetch"]
}

const genreRequests: CollectionRequest[] = [
  { genres: [SCGenres.action], name: "Azione" },
  { genres: [SCGenres.crime], name: "Crimine" },
  { genres: [SCGenres.documentary], name: "Documentari" },
  { genres: [SCGenres.drama], name: "Dramma" },
  { genres: [SCGenres.family], name: "Famiglia" },
  { genres: [SCGenres.fantasy], name: "Fantasy" },
  { genres: [SCGenres.war], name: "Guerra" },
  { genres: [SCGenres.horror], name: "Horror" },
  { genres: [SCGenres.korean_drama], name: "Drammi Coreani" },
  { genres: [SCGenres.mystery], name: "Mistero" },
  { genres: [SCGenres.science_fiction], name: "Fantascienza" },
  { genres: [SCGenres.thriller], name: "Thriller" },
  { genres: [SCGenres.animation], name: "Animazione" },
  { genres: [SCGenres.comedy], name: "Commedia" },
  { genres: [SCGenres.action_adventure], name: "Azione e Avventura" },
  { genres: [SCGenres.musical], name: "Musical" },
  { genres: [SCGenres.romantic], name: "Romantico" },
  {
    genres: [SCGenres.animation, SCGenres.comedy],
    type: "tv",
    name: "Animazione esilarante",
    minimumViews: "75k",
  },
]

const topMoviesByYearRequests: CollectionRequest[] = [
  { type: "movie", year: 1990, name: "I migliori film degli anni 90" },
  { type: "movie", year: 1980, name: "I migliori film degli anni 80" },
  { type: "movie", year: 1970, name: "I migliori film degli anni 70" },
  { type: "movie", year: 1960, name: "I migliori film degli anni 60" },
]

const newSeriesRequests: CollectionRequest[] = [
  {
    type: "tv",
    service: "netflix",
    name: "Novità Netflix",
    sorting: "last_air_date",
    category: "new",
    maximumPagesToFetch: 1,
  },
  {
    type: "tv",
    service: "disney",
    name: "Novità Disney+",
    sorting: "last_air_date",
    category: "new",
    maximumPagesToFetch: 1,
  },
  {
    type: "tv",
    service: "prime",
    name: "Novità Prime Video",
    sorting: "last_air_date",
    category: "new",
    maximumPagesToFetch: 1,
  },
  {
    type: "tv",
    service: "apple",
    name: "Novità Apple TV+",
    sorting: "last_air_date",
    category: "new",
    maximumPagesToFetch: 1,
  },
  {
    type: "tv",
    service: "now",
    name: "Novità Now TV",
    sorting: "last_air_date",
    category: "new",
    maximumPagesToFetch: 1,
  },
]

const topRequests: CollectionRequest[] = [
  {
    type: "tv",
    minimumViews: "1M",
    name: "Serie da record",
    category: "hot",
  },
  {
    type: "movie",
    minimumViews: "500k",
    name: "Film da record",
    category: "hot",
  },
]

export const COLLECTION_REQUESTS: CollectionRequest[] = [
  ...genreRequests,
  ...newSeriesRequests,
  ...topMoviesByYearRequests,
  ...topRequests,
]

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function randomDelayMs(minMs: number, maxMs: number): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs
}

export function createCollectionId(
  request: Pick<CollectionRequest, "type" | "name">,
): string {
  const scope = request.type ?? "all"
  const slug = request.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\+/g, "-plus")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return `hachi-sc-${scope}-${slug}`
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    retries?: number
    baseDelayMs?: number
    label?: string
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<T> {
  const retries = options.retries ?? 2
  const baseDelayMs = options.baseDelayMs ?? 2_000
  const sleep = options.sleep ?? defaultSleep
  const label = options.label ?? "operation"

  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (attempt < retries) {
        const delayMs = baseDelayMs * 2 ** attempt
        console.warn(
          `[retry] ${label} failed (attempt ${attempt + 1}/${retries + 1}): ${error}. Retrying in ${delayMs}ms...`,
        )
        await sleep(delayMs)
      }
    }
  }

  throw lastError
}

export type CollectTrendingShowsDeps = {
  fetchShowsFromArchive?: typeof apiFetchShowsFromArchive
  fetchShow?: typeof apiFetchShow
  fetchImages?: typeof tmdbFetchImages
  sleep?: (ms: number) => Promise<void>
  retryBaseDelayMs?: number
}

export async function collectTrendingShows(
  deps: CollectTrendingShowsDeps = {},
): Promise<TeeviShow[]> {
  const fetchShowsFromArchive =
    deps.fetchShowsFromArchive ?? apiFetchShowsFromArchive
  const fetchShow = deps.fetchShow ?? apiFetchShow
  const fetchImages = deps.fetchImages ?? tmdbFetchImages
  const sleep = deps.sleep ?? defaultSleep
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 2_000

  const shows = await withRetry(
    () =>
      fetchShowsFromArchive({
        sorting: "last_air_date",
        minimumViews: "100k",
        maximumPagesToFetch: 1,
      }),
    { label: "trending archive", baseDelayMs: retryBaseDelayMs, sleep },
  )

  const trending: TeeviShow[] = []

  for (let i = 0; i < shows.length && trending.length < TARGET_TRENDING_COUNT; i++) {
    const entry = mapSCShowEntryToTeeviShowEntry(shows[i])
    try {
      const scShow = await withRetry(() => fetchShow(entry.id), {
        label: `trending show "${entry.id}"`,
        baseDelayMs: retryBaseDelayMs,
        sleep,
      })

      const tmdbId = scShow.tmdb_id
      if (!tmdbId) {
        continue
      }

      const { relatedShows: _relatedShows, ...teeviShow } =
        mapSCShowToTeeviShow(entry.id, scShow)

      const [posters, logos] = await withRetry(
        () =>
          Promise.all([
            fetchImages({
              kind: scShow.type,
              id: tmdbId,
              type: "posters",
              language: "xx",
            }),
            fetchImages({
              kind: scShow.type,
              id: tmdbId,
              type: "logos",
              language: "en",
            }),
          ]),
        {
          label: `TMDB images for "${entry.id}"`,
          baseDelayMs: retryBaseDelayMs,
          sleep,
        },
      )

      if (posters.length > 0) {
        teeviShow.posterURL = posters[0]
        teeviShow.logoURL = logos.length > 0 ? logos[0] : teeviShow.logoURL
        trending.push(teeviShow)
      }
    } catch (error) {
      console.warn(
        `[trending] Skipping show "${entry.id}" due to error: ${error}`,
      )
    }

    if (i < shows.length - 1 && trending.length < TARGET_TRENDING_COUNT) {
      await sleep(randomDelayMs(500, 1_000))
    }
  }

  if (trending.length < MIN_TRENDING_COUNT) {
    throw new Error(
      `Insufficient trending shows collected: ${trending.length} (minimum required: ${MIN_TRENDING_COUNT})`,
    )
  }

  return trending
}

export type CollectCollectionsDeps = {
  requests?: CollectionRequest[]
  fetchShowsFromArchive?: typeof apiFetchShowsFromArchive
  sleep?: (ms: number) => Promise<void>
  retryBaseDelayMs?: number
  maxShowsPerCollection?: number
}

export async function collectCollections(
  previousCollections: TeeviFeedCollection[] = [],
  deps: CollectCollectionsDeps = {},
): Promise<TeeviFeedCollection[]> {
  const requests = deps.requests ?? COLLECTION_REQUESTS
  const fetchShowsFromArchive =
    deps.fetchShowsFromArchive ?? apiFetchShowsFromArchive
  const sleep = deps.sleep ?? defaultSleep
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 2_000
  const maxShowsPerCollection =
    deps.maxShowsPerCollection ?? MAX_SHOWS_PER_COLLECTION

  const previousById = new Map<string, TeeviFeedCollection>()
  const previousByName = new Map<string, TeeviFeedCollection>()
  for (const collection of previousCollections) {
    previousById.set(collection.id, collection)
    previousByName.set(collection.name, collection)
  }

  const collections: TeeviFeedCollection[] = []
  let failedCount = 0

  for (let i = 0; i < requests.length; i++) {
    const request = requests[i]
    const id = createCollectionId(request)
    const { sorting, maximumPagesToFetch, category, ...rest } = request

    try {
      const shows = await withRetry(
        () =>
          fetchShowsFromArchive({
            ...rest,
            sorting: sorting ?? "score",
            maximumPagesToFetch: maximumPagesToFetch ?? DEFAULT_MAX_PAGES,
          }),
        {
          label: `collection "${request.name}"`,
          baseDelayMs: retryBaseDelayMs,
          sleep,
        },
      )

      const mappedShows = shows
        .map((show) => mapSCShowEntryToTeeviShowEntry(show))
        .slice(0, maxShowsPerCollection)

      if (mappedShows.length === 0) {
        throw new Error(`Collection "${request.name}" returned 0 shows`)
      }

      collections.push({
        name: request.name,
        id,
        ...(category ? { category } : {}),
        shows: mappedShows,
      })
    } catch (error) {
      failedCount++
      console.warn(
        `[collections] Failed to fetch "${request.name}" (${id}): ${error}`,
      )

      const fallback = previousById.get(id) ?? previousByName.get(request.name)
      if (fallback && fallback.shows.length > 0) {
        console.warn(
          `[collections] Reusing cached fallback for "${request.name}" (${fallback.shows.length} shows)`,
        )
        collections.push({
          ...fallback,
          id,
          ...(category ? { category } : {}),
          shows: fallback.shows.slice(0, maxShowsPerCollection),
        })
      }
    }

    if (i < requests.length - 1) {
      await sleep(randomDelayMs(2_000, 3_000))
    }
  }

  const maxFailed = Math.floor(requests.length * MAX_FAILED_COLLECTIONS_RATIO)
  const minCollections = Math.ceil(requests.length * MIN_COLLECTIONS_RATIO)

  if (failedCount > maxFailed || collections.length < minCollections) {
    throw new Error(
      `Collections update aborted: ${failedCount}/${requests.length} failed (max allowed: ${maxFailed}), ${collections.length}/${requests.length} available (min required: ${minCollections})`,
    )
  }

  return collections
}

async function readExistingCollections(
  path: string,
): Promise<TeeviFeedCollection[]> {
  try {
    const file = Bun.file(path)
    if (!(await file.exists())) {
      return []
    }
    const parsed = await file.json()
    return Array.isArray(parsed) ? (parsed as TeeviFeedCollection[]) : []
  } catch (error) {
    console.warn(`[collections] Could not read existing cache at ${path}: ${error}`)
    return []
  }
}

async function writeJson(data: unknown, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await Bun.write(path, JSON.stringify(data, null, 2))
}

async function fetchAndWriteTrendingShows(): Promise<void> {
  const trending = await collectTrendingShows()
  await writeJson(trending, "assets/feed_trending_shows_cache.json")
  console.log(`[trending] Wrote ${trending.length} trending shows`)
}

async function fetchAndWriteCollections(): Promise<void> {
  const cachePath = "assets/feed_collections_cache.json"
  const previous = await readExistingCollections(cachePath)
  const collections = await collectCollections(previous)
  await writeJson(collections, cachePath)
  console.log(`[collections] Wrote ${collections.length} collections`)
}

async function main(): Promise<void> {
  await fetchAndWriteTrendingShows()
  await fetchAndWriteCollections()
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`Feed cache update failed:`, error)
    process.exit(1)
  })
}
