import { afterEach, describe, expect, it } from "bun:test"
import { HTMLFetchError } from "@hachi/html-scraper"
import {
  fetchVixcloudPlaylist,
  fetchVixcloudPlaylists,
  VixcloudError,
} from "./index"

const originalFetch = globalThis.fetch

function stubFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
) {
  globalThis.fetch = impl as unknown as typeof fetch
}

function htmlResponse(body: string, status = 200, statusText = "OK"): Response {
  return new Response(body, {
    status,
    statusText,
    headers: { "Content-Type": "text/html" },
  })
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("fetchVixcloudPlaylists", () => {
  it("throws INVALID_EMBED_URL when embed id is missing", async () => {
    let caught: unknown
    try {
      await fetchVixcloudPlaylists(new URL("https://vixcloud.co/video/123"))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(VixcloudError)
    const err = caught as VixcloudError
    expect(err.code).toBe("INVALID_EMBED_URL")
    expect(err.message).toBe("Missing ID from vixcloud url")
  })

  it("wraps fetch failures in FETCH_FAILED with HTMLFetchError cause", async () => {
    stubFetch(async () => htmlResponse("Not Found", 404, "Not Found"))

    let caught: unknown
    try {
      await fetchVixcloudPlaylists(new URL("https://vixcloud.co/embed/12345"))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(VixcloudError)
    const err = caught as VixcloudError
    expect(err.code).toBe("FETCH_FAILED")
    expect(err.cause).toBeInstanceOf(HTMLFetchError)
    expect((err.cause as HTMLFetchError).status).toBe(404)
  })

  it("throws ACCESS_BLOCKED on HTTP 200 Cloudflare challenge", async () => {
    stubFetch(async () =>
      htmlResponse("<html><head><title>Just a moment...</title></head></html>")
    )

    let caught: unknown
    try {
      await fetchVixcloudPlaylists(new URL("https://vixcloud.co/embed/12345"))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(VixcloudError)
    expect((caught as VixcloudError).code).toBe("ACCESS_BLOCKED")
  })

  it("throws PLAYLIST_NOT_FOUND when masterPlaylist params are absent", async () => {
    stubFetch(async () => htmlResponse("<html><body>No player</body></html>"))

    let caught: unknown
    try {
      await fetchVixcloudPlaylists(new URL("https://vixcloud.co/embed/12345"))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(VixcloudError)
    const err = caught as VixcloudError
    expect(err.code).toBe("PLAYLIST_NOT_FOUND")
    expect(err.message).toBe("Playlist not found")
  })

  it("throws PLAYLIST_TOKEN_NOT_FOUND when token param is missing", async () => {
    stubFetch(async () =>
      htmlResponse(`
        <html><script>
          window.masterPlaylist = {
            params: { expires: '9999999999' },
            url: 'https://vixcloud.co/playlist/12345'
          }
        </script></html>
      `)
    )

    let caught: unknown
    try {
      await fetchVixcloudPlaylists(new URL("https://vixcloud.co/embed/12345"))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(VixcloudError)
    const err = caught as VixcloudError
    expect(err.code).toBe("PLAYLIST_TOKEN_NOT_FOUND")
    expect(err.message).toBe("Playlist token not found")
  })

  it("extracts playlist URLs from valid embed HTML", async () => {
    stubFetch(async () =>
      htmlResponse(`
        <html><script>
          window.masterPlaylist = {
            params: { token: 'abc123', expires: '9999999999' },
            url: 'https://vixcloud.co/playlist/12345'
          }
          window.canPlayFHD = true
        </script></html>
      `)
    )

    const playlist = await fetchVixcloudPlaylist(
      new URL("https://vixcloud.co/embed/12345?b=1&lang=it")
    )
    expect(playlist.toString()).toBe(
      "https://vixcloud.co/playlist/12345?token=abc123&expires=9999999999&b=1&h=1&lang=it"
    )
  })
})
