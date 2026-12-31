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
import {
    fetchKitsuShow,
    fetchKitsuShowEpisodes,
    type KitsuSearchCriteria,
} from "./api/kitsu-api"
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
 * Fetches episode metadata using Kitsu as primary provider and AniList as fallback
 * only when any episode is still missing a title or thumbnail.
 */
async function fetchEpisodeMetadata(options: {
    malId?: number | null
    anilistId?: number | null
    kitsuSearch?: KitsuSearchCriteria
    start: number
    episodeNumbers: number[]
}): Promise<{
    titles: Record<number, string>
    thumbnails: Record<number, string>
    overviews: Record<number, string>
}> {
    const {malId, anilistId, kitsuSearch, start, episodeNumbers} = options

    const titles: Record<number, string> = {}
    const thumbnails: Record<number, string> = {}
    const overviews: Record<number, string> = {}

    if (malId || anilistId || kitsuSearch) {
        try {
            const kitsuEpisodes = await fetchKitsuShowEpisodes({
                mal: malId,
                anilist: anilistId,
                search: kitsuSearch,
                start,
                count: episodeNumbers.length,
            })
            for (const ep of kitsuEpisodes) {
                if (ep.title) {
                    titles[ep.number] = ep.title
                }
                if (ep.thumbnail) {
                    thumbnails[ep.number] = ep.thumbnail
                }
                if (ep.overview) {
                    overviews[ep.number] = ep.overview
                }
            }
        } catch (error) {
            console.warn(
                `Failed to fetch episode metadata from Kitsu: ${error}`
            )
        }
    }

    const needsFallback = episodeNumbers.some(
        (num) => !titles[num] || !thumbnails[num]
    )

    if ((anilistId || malId) && needsFallback) {
        try {
            const aniEpisodes = await fetchAnilistShowEpisodes({
                anilist: anilistId,
                mal: malId,
            })
            for (const ep of aniEpisodes) {
                if (ep.title && !titles[ep.number]) {
                    titles[ep.number] = ep.title
                }
                if (ep.thumbnail && !thumbnails[ep.number]) {
                    thumbnails[ep.number] = ep.thumbnail
                }
            }
        } catch (error) {
            console.warn(
                `Failed to fetch episode metadata from AniList: ${error}`
            )
        }
    }

    return {titles, thumbnails, overviews}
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
        let backdropURL = rewriteImageUrl(anime.images?.banner ?? undefined)
        const logoURL = rewriteImageUrl(anime.images?.logo ?? undefined)
        const overview = anime.plot || ""
        let rating = parseShowRating(anime.score)

        // Primary external provider: Kitsu (only if poster, backdrop, or rating is missing)
        if (!posterURL || !backdropURL || !rating) {
            try {
                const kitsuShow = await fetchKitsuShow({
                    mal: anime.mal_id,
                    anilist: anime.anilist_id,
                    search: {
                        title: sanitizeTitle(anime.title),
                        titleJa: anime.title_ja,
                        year: anime.year,
                        season: anime.season,
                        type: anime.type,
                        episodesCount,
                    },
                })
                if (kitsuShow) {
                    posterURL =
                        posterURL ||
                        kitsuShow.posterImage?.original ||
                        kitsuShow.posterImage?.large
                    backdropURL =
                        backdropURL ||
                        kitsuShow.coverImage?.original ||
                        kitsuShow.coverImage?.large

                    if (!rating && kitsuShow.averageRating) {
                        const parsed = Number(kitsuShow.averageRating)
                        if (Number.isFinite(parsed) && parsed > 0) {
                            rating = Math.round((parsed / 10) * 100) / 100
                        }
                    }
                }
            } catch (error) {
                console.warn(`Failed to fetch data from Kitsu: ${error}`)
            }
        }

        // Fallback external provider: AniList (only if poster, backdrop, or rating is still missing)
        if (
            (anime.anilist_id || anime.mal_id) &&
            (!posterURL || !backdropURL || !rating)
        ) {
            try {
                const aniShow = await fetchAnilistShow({
                    anilist: anime.anilist_id,
                    mal: anime.mal_id,
                })
                if (aniShow) {
                    const aniPoster =
                        aniShow.coverImage?.extraLarge ||
                        aniShow.coverImage?.large ||
                        undefined
                    posterURL = posterURL || aniPoster
                    backdropURL = backdropURL || aniShow.bannerImage || undefined

                    if (!rating) {
                        const rawScore =
                            aniShow.weightedScore ?? aniShow.meanScore
                        if (
                            typeof rawScore === "number" &&
                            Number.isFinite(rawScore) &&
                            rawScore > 0
                        ) {
                            rating = Math.round((rawScore / 10) * 100) / 100
                        }
                    }
                }
            } catch (error) {
                console.warn(`Failed to fetch data from AniList: ${error}`)
            }
        }

        const resolvedPosterURL =
            posterURL && posterURL.trim() ? posterURL : undefined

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
            posterURL: resolvedPosterURL,
            cleanPosterURL: resolvedPosterURL,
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

        const parsedEpisodes = seasonEpisodes.flatMap((episode) => {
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

            return [{episode, orderedVideos, number}]
        })

        if (parsedEpisodes.length === 0) {
            return []
        }

        const {titles, thumbnails, overviews} = await fetchEpisodeMetadata({
            malId: page.anime.mal_id,
            anilistId: page.anime.anilist_id,
            kitsuSearch: {
                title: sanitizeTitle(page.anime.title),
                titleJa: page.anime.title_ja,
                year: page.anime.year,
                season: page.anime.season,
                type: page.anime.type,
                episodesCount: resolveUnifiedEpisodesCount(
                    page.anime,
                    loaded?.total
                ),
            },
            start,
            episodeNumbers: parsedEpisodes.map((item) => item.number),
        })

        const canonicalBaseId = formatAUShowId(page.anime)

        return parsedEpisodes.map(({episode, orderedVideos, number}) => {
            const primaryVideo = orderedVideos[0]
            const episodeLanguages = mapAULanguagesToIso(
                orderedVideos.map((v) => v.language),
                primaryLanguage
            )

            return {
                id: `${canonicalBaseId}/${primaryVideo.id}`,
                number,
                title: titles[number],
                thumbnailURL: thumbnails[number],
                overview: overviews[number],
                duration: primaryVideo.runtime || undefined,
                isFiller: Boolean(episode.is_filler),
                ...(episodeLanguages.length > 0
                    ? {languages: episodeLanguages}
                    : {}),
            }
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
