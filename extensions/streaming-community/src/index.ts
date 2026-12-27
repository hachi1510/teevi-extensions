import type {
    TeeviFeedCollection,
    TeeviFeedExtension,
    TeeviMetadataExtension,
    TeeviShow,
    TeeviShowEntry,
    TeeviShowEpisode,
    TeeviVideoAsset,
    TeeviVideoExtension,
} from "@teeviapp/core"
import {
    fetchEpisodes as scFetchEpisodes,
    fetchShow as scFetchShow,
    fetchShowsByQuery as scFetchShowsByQuery,
    fetchVideoAssets as scFetchVideoAssets,
} from "./api"
import {resolveApiURL, rewriteCdnUrl} from "./api-url"
import {fetchShow as imdbFetchShow, type IMDBShow,} from "./data-providers/imdb"
import {fetchShow as tmdbFetchShow, type TMDBShow,} from "./data-providers/tmdb"
import {withUserFacingError} from "./errors"
import {mapSCEpisodeToTeeviShowEpisode, mapSCShowEntryToTeeviShowEntry, mapSCShowToTeeviShow,} from "./mappers"
import collections from "../assets/feed_collections_cache.json"
import trendingShows from "../assets/feed_trending_shows_cache.json"

async function fetchShowsByQuery(query: string): Promise<TeeviShowEntry[]> {
    return withUserFacingError("search", async () => {
        const shows = await scFetchShowsByQuery(query)
        return shows.map((show) => mapSCShowEntryToTeeviShowEntry(show))
    })
}

async function fetchShow(id: string): Promise<TeeviShow> {
    return withUserFacingError("show", async () => {
        const show = await scFetchShow(id)
        const teeviShow = mapSCShowToTeeviShow(id, show)

        let tmdbShow: TMDBShow | undefined
        let imdbShow: IMDBShow | undefined

        try {
            if (show.tmdb_id) {
                tmdbShow = await tmdbFetchShow({id: show.tmdb_id, kind: show.type})
            } else if (show.imdb_id) {
                imdbShow = await imdbFetchShow(show.imdb_id)
            }
        } catch (error) {
            console.error(`Failed to fetch additional data: ${error}`)
        }

        teeviShow.posterURL =
            tmdbShow?.poster || imdbShow?.image || teeviShow.posterURL
        teeviShow.backdropURL = tmdbShow?.backdrop || teeviShow.backdropURL
        teeviShow.logoURL = tmdbShow?.logo || teeviShow.logoURL

        return teeviShow
    })
}

async function fetchEpisodes(
    id: string,
    season: number
): Promise<TeeviShowEpisode[]> {
    return withUserFacingError("episodes", async () => {
        const [showId] = id.split("-")
        const episodes = await scFetchEpisodes(id, season)

        return episodes.map((episode) => {
            return mapSCEpisodeToTeeviShowEpisode(showId, episode)
        })
    })
}

async function fetchVideoAssets(id: string): Promise<TeeviVideoAsset[]> {
    return withUserFacingError("video", async () => {
        const videoAssets = await scFetchVideoAssets(id)

        return videoAssets.map((videoAsset) => {
            const headers: Record<string, string> = {
                Referer: videoAsset.referer,
            }

            if (globalThis.Teevi?.userAgent) {
                headers["User-Agent"] = globalThis.Teevi.userAgent
            }

            return { url: videoAsset.url, headers }
        })
    })
}

async function fetchFeedCollections(): Promise<TeeviFeedCollection[]> {
    const rawCollections = collections as TeeviFeedCollection[]
    let apiUrl: URL
    try {
        apiUrl = await resolveApiURL()
    } catch (error) {
        console.warn(`Failed to resolve API URL for feed collections: ${error}`)
        return rawCollections
    }

    return rawCollections.map((collection) => ({
        ...collection,
        ...(collection.imageURL
            ? {imageURL: rewriteCdnUrl(collection.imageURL, apiUrl)}
            : {}),
        shows: collection.shows.map((show) => ({
            ...show,
            ...(show.posterURL
                ? {posterURL: rewriteCdnUrl(show.posterURL, apiUrl)}
                : {}),
        })),
    }))
}

async function fetchTrendingShows(): Promise<TeeviShow[]> {
    const rawTrending = trendingShows as TeeviShow[]
    let apiUrl: URL
    try {
        apiUrl = await resolveApiURL()
    } catch (error) {
        console.warn(`Failed to resolve API URL for trending shows: ${error}`)
        return rawTrending
    }

    return rawTrending.map((show) => ({
        ...show,
        ...(show.posterURL
            ? {posterURL: rewriteCdnUrl(show.posterURL, apiUrl)}
            : {}),
        ...(show.cleanPosterURL
            ? {cleanPosterURL: rewriteCdnUrl(show.cleanPosterURL, apiUrl)}
            : {}),
        ...(show.backdropURL
            ? {backdropURL: rewriteCdnUrl(show.backdropURL, apiUrl)}
            : {}),
        ...(show.logoURL
            ? {logoURL: rewriteCdnUrl(show.logoURL, apiUrl)}
            : {}),
    }))
}

export default {
    fetchShowsByQuery,
    fetchShow,
    fetchEpisodes,
    fetchVideoAssets,
    fetchFeedCollections,
    fetchTrendingShows,
} satisfies TeeviMetadataExtension & TeeviVideoExtension & TeeviFeedExtension
