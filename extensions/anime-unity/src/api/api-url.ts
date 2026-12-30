export const DEFAULT_API_URL = "https://animeunity.cv/"

const ANIME_UNITY_HOST_REGEX = /^(?:www\.)?animeunity[a-z0-9-]*\.[a-z]{2,}$/i
const ANIME_UNITY_IMG_HOST_REGEX =
  /^img\.animeunity[a-z0-9-]*\.[a-z]{2,}$/i

export function getApiUrl(): URL {
  const configured = import.meta.env.VITE_UPDATABLE_API_URL
  const raw =
    typeof configured === "string" && configured.trim().length > 0
      ? configured.trim()
      : DEFAULT_API_URL

  try {
    const parsed = new URL(raw)
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return new URL("/", parsed.origin)
    }
  } catch {
    // Fall back to default URL when configured value is invalid
  }

  return new URL(DEFAULT_API_URL)
}

export function extractAnimeUnityOrigin(rawUrl?: string): URL | undefined {
  if (!rawUrl || typeof rawUrl !== "string") {
    return undefined
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return undefined
  }

  if (parsed.protocol !== "https:") {
    return undefined
  }

  if (!ANIME_UNITY_HOST_REGEX.test(parsed.hostname)) {
    return undefined
  }

  return new URL("/", parsed.origin)
}

export function getOriginReferer(url: URL): string {
  const origin =
    url.origin && url.origin !== "null"
      ? url.origin
      : `${url.protocol}//${url.host}`
  return `${origin.replace(/\/+$/, "")}/`
}

export function getImageCdnOrigin(apiUrl: URL): string {
  return `https://img.${apiUrl.hostname.replace(/^www\./i, "")}`
}

export function rewriteImageUrl(
  rawUrl: string | undefined,
  apiUrl: URL = getApiUrl(),
): string | undefined {
  if (!rawUrl) {
    return rawUrl
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return rawUrl
  }

  if (!ANIME_UNITY_IMG_HOST_REGEX.test(parsed.hostname)) {
    return rawUrl
  }

  const cdnOrigin = getImageCdnOrigin(apiUrl)
  if (parsed.origin === cdnOrigin) {
    return rawUrl
  }

  const search = parsed.search || ""
  const hash = parsed.hash || ""
  return `${cdnOrigin}${parsed.pathname}${search}${hash}`
}
