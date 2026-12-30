export const DEFAULT_API_URL = "https://animeunity.cv/"

const ANIME_UNITY_HOST_REGEX = /^(?:www\.)?animeunity[a-z0-9-]*\.[a-z]{2,}$/i
const ANIME_UNITY_IMG_HOST_REGEX =
  /^img\.animeunity[a-z0-9-]*\.[a-z]{2,}$/i

let resolvedApiUrl: URL | null = null

function cloneUrl(url: URL): URL {
  return new URL(url.toString())
}

function getConfiguredApiUrl(): URL {
  const configured =
    typeof import.meta !== "undefined"
      ? import.meta.env?.VITE_UPDATABLE_API_URL
      : undefined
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

export function getApiUrl(): URL {
  return resolvedApiUrl ? cloneUrl(resolvedApiUrl) : getConfiguredApiUrl()
}

export function updateResolvedApiUrl(finalUrl?: string): void {
  if (!finalUrl || typeof finalUrl !== "string") {
    return
  }

  let parsed: URL
  try {
    parsed = new URL(finalUrl)
  } catch {
    return
  }

  if (parsed.protocol !== "https:") {
    return
  }

  if (!ANIME_UNITY_HOST_REGEX.test(parsed.hostname)) {
    return
  }

  resolvedApiUrl = new URL("/", parsed.origin)
}

export function resetApiUrlCache(): void {
  resolvedApiUrl = null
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

  return `${cdnOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
}
