import { mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import type { TeeviShow } from "@teeviapp/core"
import { fetchAUShowsFromArchive } from "../api/au-api.ts"
import extension from "../index.ts"
import { mapAnimeToShowEntry } from "../mappers.ts"

export const TARGET_TRENDING_COUNT = 10
export const MIN_TRENDING_COUNT = 3

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function randomDelayMs(minMs: number, maxMs: number): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs
}

async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    retries?: number
    baseDelayMs?: number
    label?: string
  } = {},
): Promise<T> {
  const retries = options.retries ?? 2
  const baseDelayMs = options.baseDelayMs ?? 2_000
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

export async function collectTrendingShows(): Promise<TeeviShow[]> {
  const shows = await withRetry(
    () =>
      fetchAUShowsFromArchive({
        source: "archive",
        sortBy: "members",
        page: 1,
      }),
    { label: "trending archive" },
  )

  const trending: TeeviShow[] = []

  for (
    let i = 0;
    i < shows.length && trending.length < TARGET_TRENDING_COUNT;
    i++
  ) {
    const entry = mapAnimeToShowEntry(shows[i])
    try {
      const show = await withRetry(() => extension.fetchShow(entry.id), {
        label: `trending show "${entry.id}"`,
      })

      const {
        relatedShows: _relatedShows,
        franchiseShows: _franchiseShows,
        ...teeviShow
      } = show

      if (teeviShow.posterURL && teeviShow.backdropURL) {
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

async function writeJson(data: unknown, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await Bun.write(path, JSON.stringify(data, null, 2))
}

async function main(): Promise<void> {
  const trending = await collectTrendingShows()
  await writeJson(trending, "assets/au_feed_cache_trending_shows.json")
  console.log(`[trending] Wrote ${trending.length} trending shows`)
}

if (import.meta.main) {
  main().catch((error) => {
    console.error("Failed to generate trends:", error)
    process.exit(1)
  })
}
