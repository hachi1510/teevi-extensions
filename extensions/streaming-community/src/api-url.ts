import { cheerio } from "@hachi/html-scraper"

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

  if (!STREAMING_COMMUNITY_HOST_REGEX.test(parsed.hostname)) {
    return undefined
  }

  return new URL("/", parsed.origin)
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
  return `https://cdn.${apiUrl.hostname.replace(/^www\./i, "")}`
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

  if (!STREAMING_COMMUNITY_CDN_HOST_REGEX.test(parsed.hostname)) {
    return rawUrl
  }

  const cdnOrigin = getCdnOrigin(apiUrl)
  if (parsed.origin === cdnOrigin) {
    return rawUrl
  }

  return `${cdnOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
}

async function fetchFromTelegraphApi(): Promise<URL | undefined> {
  const response = await fetch(TELEGRAPH_API_URL, {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
  })

  if (!response.ok) {
    return undefined
  }

  const data = (await response.json()) as TelegraphApiResponse
  if (!data?.ok || !data.result) {
    return undefined
  }

  return extractApiUrlFromTelegraphContent(
    data.result.content,
    data.result.description,
  )
}

async function fetchFromTelegraphHtml(): Promise<URL | undefined> {
  const response = await fetch(TELEGRAPH_HTML_URL, {
    method: "GET",
    headers: {
      Accept: "text/html, application/xhtml+xml",
    },
  })

  if (!response.ok) {
    return undefined
  }

  const html = await response.text()
  return extractApiUrlFromHtml(html)
}

async function fetchFreshUrl(): Promise<URL | undefined> {
  try {
    const apiUrl = await fetchFromTelegraphApi()
    if (apiUrl) {
      return apiUrl
    }
  } catch {
    // Fall through to HTML fallback
  }

  try {
    const htmlUrl = await fetchFromTelegraphHtml()
    if (htmlUrl) {
      return htmlUrl
    }
  } catch {
    // Handled by caller
  }

  return undefined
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
    const resolved = await fetchFreshUrl()
    if (resolved) {
      const fetchedAt = Date.now()
      cached = {
        url: cloneUrl(resolved),
        fetchedAt,
        expiresAt: fetchedAt + DEFAULT_TTL_MS,
      }
      return resolved
    }

    if (cached) {
      return cloneUrl(cached.url)
    }

    throw new Error(
      "Failed to resolve StreamingCommunity API URL from Telegraph",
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
