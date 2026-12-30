import { afterEach, describe, expect, it } from "bun:test"
import { HTMLFetchError } from "@hachi/html-scraper"
import { VixcloudError } from "@hachi/vixcloud-scraper"
import {
  AnimeUnityError,
  type AnimeUnityErrorCode,
  type AnimeUnityOperation,
  classifyError,
  getUserFacingErrorMessage,
  resolveErrorLanguage,
  withUserFacingError,
} from "./errors"

const originalTeevi = (globalThis as { Teevi?: typeof globalThis.Teevi }).Teevi

function setRuntimeLanguage(language?: string) {
  ;(globalThis as { Teevi?: Partial<typeof globalThis.Teevi> }).Teevi =
    language === undefined ? {} : { language }
}

afterEach(() => {
  if (originalTeevi === undefined) {
    delete (globalThis as { Teevi?: typeof globalThis.Teevi }).Teevi
  } else {
    globalThis.Teevi = originalTeevi
  }
})

describe("resolveErrorLanguage", () => {
  it("resolves Italian for missing, empty, or it-* tags and English otherwise", () => {
    setRuntimeLanguage(undefined)
    expect(resolveErrorLanguage()).toBe("it")
    expect(resolveErrorLanguage("")).toBe("it")
    expect(resolveErrorLanguage("it-IT")).toBe("it")
    expect(resolveErrorLanguage("en-US")).toBe("en")

    setRuntimeLanguage("en_GB")
    expect(resolveErrorLanguage()).toBe("en")
  })
})

describe("getUserFacingErrorMessage", () => {
  it("returns localized AnimeUnity messages for every code and operation", () => {
    const codes: AnimeUnityErrorCode[] = [
      "SITE_UNREACHABLE",
      "SITE_TIMEOUT",
      "SITE_ISP_BLOCKED",
      "SITE_ACCESS_BLOCKED",
      "RATE_LIMITED",
      "SITE_MAINTENANCE",
      "SITE_UNAVAILABLE",
      "CONTENT_NOT_FOUND",
      "SITE_DATA_UNEXPECTED",
      "INVALID_MEDIA_ID",
      "VIDEO_SOURCE_MISSING",
      "VIDEO_SOURCE_INVALID",
      "VIDEO_HOST_UNREACHABLE",
      "VIDEO_HOST_TIMEOUT",
      "VIDEO_ACCESS_BLOCKED",
      "VIDEO_HOST_UNAVAILABLE",
      "VIDEO_REMOVED",
      "VIDEO_STREAM_NOT_FOUND",
      "VIDEO_AUTHORIZATION_FAILED",
      "UNKNOWN",
    ]
    const operations: AnimeUnityOperation[] = [
      "search",
      "show",
      "episodes",
      "video",
    ]

    for (const code of codes) {
      for (const operation of operations) {
        for (const lang of ["it", "en"] as const) {
          const msg = getUserFacingErrorMessage(code, operation, lang)
          expect(msg.length).toBeGreaterThan(10)
          expect(msg.toLowerCase()).not.toContain("streamingcommunity")
        }
      }
    }
  })
})

describe("classifyError & withUserFacingError", () => {
  it("classifies HTMLFetchError, VixcloudError, and AnimeUnityError accurately", () => {
    expect(
      classifyError(
        new HTMLFetchError("timeout", { kind: "timeout", url: "https://a" }),
      ),
    ).toBe("SITE_TIMEOUT")
    expect(
      classifyError(
        new HTMLFetchError("blocked", {
          kind: "http",
          url: "https://a",
          status: 403,
          isBotProtection: true,
        }),
      ),
    ).toBe("SITE_ACCESS_BLOCKED")
    expect(
      classifyError(
        new HTMLFetchError("429", { kind: "http", url: "https://a", status: 429 }),
      ),
    ).toBe("RATE_LIMITED")
    expect(
      classifyError(
        new HTMLFetchError("404", { kind: "http", url: "https://a", status: 404 }),
      ),
    ).toBe("CONTENT_NOT_FOUND")

    expect(
      classifyError(new VixcloudError("INVALID_EMBED_URL", "bad url")),
    ).toBe("VIDEO_SOURCE_INVALID")
    expect(
      classifyError(new VixcloudError("ACCESS_BLOCKED", "blocked")),
    ).toBe("VIDEO_ACCESS_BLOCKED")
    expect(
      classifyError(new VixcloudError("PLAYLIST_NOT_FOUND", "missing")),
    ).toBe("VIDEO_STREAM_NOT_FOUND")
    expect(
      classifyError(new VixcloudError("PLAYLIST_TOKEN_NOT_FOUND", "no token")),
    ).toBe("VIDEO_AUTHORIZATION_FAILED")
    expect(
      classifyError(
        new VixcloudError(
          "FETCH_FAILED",
          "timeout",
          new HTMLFetchError("timeout", { kind: "timeout", url: "https://v" }),
        ),
      ),
    ).toBe("VIDEO_HOST_TIMEOUT")
    expect(
      classifyError(
        new VixcloudError(
          "FETCH_FAILED",
          "404",
          new HTMLFetchError("404", {
            kind: "http",
            url: "https://v",
            status: 404,
          }),
        ),
      ),
    ).toBe("VIDEO_REMOVED")

    expect(
      classifyError(new AnimeUnityError("INVALID_MEDIA_ID", "bad id")),
    ).toBe("INVALID_MEDIA_ID")
  })

  it("wraps thrown errors into localized user-facing Error messages", async () => {
    setRuntimeLanguage("it")
    await expect(
      withUserFacingError("search", async () => {
        throw new AnimeUnityError("SITE_ACCESS_BLOCKED", "cf")
      }),
    ).rejects.toThrow("AnimeUnity")

    setRuntimeLanguage("en")
    await expect(
      withUserFacingError("video", async () => {
        throw new VixcloudError("PLAYLIST_NOT_FOUND", "none")
      }),
    ).rejects.toThrow("No playable video found")
  })
})
