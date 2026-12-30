import { cheerio } from "@hachi/html-scraper"
import { StreamingCommunityError } from "./errors"

export const TELEGRAPH_API_URL =
  "https://api.telegra.ph/getPage/Link-Aggiornato-StreamingCommunity-09-29?return_content=true"
export const TELEGRAPH_HTML_URL =
  "https://telegra.ph/Link-Aggiornato-StreamingCommunity-09-29"

export const DEFAULT_TTL_MS = 15 * 60 * 1000
export const FORCE_REFRESH_COOLDOWN_MS = 15 * 1000

const URL_REGEX = /https:\/\/[^\s"'<>]+/gi
const STREAMING_COMMUNITY_HOST_REGEX =
  /^(?:www\.)?streamingcommunity[a-z0-9-]*\.[a-z]{2,}$/i
const STREAMING_COMMUNITY_CDN_HOST_REGEX =
  /^cdn\.streamingcommunity[a-z0-9-]*\.[a-z]{2,}$/i

export type TelegraphNode =
  | string
  | {
      tag?: string
      attrs?: Record<string, string>
      children?: TelegraphNode[]
    }

type TelegraphApiResponse = {
  ok?: boolean
  result?: {
    content?: TelegraphNode[]
    description?: string
  }
}

type CachedEntry = {
  url: URL
  fetchedAt: number
  expiresAt: number
}

let cached: CachedEntry | null = null
let inflight: Promise<URL> | null = null

function cloneUrl(url: URL): URL {
  return new URL(url.toString())
}

function getHostname(url: URL): string {
  if (typeof url.hostname === "string" && url.hostname.length > 0) {
    return url.hostname
  }
  if (typeof url.host === "string" && url.host.length > 0) {
    return url.host.replace(/:\d+$/, "")
  }
  return ""
}

function getOrigin(url: URL): string {
  if (
    typeof url.origin === "string" &&
    url.origin.length > 0 &&
    url.origin !== "null"
  ) {
    return url.origin.replace(/\/+$/, "")
  }
  const protocol = typeof url.protocol === "string" ? url.protocol : ""
  const host =
    typeof url.host === "string" && url.host.length > 0
      ? url.host
      : getHostname(url)
  return protocol && host ? `${protocol}//${host}` : ""
}

export function normalizeCandidateUrl(raw: string): URL | undefined {
  const trimmed = raw.trim().replace(/[),.;]+$/, "")
  if (!trimmed) {
    return undefined
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }

  if (parsed.protocol !== "https:") {
    return undefined
  }

  const hostname = getHostname(parsed)
  if (!hostname || !STREAMING_COMMUNITY_HOST_REGEX.test(hostname)) {
    return undefined
  }

  const origin = getOrigin(parsed)
  if (!origin) {
    return undefined
  }

  return new URL("/", origin)
}

export function selectBestApiUrl(candidates: string[]): URL | undefined {
  for (const candidate of candidates) {
    const normalized = normalizeCandidateUrl(candidate)
    if (normalized) {
      return normalized
    }
  }

  return undefined
}

function collectTelegraphCandidates(
  nodes: TelegraphNode[] | undefined,
  hrefs: string[],
  texts: string[],
): void {
  if (!nodes) {
    return
  }

  for (const node of nodes) {
    if (typeof node === "string") {
      const matches = node.match(URL_REGEX)
      if (matches) {
        texts.push(...matches)
      }
      continue
    }

    const href = node.attrs?.href
    if (href) {
      hrefs.push(href)
    }

    if (node.children) {
      collectTelegraphCandidates(node.children, hrefs, texts)
    }
  }
}

export function extractApiUrlFromTelegraphContent(
  content?: TelegraphNode[],
  description?: string,
): URL | undefined {
  const hrefs: string[] = []
  const texts: string[] = []
  const descriptions: string[] = []

  collectTelegraphCandidates(content, hrefs, texts)

  if (description) {
    const matches = description.match(URL_REGEX)
    if (matches) {
      descriptions.push(...matches)
    }
  }

  return selectBestApiUrl([...hrefs, ...texts, ...descriptions])
}

export function extractApiUrlFromHtml(html: string): URL | undefined {
  const $ = cheerio.load(html)
  const selector = $("article").length > 0 ? "article a[href]" : "a[href]"
  const hrefs: string[] = []

  $(selector).each((_idx, el) => {
    const href = $(el).attr("href")
    if (href) {
      hrefs.push(href)
    }
  })

  return selectBestApiUrl(hrefs)
}

export function getCdnOrigin(apiUrl: URL): string {
  return `https://cdn.${getHostname(apiUrl).replace(/^www\./i, "")}`
}

export function rewriteCdnUrl(
  rawUrl: string | undefined,
  apiUrl: URL,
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

  const hostname = getHostname(parsed)
  if (!hostname || !STREAMING_COMMUNITY_CDN_HOST_REGEX.test(hostname)) {
    return rawUrl
  }

  const cdnOrigin = getCdnOrigin(apiUrl)
  if (getOrigin(parsed) === cdnOrigin) {
    return rawUrl
  }

  const serialized =
    typeof parsed.toString === "function" ? parsed.toString() : ""
  const authorityMatch = serialized.match(
    /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+([\s\S]*)$/i,
  )
  if (authorityMatch) {
    return `${cdnOrigin}${authorityMatch[1]}`
  }

  const pathname = typeof parsed.pathname === "string" ? parsed.pathname : ""
  const search = typeof parsed.search === "string" ? parsed.search : ""
  const hash = typeof parsed.hash === "string" ? parsed.hash : ""
  return `${cdnOrigin}${pathname}${search}${hash}`
}

type TelegraphAttemptResult =
  | { ok: true; url: URL }
  | { ok: false; kind: "network" | "http" | "not_found"; cause?: unknown }

type FreshUrlResult =
  | { ok: true; url: URL }
  | {
      ok: false
      reason:
        | "ADDRESS_SOURCE_UNREACHABLE"
        | "ADDRESS_SOURCE_UNAVAILABLE"
        | "ADDRESS_NOT_FOUND"
      cause?: unknown
    }

async function fetchFromTelegraphApi(): Promise<TelegraphAttemptResult> {
  let response: Response
  try {
    response = await fetch(TELEGRAPH_API_URL, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    })
  } catch (error) {
    return { ok: false, kind: "network", cause: error }
  }

  if (!response.ok) {
    return { ok: false, kind: "http" }
  }

  let data: TelegraphApiResponse
  try {
    data = (await response.json()) as TelegraphApiResponse
  } catch (error) {
    return { ok: false, kind: "not_found", cause: error }
  }

  if (!data?.ok || !data.result) {
    return { ok: false, kind: "not_found" }
  }

  const url = extractApiUrlFromTelegraphContent(
    data.result.content,
    data.result.description,
  )
  return url ? { ok: true, url } : { ok: false, kind: "not_found" }
}

async function fetchFromTelegraphHtml(): Promise<TelegraphAttemptResult> {
  let response: Response
  try {
    response = await fetch(TELEGRAPH_HTML_URL, {
      method: "GET",
      headers: {
        Accept: "text/html, application/xhtml+xml",
      },
    })
  } catch (error) {
    return { ok: false, kind: "network", cause: error }
  }

  if (!response.ok) {
    return { ok: false, kind: "http" }
  }

  let html: string
  try {
    html = await response.text()
  } catch (error) {
    return { ok: false, kind: "network", cause: error }
  }
  const url = extractApiUrlFromHtml(html)
  return url ? { ok: true, url } : { ok: false, kind: "not_found" }
}

async function fetchFreshUrl(): Promise<FreshUrlResult> {
  const apiResult = await fetchFromTelegraphApi()
  if (apiResult.ok) {
    return apiResult
  }

  const htmlResult = await fetchFromTelegraphHtml()
  if (htmlResult.ok) {
    return htmlResult
  }

  const reason =
    apiResult.kind === "not_found" || htmlResult.kind === "not_found"
      ? "ADDRESS_NOT_FOUND"
      : apiResult.kind === "http" || htmlResult.kind === "http"
        ? "ADDRESS_SOURCE_UNAVAILABLE"
        : "ADDRESS_SOURCE_UNREACHABLE"

  return {
    ok: false,
    reason,
    cause: htmlResult.cause ?? apiResult.cause,
  }
}

export function getCurrentApiURL(): URL | undefined {
  return cached ? cloneUrl(cached.url) : undefined
}

export function resetApiUrlCache(): void {
  cached = null
  inflight = null
}

export async function resolveApiURL(
  options: { forceRefresh?: boolean } = {},
): Promise<URL> {
  const forceRefresh = options.forceRefresh ?? false
  const now = Date.now()

  if (cached) {
    if (!forceRefresh && now < cached.expiresAt) {
      return cloneUrl(cached.url)
    }

    if (forceRefresh && now - cached.fetchedAt < FORCE_REFRESH_COOLDOWN_MS) {
      return cloneUrl(cached.url)
    }
  }

  if (inflight !== null) {
    return cloneUrl(await inflight)
  }

  const request = (async () => {
    const result = await fetchFreshUrl()
    if (result.ok) {
      const fetchedAt = Date.now()
      cached = {
        url: cloneUrl(result.url),
        fetchedAt,
        expiresAt: fetchedAt + DEFAULT_TTL_MS,
      }
      return result.url
    }

    if (cached) {
      return cloneUrl(cached.url)
    }

    throw new StreamingCommunityError(
      result.reason,
      "Failed to resolve StreamingCommunity API URL from Telegraph",
      result.cause,
    )
  })()

  inflight = request

  try {
    return cloneUrl(await request)
  } finally {
    if (inflight === request) {
      inflight = null
    }
  }
}
