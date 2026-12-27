import {
  type CheerioAPI,
  HTMLFetchError,
  isBotProtectionHtml,
} from "@hachi/html-scraper"
import { VixcloudError } from "@hachi/vixcloud-scraper"

export type StreamingCommunityOperation =
  | "search"
  | "show"
  | "episodes"
  | "video"

export type ErrorLanguage = "it" | "en"

export type StreamingCommunityErrorCode =
  | "ADDRESS_SOURCE_UNREACHABLE"
  | "ADDRESS_SOURCE_UNAVAILABLE"
  | "ADDRESS_NOT_FOUND"
  | "SITE_UNREACHABLE"
  | "SITE_TIMEOUT"
  | "SITE_ISP_BLOCKED"
  | "SITE_ACCESS_BLOCKED"
  | "RATE_LIMITED"
  | "SITE_MAINTENANCE"
  | "SITE_UNAVAILABLE"
  | "CONTENT_NOT_FOUND"
  | "SITE_DATA_UNEXPECTED"
  | "INVALID_MEDIA_ID"
  | "VIDEO_SOURCE_MISSING"
  | "VIDEO_SOURCE_INVALID"
  | "VIDEO_HOST_UNREACHABLE"
  | "VIDEO_HOST_TIMEOUT"
  | "VIDEO_ACCESS_BLOCKED"
  | "VIDEO_HOST_UNAVAILABLE"
  | "VIDEO_REMOVED"
  | "VIDEO_STREAM_NOT_FOUND"
  | "VIDEO_AUTHORIZATION_FAILED"
  | "UNKNOWN"

export type HtmlIssueCode =
  | "SITE_ACCESS_BLOCKED"
  | "SITE_ISP_BLOCKED"
  | "SITE_MAINTENANCE"
  | "CONTENT_NOT_FOUND"

export class StreamingCommunityError extends Error {
  readonly code: StreamingCommunityErrorCode
  readonly cause?: unknown

  constructor(
    code: StreamingCommunityErrorCode,
    message: string,
    cause?: unknown,
  ) {
    super(message)
    Object.setPrototypeOf(this, new.target.prototype)
    this.name = "StreamingCommunityError"
    this.code = code
    this.cause = cause
  }
}

export function resolveErrorLanguage(language?: string): ErrorLanguage {
  const runtimeLanguage =
    typeof globalThis !== "undefined" &&
    typeof globalThis.Teevi?.language === "string"
      ? globalThis.Teevi.language
      : undefined
  const candidate = (language ?? runtimeLanguage)?.trim()
  if (!candidate || /^it(?:[-_]|$)/i.test(candidate)) {
    return "it"
  }
  return "en"
}

export function detectHtmlIssueCode(
  html: CheerioAPI,
): HtmlIssueCode | undefined {
  const rawHtml = html.html()
  if (isBotProtectionHtml(rawHtml)) {
    return "SITE_ACCESS_BLOCKED"
  }

  const title = html("title").text().toLowerCase()
  const heading = html("h1").text().toLowerCase()
  const body = html("body").text().toLowerCase()
  const titleAndHeading = `${title} ${heading}`
  const titleAndBody = `${title} ${body}`

  if (
    titleAndBody.includes("piracy shield") ||
    titleAndBody.includes("sito bloccato") ||
    titleAndBody.includes("accesso inibito") ||
    (titleAndBody.includes("agcom") &&
      (titleAndBody.includes("blocc") ||
        titleAndBody.includes("inibit") ||
        titleAndBody.includes("deliber")))
  ) {
    return "SITE_ISP_BLOCKED"
  }

  if (
    titleAndHeading.includes("manutenzione") ||
    titleAndHeading.includes("maintenance") ||
    titleAndHeading.includes("stiamo tornando")
  ) {
    return "SITE_MAINTENANCE"
  }

  if (
    titleAndHeading.includes("404") ||
    titleAndHeading.includes("not found") ||
    titleAndHeading.includes("non trovata") ||
    titleAndHeading.includes("pagina non trovata")
  ) {
    return "CONTENT_NOT_FOUND"
  }

  return undefined
}

export function classifyError(error: unknown): StreamingCommunityErrorCode {
  if (error instanceof StreamingCommunityError) {
    return error.code
  }

  if (error instanceof VixcloudError) {
    switch (error.code) {
      case "INVALID_EMBED_URL":
        return "VIDEO_SOURCE_INVALID"
      case "ACCESS_BLOCKED":
        return "VIDEO_ACCESS_BLOCKED"
      case "PLAYLIST_NOT_FOUND":
        return "VIDEO_STREAM_NOT_FOUND"
      case "PLAYLIST_TOKEN_NOT_FOUND":
        return "VIDEO_AUTHORIZATION_FAILED"
      case "FETCH_FAILED": {
        if (error.cause instanceof HTMLFetchError) {
          const cause = error.cause
          if (cause.kind === "timeout") {
            return "VIDEO_HOST_TIMEOUT"
          }
          if (cause.kind === "network") {
            return "VIDEO_HOST_UNREACHABLE"
          }
          if (cause.isBotProtection || cause.status === 403) {
            return "VIDEO_ACCESS_BLOCKED"
          }
          if (cause.status === 429) {
            return "RATE_LIMITED"
          }
          if (cause.status === 404 || cause.status === 410) {
            return "VIDEO_REMOVED"
          }
        }
        return "VIDEO_HOST_UNAVAILABLE"
      }
    }
  }

  if (error instanceof HTMLFetchError) {
    if (error.kind === "timeout") {
      return "SITE_TIMEOUT"
    }
    if (error.kind === "network") {
      return "SITE_UNREACHABLE"
    }
    if (error.isBotProtection || error.status === 403) {
      return "SITE_ACCESS_BLOCKED"
    }
    if (error.status === 429) {
      return "RATE_LIMITED"
    }
    if (error.status === 404 || error.status === 410) {
      return "CONTENT_NOT_FOUND"
    }
    return "SITE_UNAVAILABLE"
  }

  return "UNKNOWN"
}

type LocalizedText = Record<ErrorLanguage, string>

const MESSAGES: Record<
  Exclude<
    StreamingCommunityErrorCode,
    "CONTENT_NOT_FOUND" | "SITE_DATA_UNEXPECTED" | "UNKNOWN"
  >,
  LocalizedText
> = {
  ADDRESS_SOURCE_UNREACHABLE: {
    it: "Impossibile trovare l'indirizzo di StreamingCommunity. Controlla la connessione.",
    en: "Could not retrieve StreamingCommunity's address. Check your connection.",
  },
  ADDRESS_SOURCE_UNAVAILABLE: {
    it: "Servizio per l'indirizzo di StreamingCommunity non disponibile. Riprova tra poco.",
    en: "StreamingCommunity address service unavailable. Try again shortly.",
  },
  ADDRESS_NOT_FOUND: {
    it: "Indirizzo di StreamingCommunity non trovato. Potrebbe servire un aggiornamento.",
    en: "StreamingCommunity address not found. An update may be needed.",
  },
  SITE_UNREACHABLE: {
    it: "StreamingCommunity non raggiungibile. Controlla connessione o rete.",
    en: "StreamingCommunity unreachable. Check your connection or network.",
  },
  SITE_TIMEOUT: {
    it: "StreamingCommunity non risponde in tempo. Riprova tra poco.",
    en: "StreamingCommunity took too long to respond. Try again shortly.",
  },
  SITE_ISP_BLOCKED: {
    it: "StreamingCommunity sembra bloccato dalla tua rete. Prova a cambiarla.",
    en: "StreamingCommunity appears blocked by your network. Try switching networks.",
  },
  SITE_ACCESS_BLOCKED: {
    it: "Richiesta bloccata da StreamingCommunity per controlli di sicurezza. Riprova tra poco.",
    en: "Request blocked by StreamingCommunity security checks. Try again shortly.",
  },
  RATE_LIMITED: {
    it: "Troppe richieste in poco tempo. Attendi e riprova.",
    en: "Too many requests. Wait a moment and try again.",
  },
  SITE_MAINTENANCE: {
    it: "StreamingCommunity è in manutenzione. Riprova più tardi.",
    en: "StreamingCommunity is under maintenance. Try again later.",
  },
  SITE_UNAVAILABLE: {
    it: "StreamingCommunity non è disponibile al momento. Riprova più tardi.",
    en: "StreamingCommunity is currently unavailable. Try again later.",
  },
  INVALID_MEDIA_ID: {
    it: "Contenuto non valido per la riproduzione. Riaprilo dal catalogo.",
    en: "Invalid item for playback. Reopen it from the catalog.",
  },
  VIDEO_SOURCE_MISSING: {
    it: "Nessun video disponibile per questo contenuto su StreamingCommunity.",
    en: "No video available for this title on StreamingCommunity.",
  },
  VIDEO_SOURCE_INVALID: {
    it: "Collegamento al video non valido. Riprova più tardi.",
    en: "Invalid video link. Try again later.",
  },
  VIDEO_HOST_UNREACHABLE: {
    it: "Servizio video non raggiungibile. Controlla connessione o rete.",
    en: "Video service unreachable. Check your connection or network.",
  },
  VIDEO_HOST_TIMEOUT: {
    it: "Il servizio video non risponde in tempo. Riprova tra poco.",
    en: "Video service took too long to respond. Try again shortly.",
  },
  VIDEO_ACCESS_BLOCKED: {
    it: "Accesso bloccato dal servizio video. Riprova tra qualche minuto.",
    en: "Access blocked by the video service. Try again in a few minutes.",
  },
  VIDEO_HOST_UNAVAILABLE: {
    it: "Servizio video non disponibile al momento. Riprova più tardi.",
    en: "Video service currently unavailable. Try again later.",
  },
  VIDEO_REMOVED: {
    it: "Video non più disponibile sul servizio di riproduzione.",
    en: "Video no longer available on the playback service.",
  },
  VIDEO_STREAM_NOT_FOUND: {
    it: "Nessun video riproducibile trovato. Riprova o aggiorna l'estensione.",
    en: "No playable video found. Try again or update the extension.",
  },
  VIDEO_AUTHORIZATION_FAILED: {
    it: "Riproduzione non autorizzata dal servizio video. Riprova tra poco.",
    en: "Playback not authorized by the video service. Try again shortly.",
  },
}

const CONTEXTUAL_MESSAGES: Record<
  "CONTENT_NOT_FOUND" | "SITE_DATA_UNEXPECTED" | "UNKNOWN",
  Record<StreamingCommunityOperation, LocalizedText>
> = {
  CONTENT_NOT_FOUND: {
    search: {
      it: "Nessun risultato trovato su StreamingCommunity.",
      en: "No results found on StreamingCommunity.",
    },
    show: {
      it: "Contenuto non più disponibile su StreamingCommunity.",
      en: "Title no longer available on StreamingCommunity.",
    },
    episodes: {
      it: "Episodi non disponibili per questa stagione.",
      en: "Episodes unavailable for this season.",
    },
    video: {
      it: "Pagina video non trovata su StreamingCommunity.",
      en: "Video page not found on StreamingCommunity.",
    },
  },
  SITE_DATA_UNEXPECTED: {
    search: {
      it: "Risultati di ricerca non leggibili. Potrebbe servire un aggiornamento.",
      en: "Could not read search results. An update may be needed.",
    },
    show: {
      it: "Dettagli del contenuto non leggibili. Potrebbe servire un aggiornamento.",
      en: "Could not read title details. An update may be needed.",
    },
    episodes: {
      it: "Elenco episodi non leggibile. Potrebbe servire un aggiornamento.",
      en: "Could not read episode list. An update may be needed.",
    },
    video: {
      it: "Dati video non leggibili. Potrebbe servire un aggiornamento.",
      en: "Could not read video details. An update may be needed.",
    },
  },
  UNKNOWN: {
    search: {
      it: "Errore imprevisto durante la ricerca. Riprova tra poco.",
      en: "Unexpected error while searching. Try again shortly.",
    },
    show: {
      it: "Errore imprevisto nel caricamento del contenuto. Riprova tra poco.",
      en: "Unexpected error loading title details. Try again shortly.",
    },
    episodes: {
      it: "Errore imprevisto nel caricamento degli episodi. Riprova tra poco.",
      en: "Unexpected error loading episodes. Try again shortly.",
    },
    video: {
      it: "Errore imprevisto nella preparazione del video. Riprova tra poco.",
      en: "Unexpected error preparing the video. Try again shortly.",
    },
  },
}

export function getUserFacingErrorMessage(
  code: StreamingCommunityErrorCode,
  operation: StreamingCommunityOperation,
  language: ErrorLanguage = resolveErrorLanguage(),
): string {
  if (
    code === "CONTENT_NOT_FOUND" ||
    code === "SITE_DATA_UNEXPECTED" ||
    code === "UNKNOWN"
  ) {
    return CONTEXTUAL_MESSAGES[code][operation][language]
  }
  return MESSAGES[code][language]
}

export function toUserFacingError(
  error: unknown,
  operation: StreamingCommunityOperation,
  language?: ErrorLanguage,
): Error {
  const code = classifyError(error)
  return new Error(getUserFacingErrorMessage(code, operation, language))
}

function getErrorCause(error: unknown): unknown {
  if (error && typeof error === "object" && "cause" in error) {
    return (error as { cause?: unknown }).cause
  }
  return undefined
}

function formatErrorDetail(error: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  let depth = 0

  while (current !== undefined && depth < 3 && !seen.has(current)) {
    seen.add(current)
    if (current instanceof Error) {
      parts.push(
        current.message ? `${current.name}: ${current.message}` : current.name,
      )
    } else {
      parts.push(String(current))
    }
    current = getErrorCause(current)
    depth++
  }

  return parts.join(" | cause: ")
}

export async function withUserFacingError<T>(
  operation: StreamingCommunityOperation,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    const code = classifyError(error)
    if (typeof console !== "undefined" && typeof console.error === "function") {
      console.error(
        `[StreamingCommunity][${operation}][${code}] ${formatErrorDetail(error)}`,
      )
    }
    throw new Error(getUserFacingErrorMessage(code, operation))
  }
}
