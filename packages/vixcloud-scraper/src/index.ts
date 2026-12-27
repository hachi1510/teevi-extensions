import { fetchHTMLDocument, isBotProtectionHtml } from "@hachi/html-scraper"

export type VixcloudFetchOptions = {
  referer?: string
}

export type VixcloudErrorCode =
  | "INVALID_EMBED_URL"
  | "FETCH_FAILED"
  | "ACCESS_BLOCKED"
  | "PLAYLIST_NOT_FOUND"
  | "PLAYLIST_TOKEN_NOT_FOUND"

export class VixcloudError extends Error {
  readonly code: VixcloudErrorCode
  readonly cause?: unknown

  constructor(code: VixcloudErrorCode, message: string, cause?: unknown) {
    super(message)
    Object.setPrototypeOf(this, new.target.prototype)
    this.name = "VixcloudError"
    this.code = code
    this.cause = cause
  }
}

export async function fetchVixcloudPlaylists(
  source: URL,
  options: VixcloudFetchOptions = {}
): Promise<URL[]> {
  const id = extractEmbedId(source)

  let html: Awaited<ReturnType<typeof fetchHTMLDocument>>
  try {
    html = await fetchHTMLDocument(
      source,
      options.referer ? { referer: options.referer } : {}
    )
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : `Failed to fetch Vixcloud embed: ${String(error)}`
    throw new VixcloudError("FETCH_FAILED", message, error)
  }

  const scriptContents = html("script")
    .toArray()
    .map((el) => html(el).text())

  const masterPlaylistScript =
    scriptContents.find((text) => text.includes("window.masterPlaylist")) ??
    scriptContents.join("\n")
  const streamsScript =
    scriptContents.find((text) => text.includes("window.streams")) ??
    masterPlaylistScript

  const masterPlaylistMatch = masterPlaylistScript.match(
    /window\.masterPlaylist\s*=\s*\{/
  )
  const masterPlaylistBlock = masterPlaylistMatch?.index !== undefined
    ? extractBalancedBlock(
        masterPlaylistScript,
        masterPlaylistMatch.index + masterPlaylistMatch[0].length - 1,
        "{",
        "}"
      )
    : null

  const paramsContainer = masterPlaylistBlock ?? masterPlaylistScript
  const paramsMatch = paramsContainer.match(/params\s*:\s*\{/)
  const paramsBlock = paramsMatch?.index !== undefined
    ? extractBalancedBlock(
        paramsContainer,
        paramsMatch.index + paramsMatch[0].length - 1,
        "{",
        "}"
      )
    : null

  if (!paramsBlock) {
    if (isBotProtectionHtml(html.html())) {
      throw new VixcloudError(
        "ACCESS_BLOCKED",
        "Vixcloud access blocked by bot protection"
      )
    }
    throw new VixcloudError("PLAYLIST_NOT_FOUND", "Playlist not found")
  }

  const extractedParams = extractParams(paramsBlock)
  if (!extractedParams.some(([key]) => key === "token")) {
    throw new VixcloudError(
      "PLAYLIST_TOKEN_NOT_FOUND",
      "Playlist token not found"
    )
  }

  let masterPlaylistUrl: string | undefined
  if (masterPlaylistBlock) {
    const withoutParams = masterPlaylistBlock.replace(paramsBlock, "")
    const urlMatch = withoutParams.match(
      /(?:^|[,{\s])['"]?url['"]?\s*:\s*(['"])([^'"]+)\1/
    )
    masterPlaylistUrl = urlMatch?.[2]
  }

  const baseURLs = getPlaylistBaseURLs(
    id,
    source,
    streamsScript,
    masterPlaylistUrl
  )

  const sourceCanPlayFHD = getQueryParam(source, "canPlayFHD")
  const isSourceFHDEnabled =
    sourceCanPlayFHD !== undefined &&
    sourceCanPlayFHD !== "0" &&
    sourceCanPlayFHD.toLowerCase() !== "false"
  const enableFHD =
    isSourceFHDEnabled ||
    /window\.canPlayFHD\s*=\s*true\b/.test(masterPlaylistScript)

  const shouldAddB = getQueryParam(source, "b") === "1"
  const scz = getQueryParam(source, "scz")
  const lang = getQueryParam(source, "lang")

  const paramsToApply: Array<[string, string]> = [...extractedParams]

  if (shouldAddB) {
    paramsToApply.push(["b", "1"])
  }

  if (enableFHD) {
    paramsToApply.push(["h", "1"])
  }

  if (scz) {
    paramsToApply.push(["scz", scz])
  }

  if (lang) {
    paramsToApply.push(["lang", lang])
  }

  const seen = new Set<string>()
  const results: URL[] = []

  for (const baseURL of baseURLs) {
    const playlistURL = buildPlaylistURL(baseURL, paramsToApply)

    const serialized = playlistURL.toString()
    if (!seen.has(serialized)) {
      seen.add(serialized)
      results.push(playlistURL)
    }
  }

  return results
}

export async function fetchVixcloudPlaylist(
  source: URL,
  options: VixcloudFetchOptions = {}
): Promise<URL> {
  const playlists = await fetchVixcloudPlaylists(source, options)
  if (playlists.length === 0) {
    throw new VixcloudError("PLAYLIST_NOT_FOUND", "Playlist not found")
  }
  return playlists[0]
}

function extractEmbedId(source: URL): string {
  const match = source.pathname.match(/\/embed\/(?:[^/]+\/)*([^/]+)/)
  const id = match?.[1]?.trim()
  if (!id) {
    throw new VixcloudError(
      "INVALID_EMBED_URL",
      "Missing ID from vixcloud url"
    )
  }
  return id
}

function extractBalancedBlock(
  text: string,
  openIndex: number,
  openChar: "{" | "[",
  closeChar: "}" | "]"
): string | null {
  if (text[openIndex] !== openChar) {
    return null
  }

  let depth = 0
  let inString: "'" | '"' | null = null
  let isEscaped = false

  for (let i = openIndex; i < text.length; i++) {
    const char = text[i]

    if (inString) {
      if (isEscaped) {
        isEscaped = false
      } else if (char === "\\") {
        isEscaped = true
      } else if (char === inString) {
        inString = null
      }
      continue
    }

    if (char === "'" || char === '"') {
      inString = char
      continue
    }

    if (char === openChar) {
      depth++
    } else if (char === closeChar) {
      depth--
      if (depth === 0) {
        return text.slice(openIndex, i + 1)
      }
    }
  }

  return null
}

function extractParams(paramsBlock: string): Array<[string, string]> {
  const paramRegex =
    /(?:['"]([\w-]+)['"]|([\w-]+))\s*:\s*(?:'([^']*)'|"([^"]*)"|([0-9]+(?:\.[0-9]+)?))/g
  const entries: Array<[string, string]> = []

  for (const match of paramsBlock.matchAll(paramRegex)) {
    const key = match[1] ?? match[2]
    const value = match[3] ?? match[4] ?? match[5]
    if (key && value) {
      entries.push([key, value])
    }
  }

  return entries
}

function getQueryParam(url: URL, key: string): string | undefined {
  const value = url.searchParams?.get(key)
  return typeof value === "string" ? value : undefined
}

function getOrigin(url: URL): string {
  const origin =
    url.origin && url.origin !== "null"
      ? url.origin
      : `${url.protocol}//${url.host}`
  return origin.replace(/\/+$/, "")
}

function resolveURL(raw: string, base: URL): URL {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    return new URL(raw)
  }
  if (raw.startsWith("//")) {
    return new URL(`${base.protocol}${raw}`)
  }
  return new URL(raw, base)
}

function deduplicateParams(
  params: Array<[string, string]>
): Array<[string, string]> {
  const entries: Array<[string, string]> = []
  const indexByKey = new Map<string, number>()

  for (const [key, value] of params) {
    const existingIndex = indexByKey.get(key)
    if (existingIndex !== undefined) {
      entries[existingIndex] = [key, value]
    } else {
      indexByKey.set(key, entries.length)
      entries.push([key, value])
    }
  }

  return entries
}

function buildPlaylistURL(baseURL: URL, params: Array<[string, string]>): URL {
  const dedupedParams = deduplicateParams(params)
  const playlistURL = new URL(baseURL.toString())

  if (typeof playlistURL.searchParams?.set === "function") {
    for (const [key, value] of dedupedParams) {
      playlistURL.searchParams.set(key, value)
    }
    return playlistURL
  }

  if (typeof playlistURL.searchParams?.delete === "function") {
    for (const [key, value] of dedupedParams) {
      playlistURL.searchParams.delete(key)
      playlistURL.searchParams.append(key, value)
    }
    return playlistURL
  }

  const hasCollision = dedupedParams.some(
    ([key]) =>
      getQueryParam(playlistURL, key) !== undefined ||
      Boolean(playlistURL.searchParams?.has?.(key))
  )

  if (!hasCollision && typeof playlistURL.searchParams?.append === "function") {
    for (const [key, value] of dedupedParams) {
      playlistURL.searchParams.append(key, value)
    }
    return playlistURL
  }

  const raw = baseURL.toString()
  const hashIndex = raw.indexOf("#")
  const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex)
  const hashPart = hashIndex === -1 ? "" : raw.slice(hashIndex)
  const queryIndex = beforeHash.indexOf("?")
  const basePart = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex)
  const existingQuery =
    queryIndex === -1 ? "" : beforeHash.slice(queryIndex + 1)

  const incomingKeys = new Set(dedupedParams.map(([key]) => key))
  const retainedPairs: string[] = []

  if (existingQuery) {
    for (const pair of existingQuery.split("&")) {
      if (!pair) {
        continue
      }
      const eqIndex = pair.indexOf("=")
      const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex)
      let decodedKey = rawKey
      try {
        decodedKey = decodeURIComponent(rawKey.replace(/\+/g, " "))
      } catch {
        // Keep raw key when percent-decoding fails
      }
      if (!incomingKeys.has(decodedKey)) {
        retainedPairs.push(pair)
      }
    }
  }

  for (const [key, value] of dedupedParams) {
    retainedPairs.push(
      `${encodeURIComponent(key)}=${encodeURIComponent(value)}`
    )
  }

  const queryPart = retainedPairs.length > 0 ? `?${retainedPairs.join("&")}` : ""
  return new URL(`${basePart}${queryPart}${hashPart}`)
}

function getPlaylistBaseURLs(
  id: string,
  source: URL,
  streamsScript: string,
  masterPlaylistUrl?: string
): URL[] {
  const streams = extractStreams(streamsScript, source)
  if (streams.length > 0) {
    return streams
  }

  if (masterPlaylistUrl) {
    try {
      return [resolveURL(masterPlaylistUrl, source)]
    } catch {
      // Ignore invalid masterPlaylist URL and fall back to source origin
    }
  }

  return [new URL(`${getOrigin(source)}/playlist/${id}`)]
}

function extractStreams(script: string, base: URL): URL[] {
  const match = script.match(/window\.streams\s*=\s*\[/)
  if (match?.index === undefined) {
    return []
  }

  const arrayBlock = extractBalancedBlock(
    script,
    match.index + match[0].length - 1,
    "[",
    "]"
  )
  if (!arrayBlock) {
    return []
  }

  try {
    const parsed = JSON.parse(arrayBlock)
    if (!Array.isArray(parsed)) {
      return []
    }

    const active: Array<{ url?: unknown }> = []
    const inactive: Array<{ url?: unknown }> = []

    for (const stream of parsed) {
      if (stream && typeof stream === "object") {
        if (Boolean((stream as { active?: unknown }).active)) {
          active.push(stream as { url?: unknown })
        } else {
          inactive.push(stream as { url?: unknown })
        }
      }
    }

    const seen = new Set<string>()
    const urls: URL[] = []

    for (const stream of [...active, ...inactive]) {
      if (typeof stream.url !== "string" || !stream.url.trim()) {
        continue
      }
      try {
        const url = resolveURL(stream.url, base)
        const serialized = url.toString()
        if (!seen.has(serialized)) {
          seen.add(serialized)
          urls.push(url)
        }
      } catch {
        // Skip invalid stream URLs
      }
    }

    return urls
  } catch {
    return []
  }
}
