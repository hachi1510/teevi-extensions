import type {
  TeeviShowEntry,
  TeeviShowKind,
  TeeviShowSeason,
  TeeviShowStatus,
  TeeviVideoAsset,
} from "@teeviapp/core"
import { rewriteImageUrl } from "./api/api-url"
import {
  type AUAnime,
  type AULanguage,
  type AUShowStatus,
  type AUVideoAsset,
  formatAUShowId,
  getPrimaryVariantLanguage,
  orderAULanguages,
} from "./api/au-api"

export const EPISODES_PER_SEASON = 100

export function mapAULanguageToIso(
  language?: AULanguage | null,
): string | undefined {
  if (!language) {
    return undefined
  }

  switch (language.toLowerCase()) {
    case "ita":
      return "it"
    case "jpn":
      return "ja"
    case "chn":
      return "zh"
    case "kor":
      return "ko"
    case "eng":
      return "en"
    default:
      return undefined
  }
}

export function mapAULanguagesToIso(
  languages: AULanguage[],
  primaryLanguage?: AULanguage,
): string[] {
  const ordered = orderAULanguages(languages, undefined, primaryLanguage)
  const seen = new Set<string>()
  const result: string[] = []

  for (const language of ordered) {
    const iso = mapAULanguageToIso(language)
    if (!iso || seen.has(iso)) {
      continue
    }
    seen.add(iso)
    result.push(iso)
  }

  return result
}

export function extractAnimeLanguages(
  anime: Pick<AUAnime, "variants">,
): string[] {
  const variants = anime.variants
  if (!Array.isArray(variants) || variants.length === 0) {
    return []
  }

  const primaryLanguage = getPrimaryVariantLanguage(anime)
  return mapAULanguagesToIso(
    variants.map((variant) => variant.language),
    primaryLanguage,
  )
}

export function mapAUStatus(
  auStatus?: AUShowStatus | null,
): TeeviShowStatus | undefined {
  if (!auStatus) {
    return undefined
  }

  switch (auStatus.toLowerCase()) {
    case "ongoing":
    case "in corso":
      return "airing"
    case "completed":
    case "terminato":
      return "ended"
    case "upcoming":
    case "in uscita":
      return "upcoming"
    case "dropped":
    case "droppato":
      return "canceled"
    default:
      return undefined
  }
}

export function parseShowRating(
  score: string | number | null | undefined,
): number {
  if (score === null || score === undefined) {
    return 0
  }

  const parsedScore = typeof score === "string" ? parseFloat(score) : score
  return Number.isNaN(parsedScore) ? 0 : parsedScore
}

export function createReleaseDate(
  year?: number | null,
  season?: string | null,
): string {
  if (!year || !Number.isInteger(year) || year <= 0) {
    return ""
  }

  const seasonToMonth: Record<string, string> = {
    winter: "01",
    inverno: "01",
    spring: "04",
    primavera: "04",
    summer: "07",
    estate: "07",
    fall: "10",
    autumn: "10",
    autunno: "10",
  }

  const month = season ? seasonToMonth[season.toLowerCase()] ?? "01" : "01"

  return `${year}-${month}-01`
}

export function resolveUnifiedEpisodesCount(
  anime: Pick<AUAnime, "total_episodes" | "variants">,
  loadedTotal?: number | null,
): number {
  let maxCount = 0

  if (typeof loadedTotal === "number" && loadedTotal > maxCount) {
    maxCount = loadedTotal
  }

  if (Array.isArray(anime.variants)) {
    for (const variant of anime.variants) {
      if (
        typeof variant.episodes_count === "number" &&
        variant.episodes_count > maxCount
      ) {
        maxCount = variant.episodes_count
      }
    }
  }

  if (
    typeof anime.total_episodes === "number" &&
    anime.total_episodes > maxCount
  ) {
    maxCount = anime.total_episodes
  }

  return maxCount
}

export function resolveShowKind(
  anime: Pick<AUAnime, "type">,
  episodesCount: number,
): TeeviShowKind {
  return anime.type?.toLowerCase() === "movie" && episodesCount <= 1
    ? "movie"
    : "series"
}

export function createSeasons(episodesCount: number = 0): TeeviShowSeason[] {
  if (episodesCount <= 0) {
    return []
  }

  const numberOfGroups = Math.ceil(episodesCount / EPISODES_PER_SEASON)

  return Array.from({ length: numberOfGroups }, (_, idx) => {
    const start = idx * EPISODES_PER_SEASON + 1
    const end = Math.min((idx + 1) * EPISODES_PER_SEASON, episodesCount)

    return {
      number: idx,
      name: `${start}-${end}`,
    }
  })
}

export function parseEpisodeNumber(
  rawNumber?: string | null,
  seqStart?: number | null,
): number | undefined {
  if (typeof rawNumber === "string" && rawNumber.trim().length > 0) {
    const trimmed = rawNumber.trim()
    const firstPart = trimmed.includes("-") ? trimmed.split("-")[0] : trimmed
    const parsed = Number(firstPart.trim())
    if (Number.isFinite(parsed)) {
      return parsed
    }
  }

  if (typeof seqStart === "number" && Number.isFinite(seqStart)) {
    return seqStart
  }

  return undefined
}

export function sanitizeTitle(title: string): string {
  return title.replace(/\s*\(ITA\)\s*/gi, "").trim()
}

export function mapAnimeToShowEntry(anime: AUAnime): TeeviShowEntry {
  const languages = extractAnimeLanguages(anime)
  const episodesCount = resolveUnifiedEpisodesCount(anime)
  const posterURL = rewriteImageUrl(anime.images?.poster ?? undefined)

  return {
    kind: resolveShowKind(anime, episodesCount),
    id: formatAUShowId(anime),
    title: sanitizeTitle(anime.title),
    language: languages[0] ?? "ja",
    ...(languages.length > 0 ? { languages } : {}),
    ...(posterURL ? { posterURL } : {}),
    ...(typeof anime.year === "number" && anime.year > 0
      ? { year: anime.year }
      : {}),
  }
}

export function mapAUVideoAssetToTeeviVideoAsset(
  asset: AUVideoAsset,
  userAgent?: string,
): TeeviVideoAsset {
  const headers: Record<string, string> = {
    Referer: asset.referer,
  }

  if (userAgent) {
    headers["User-Agent"] = userAgent
  }

  const language = mapAULanguageToIso(asset.language)
  const hardsubLanguage = language && language !== "it" ? "it" : undefined

  return {
    url: asset.url,
    headers,
    ...(language ? { language } : {}),
    ...(hardsubLanguage ? { hardsubLanguage } : {}),
    ...(asset.server ? { server: asset.server } : {}),
  }
}
