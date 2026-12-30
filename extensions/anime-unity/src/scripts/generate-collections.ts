import type {TeeviFeedCategory, TeeviFeedCollection} from "@teeviapp/core"
import {mkdir} from "node:fs/promises"
import {dirname} from "node:path"
import {
    type AUArchiveOptions,
    fetchAUShowsFromArchive,
} from "../api/au-api.ts"
import {mapAnimeToShowEntry} from "../mappers.ts"

const MAX_SHOWS_PER_COLLECTION = 40

type CollectionConfig = {
    name: string
    options: AUArchiveOptions
    category?: TeeviFeedCategory
    pages?: number
}

const COLLECTION_CONFIGS: CollectionConfig[] = [
    {
        name: "Gli anime più visti",
        options: {source: "archive", sortBy: "views", language: "jpn"},
        pages: 2,
    },
    {
        name: "Gli anime doppiati più visti",
        options: {source: "archive", sortBy: "views", language: "ita"},
        pages: 2,
    },
    {
        name: "Anime del momento",
        options: {source: "top-anime", sortBy: "views", period: "month"},
        category: "hot",
        pages: 2,
    },
    {
        name: "I film anime più apprezzati",
        options: {
            source: "archive",
            sortBy: "score",
            type: "movie",
            language: "jpn",
        },
        pages: 2,
    },
    {
        name: "I film anime doppiati più apprezzati",
        options: {
            source: "archive",
            sortBy: "score",
            type: "movie",
            language: "ita",
        },
        pages: 2,
    },
    {
        name: "Le serie anime più amate",
        options: {
            source: "archive",
            sortBy: "score",
            type: "tv",
            language: "jpn",
        },
        pages: 2,
    },
    {
        name: "Le serie anime doppiate più amate",
        options: {
            source: "archive",
            sortBy: "score",
            type: "tv",
            language: "ita",
        },
        pages: 2,
    },
]

function createCollectionId(name: string): string {
    const slug = name.toLowerCase().replace(/\s+/g, "-")
    return `au-${slug}`
}

async function sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms))
}

async function withRetry<T>(
    fn: () => Promise<T>,
    label: string,
    retries: number = 2,
    baseDelayMs: number = 2_000
): Promise<T> {
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await fn()
        } catch (error) {
            lastError = error
            if (attempt < retries) {
                const delay = baseDelayMs * 2 ** attempt
                console.warn(
                    `[retry] ${label} failed (${attempt + 1}/${retries + 1}): ${error}. Retrying in ${delay}ms...`
                )
                await sleep(delay)
            }
        }
    }
    throw lastError
}

async function delayBetweenRequests(): Promise<void> {
    const delay = Math.floor(Math.random() * (3000 - 2000 + 1)) + 2000
    console.log(`Waiting ${delay / 1000} seconds...`)
    await sleep(delay)
}

async function generateCollections(): Promise<void> {
    async function write(data: unknown, path: string): Promise<void> {
        await mkdir(dirname(path), {recursive: true})
        await Bun.write(path, JSON.stringify(data, null, 2))
    }

    const collections: TeeviFeedCollection[] = []

    for (let i = 0; i < COLLECTION_CONFIGS.length; i++) {
        const {name, options, category, pages = 1} = COLLECTION_CONFIGS[i]
        const seenIds = new Set<string>()
        const entries = []

        for (let page = 1; page <= pages; page++) {
            const shows = await withRetry(
                () => fetchAUShowsFromArchive({...options, page}),
                `${name} page ${page}`
            )
            for (const show of shows) {
                const entry = mapAnimeToShowEntry(show)
                if (seenIds.has(entry.id)) {
                    continue
                }
                seenIds.add(entry.id)
                entries.push(entry)
                if (entries.length >= MAX_SHOWS_PER_COLLECTION) {
                    break
                }
            }
            if (shows.length === 0 || entries.length >= MAX_SHOWS_PER_COLLECTION) {
                break
            }
            if (page < pages) {
                await sleep(600)
            }
        }

        if (entries.length === 0) {
            throw new Error(`Collection "${name}" returned 0 shows`)
        }

        console.log(`Generating collection: ${name} (${entries.length} shows)`)
        collections.push({
            name,
            id: createCollectionId(name),
            ...(category ? {category} : {}),
            shows: entries,
        })

        if (i < COLLECTION_CONFIGS.length - 1) {
            await delayBetweenRequests()
        }
    }

    await write(collections, "assets/au_feed_cache_collections.json")
    console.log(`Wrote ${collections.length} collections`)
}

generateCollections().catch((error) => {
    console.error("Failed to generate collections:", error)
    process.exit(1)
})
