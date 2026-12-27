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

  const sourceCanPlayFHD = source.searchParams.get("canPlayFHD")
  const isSourceFHDEnabled =
    sourceCanPlayFHD !== null &&
    sourceCanPlayFHD !== "0" &&
    sourceCanPlayFHD.toLowerCase() !== "false"
  const enableFHD =
    isSourceFHDEnabled ||
    /window\.canPlayFHD\s*=\s*true\b/.test(masterPlaylistScript)

  const shouldAddB = source.searchParams.get("b") === "1"
  const scz = source.searchParams.get("scz")
  const lang = source.searchParams.get("lang")

  const seen = new Set<string>()
  const results: URL[] = []

  for (const baseURL of baseURLs) {
    const playlistURL = new URL(baseURL.toString())

    for (const [key, value] of extractedParams) {
      playlistURL.searchParams.set(key, value)
    }

    if (shouldAddB) {
      playlistURL.searchParams.set("b", "1")
    }

    if (enableFHD) {
      playlistURL.searchParams.set("h", "1")
    }

    if (scz) {
      playlistURL.searchParams.set("scz", scz)
    }

    if (lang) {
      playlistURL.searchParams.set("lang", lang)
    }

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

function getPlaylistBaseURLs(
  id: string,
  source: URL,
  streamsScript: string,
  masterPlaylistUrl?: string
): URL[] {
  const streams = extractStreams(streamsScript, source.origin)
  if (streams.length > 0) {
    return streams
  }

  if (masterPlaylistUrl) {
    try {
      return [new URL(masterPlaylistUrl, source.origin)]
    } catch {
      // Ignore invalid masterPlaylist URL and fall back to source origin
    }
  }

  return [new URL(`/playlist/${id}`, source.origin)]
}

function extractStreams(script: string, origin: string): URL[] {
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
        const url = new URL(stream.url, origin)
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
