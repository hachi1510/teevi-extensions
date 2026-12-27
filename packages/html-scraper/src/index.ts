import { load } from "cheerio"

export * as cheerio from "cheerio"
export type { CheerioAPI } from "cheerio"

export type HTMLFetchOptions = {
  referer?: string
}

export type HTMLFetchErrorKind = "network" | "timeout" | "http"

export type HTMLFetchErrorOptions = {
  kind: HTMLFetchErrorKind
  url: string
  status?: number
  statusText?: string
  isBotProtection?: boolean
  cause?: unknown
}

export class HTMLFetchError extends Error {
  readonly kind: HTMLFetchErrorKind
  readonly url: string
  readonly status?: number
  readonly statusText?: string
  readonly isBotProtection: boolean
  readonly cause?: unknown

  constructor(message: string, options: HTMLFetchErrorOptions) {
    super(message)
    Object.setPrototypeOf(this, new.target.prototype)
    this.name = "HTMLFetchError"
    this.kind = options.kind
    this.url = options.url
    this.status = options.status
    this.statusText = options.statusText
    this.isBotProtection = options.isBotProtection ?? false
    this.cause = options.cause
  }
}

function getHeaderCaseInsensitive(
  headers: unknown,
  name: string
): string | undefined {
  if (!headers || typeof headers !== "object") {
    return undefined
  }

  const headerObj = headers as { get?: unknown }
  if (typeof headerObj.get === "function") {
    try {
      const value = (headerObj.get as (k: string) => unknown)(name)
      return typeof value === "string" ? value : undefined
    } catch {
      return undefined
    }
  }

  const target = name.toLowerCase()
  const record = headers as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === target) {
      const value = record[key]
      return typeof value === "string" ? value : undefined
    }
  }

  return undefined
}

async function readResponseTextSafely(response: Response): Promise<string> {
  if (!response || typeof response.text !== "function") {
    return ""
  }

  try {
    const text = await response.text()
    return typeof text === "string" ? text : ""
  } catch {
    return ""
  }
}

function isTimeoutError(error: unknown): boolean {
  if (error && typeof error === "object" && "name" in error) {
    const name = (error as { name?: unknown }).name
    if (name === "AbortError" || name === "TimeoutError") {
      return true
    }
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error &&
            typeof error === "object" &&
            "message" in error &&
            typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : ""

  return /\btimed?\s*out\b|code=-1001/i.test(message)
}

export function isBotProtectionHtml(html: string): boolean {
  const lower = html.toLowerCase()
  if (
    lower.includes("cf-browser-verification") ||
    lower.includes("/cdn-cgi/challenge-platform") ||
    lower.includes("cf_chl_opt") ||
    lower.includes("checking your browser before accessing")
  ) {
    return true
  }

  const titleMatch = lower.match(/<title[^>]*>([\s\S]*?)<\/title>/)
  const title = titleMatch?.[1] ?? ""
  if (title.includes("just a moment")) {
    return true
  }

  if (
    title.includes("attention required") &&
    (title.includes("cloudflare") || lower.includes("cloudflare"))
  ) {
    return true
  }

  return false
}

export async function fetchHTMLDocument(
  input: RequestInfo | URL,
  options: HTMLFetchOptions = {}
) {
  const url = typeof input === "string" ? input : String(input)
  let response: Response

  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "text/html, application/xhtml+xml",
        "Accept-Encoding": "gzip, deflate, br",
        "Accept-Language": "it-IT,it;q=0.9,en-US;q=0.8,en;q=0.7",
        Referer: options.referer ?? "https://www.google.it/",
        Connection: "keep-alive",
        "Cache-Control": "no-cache",
      },
    })
  } catch (error) {
    const kind: HTMLFetchErrorKind = isTimeoutError(error)
      ? "timeout"
      : "network"
    const detail = error instanceof Error ? error.message : String(error)
    throw new HTMLFetchError(`Failed to fetch HTML from ${url}: ${detail}`, {
      kind,
      url,
      cause: error,
    })
  }

  if (!response.ok) {
    let isBotProtection =
      getHeaderCaseInsensitive(
        response.headers,
        "cf-mitigated"
      )?.toLowerCase() === "challenge"

    if (
      !isBotProtection &&
      (response.status === 403 ||
        response.status === 429 ||
        response.status === 503)
    ) {
      const body = await readResponseTextSafely(response)
      isBotProtection = isBotProtectionHtml(body)
    }

    const statusText =
      typeof response.statusText === "string" ? response.statusText : ""
    const statusSuffix = statusText ? ` ${statusText}` : ""

    throw new HTMLFetchError(
      `Failed to fetch HTML from ${input}: ${response.status}${statusSuffix}`,
      {
        kind: "http",
        url,
        status: response.status,
        statusText,
        isBotProtection,
      }
    )
  }

  let body: string
  try {
    body = await response.text()
  } catch (error) {
    const kind: HTMLFetchErrorKind = isTimeoutError(error)
      ? "timeout"
      : "network"
    const detail = error instanceof Error ? error.message : String(error)
    throw new HTMLFetchError(`Failed to read HTML from ${url}: ${detail}`, {
      kind,
      url,
      cause: error,
    })
  }
  return load(body)
}
