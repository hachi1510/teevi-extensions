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
import collections from "../assets/au_feed_cache_collections.json"
import trendingShows from "../assets/au_feed_cache_trending_shows.json"
import {fetchAnilistShow, fetchAnilistShowEpisodes} from "./api/anilist-api"
import {getApiUrl, rewriteImageUrl} from "./api/api-url"
import {
    fetchAUShowEpisodes,
    fetchAUShowPage,
    fetchAUShowsByQuery,
    fetchAUVideoAssets,
    formatAUShowId,
    getPrimaryVariantLanguage,
    orderEpisodeVideos,
    parseAUShowId,
} from "./api/au-api"
import {fetchJikanShow, fetchJikanShowEpisodes} from "./api/jikan-api"
import {fetchKitsuShow} from "./api/kitsu-api"
import {withUserFacingError} from "./errors"
import {
    createReleaseDate,
    createSeasons,
    EPISODES_PER_SEASON,
    extractAnimeLanguages,
    mapAnimeToShowEntry,
    mapAULanguagesToIso,
    mapAUStatus,
    mapAUVideoAssetToTeeviVideoAsset,
    parseEpisodeNumber,
    parseShowRating,
    resolveShowKind,
    resolveUnifiedEpisodesCount,
    sanitizeTitle,
} from "./mappers"

/**
 * Helper function to fetch combined episode info (titles, filler flag and thumbnails)
 */
async function fetchEpisodeMetadata(options: {
    malId?: number | null
    anilistId?: number | null
    season: number
}): Promise<{
    titles: Record<number, string>
    thumbnails: Record<number, string>
    fillers: Record<number, boolean>
}> {
    const {malId, anilistId, season} = options

    const titles: Record<number, string> = {}
    const thumbnails: Record<number, string> = {}
    const fillers: Record<number, boolean> = {}

    const [jikanResult, anilistResult] = await Promise.allSettled([
        malId
            ? fetchJikanShowEpisodes(malId, season ? season + 1 : 1)
            : Promise.resolve([]),
        anilistId ? fetchAnilistShowEpisodes(anilistId) : Promise.resolve([]),
    ])

    if (jikanResult.status === "fulfilled") {
        for (const ep of jikanResult.value) {
            titles[ep.mal_id] = ep.title || `Episode ${ep.mal_id}`
            if (ep.filler !== undefined) {
                fillers[ep.mal_id] = ep.filler
            }
        }
    } else if (malId) {
        console.warn(
            `Failed to fetch episode data from Jikan: ${jikanResult.reason}`
        )
    }

    if (anilistResult.status === "fulfilled") {
        for (const ep of anilistResult.value) {
            if (ep.number && ep.thumbnail) {
                thumbnails[ep.number] = ep.thumbnail
            }
        }
    } else if (anilistId) {
        console.warn(
            `Failed to fetch episode thumbnails from AniList: ${anilistResult.reason}`
        )
    }

    return {titles, thumbnails, fillers}
}

async function fetchShowsByQuery(query: string): Promise<TeeviShowEntry[]> {
    return withUserFacingError("search", async () => {
        const shows = await fetchAUShowsByQuery(query)
        return shows.map((show) => mapAnimeToShowEntry(show))
    })
}

async function fetchShow(id: string): Promise<TeeviShow> {
    return withUserFacingError("show", async () => {
        const parsedId = parseAUShowId(id)
        const page = await fetchAUShowPage(parsedId.baseId)
        const anime = page.anime

        const languages = extractAnimeLanguages(anime)
        const episodesCount = resolveUnifiedEpisodesCount(
            anime,
            page.loadedEpisodes?.total
        )
        const kind = resolveShowKind(anime, episodesCount)
        const isSeries = kind === "series"

        let posterURL = rewriteImageUrl(anime.images?.poster ?? undefined)
        let cleanPosterURL: string | undefined
        let backdropURL = rewriteImageUrl(
            anime.images?.banner ?? anime.images?.cover ?? undefined
        )
        const logoURL = rewriteImageUrl(anime.images?.logo ?? undefined)
        const overview = anime.plot || ""
        let rating = parseShowRating(anime.score)

        const [jikanResult, anilistResult, kitsuResult] =
            await Promise.allSettled([
                anime.mal_id ? fetchJikanShow(anime.mal_id) : Promise.resolve(null),
                anime.anilist_id
                    ? fetchAnilistShow(anime.anilist_id)
                    : Promise.resolve(null),
                anime.mal_id
                    ? fetchKitsuShow({mal: anime.mal_id})
                    : Promise.resolve(null),
            ])

        if (jikanResult.status === "fulfilled" && jikanResult.value) {
            const malShow = jikanResult.value
            posterURL = posterURL || malShow.images?.jpg?.large_image_url
            rating = malShow.score || rating
        } else if (jikanResult.status === "rejected" && anime.mal_id) {
            console.warn(
                `Failed to fetch data from Jikan: ${jikanResult.reason}`
            )
        }

        if (anilistResult.status === "fulfilled" && anilistResult.value) {
            const aniShow = anilistResult.value
            backdropURL = backdropURL || aniShow.bannerImage
            cleanPosterURL = aniShow.coverImage?.extraLarge
        } else if (anilistResult.status === "rejected" && anime.anilist_id) {
            console.warn(
                `Failed to fetch data from AniList: ${anilistResult.reason}`
            )
        }

        if (kitsuResult.status === "fulfilled" && kitsuResult.value) {
            const kitsuShow = kitsuResult.value
            backdropURL = backdropURL || kitsuShow.coverImage?.original
        } else if (kitsuResult.status === "rejected" && anime.mal_id) {
            console.warn(
                `Failed to fetch data from Kitsu: ${kitsuResult.reason}`
            )
        }

        const duration = !isSeries && page.video?.runtime
            ? page.video.runtime
            : (anime.episode_runtime || 0) * 60

        const seasons = isSeries ? createSeasons(episodesCount) : undefined

        return {
            id,
            kind,
            title: sanitizeTitle(anime.title),
            overview,
            genres: anime.genres?.map((g) => g.name) || [],
            duration,
            releaseDate: createReleaseDate(anime.year, anime.season),
            seasons,
            posterURL: posterURL && posterURL.trim() ? posterURL : undefined,
            cleanPosterURL,
            backdropURL:
                backdropURL && backdropURL.trim() ? backdropURL : undefined,
            logoURL: logoURL && logoURL.trim() ? logoURL : undefined,
            rating,
            status: mapAUStatus(
                anime.default_status ?? anime.variants?.[0]?.status
            ),
            relatedShows: page.recommendedAnimes?.map((show) =>
                mapAnimeToShowEntry(show)
            ),
            franchiseShows: page.relatedAnimes?.map((show) =>
                mapAnimeToShowEntry(show)
            ),
            language: languages[0] ?? "ja",
            ...(languages.length > 0 ? {languages} : {}),
        }
    })
}

async function fetchEpisodes(
    id: string,
    season: number
): Promise<TeeviShowEpisode[]> {
    return withUserFacingError("episodes", async () => {
        const parsedId = parseAUShowId(id)
        const page = await fetchAUShowPage(parsedId.baseId)
        const primaryLanguage = getPrimaryVariantLanguage(page.anime)

        const start = season * EPISODES_PER_SEASON + 1
        const loaded = page.loadedEpisodes
        const canReuseLoaded =
            season === 0 &&
            loaded &&
            Array.isArray(loaded.episodes) &&
            (loaded.offset === undefined || loaded.offset === 1) &&
            (loaded.start === undefined || loaded.start === 1)

        const rawEpisodes = canReuseLoaded
            ? loaded.episodes
            : await fetchAUShowEpisodes({
                  showId: page.anime.id,
                  start,
              })

        const seasonEpisodes = rawEpisodes.slice(0, EPISODES_PER_SEASON)
        if (seasonEpisodes.length === 0) {
            return []
        }

        const {titles, thumbnails, fillers} = await fetchEpisodeMetadata({
            malId: page.anime.mal_id,
            anilistId: page.anime.anilist_id,
            season,
        })

        const canonicalBaseId = formatAUShowId(page.anime)

        return seasonEpisodes.flatMap((episode) => {
            const orderedVideos = orderEpisodeVideos(
                episode.videos,
                primaryLanguage
            )
            if (orderedVideos.length === 0) {
                return []
            }

            const number = parseEpisodeNumber(
                episode.number,
                episode.seq_number_start
            )
            if (number === undefined) {
                return []
            }

            const primaryVideo = orderedVideos[0]
            const episodeLanguages = mapAULanguagesToIso(
                orderedVideos.map((v) => v.language),
                primaryLanguage
            )

            return [{
                id: `${canonicalBaseId}/${primaryVideo.id}`,
                number,
                title: titles[number],
                thumbnailURL: thumbnails[number],
                duration: primaryVideo.runtime || undefined,
                isFiller: Boolean(episode.is_filler || fillers[number]),
                ...(episodeLanguages.length > 0
                    ? {languages: episodeLanguages}
                    : {}),
            }]
        })
    })
}

async function fetchVideoAssets(id: string): Promise<TeeviVideoAsset[]> {
    return withUserFacingError("video", async () => {
        const videoAssets = await fetchAUVideoAssets(id)
        const userAgent = globalThis.Teevi?.userAgent

        return videoAssets.map((videoAsset) =>
            mapAUVideoAssetToTeeviVideoAsset(videoAsset, userAgent)
        )
    })
}

async function fetchFeedCollections(): Promise<TeeviFeedCollection[]> {
    const rawCollections = collections as TeeviFeedCollection[]
    const apiUrl = getApiUrl()

    return rawCollections.map((collection) => ({
        ...collection,
        ...(collection.imageURL
            ? {imageURL: rewriteImageUrl(collection.imageURL, apiUrl)}
            : {}),
        shows: collection.shows.map((show) => ({
            ...show,
            ...(show.posterURL
                ? {posterURL: rewriteImageUrl(show.posterURL, apiUrl)}
                : {}),
        })),
    }))
}

async function fetchTrendingShows(): Promise<TeeviShow[]> {
    const rawTrending = trendingShows as TeeviShow[]
    const apiUrl = getApiUrl()

    return rawTrending.map((show) => ({
        ...show,
        ...(show.posterURL
            ? {posterURL: rewriteImageUrl(show.posterURL, apiUrl)}
            : {}),
        ...(show.cleanPosterURL
            ? {cleanPosterURL: rewriteImageUrl(show.cleanPosterURL, apiUrl)}
            : {}),
        ...(show.backdropURL
            ? {backdropURL: rewriteImageUrl(show.backdropURL, apiUrl)}
            : {}),
        ...(show.logoURL
            ? {logoURL: rewriteImageUrl(show.logoURL, apiUrl)}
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
