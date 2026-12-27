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

  it("handles minimal JSC URL/URLSearchParams shims without set/delete and undefined get()", async () => {
    const NativeURL = globalThis.URL
    class MinimalURLSearchParams {
      private entries: Array<[string, string]> = []
      private getQuery: () => string
      private onChange: (query: string) => void

      constructor(
        initial: string,
        getQuery: () => string,
        onChange: (query: string) => void
      ) {
        this.getQuery = getQuery
        this.onChange = onChange
        const cleaned = initial.startsWith("?") ? initial.slice(1) : initial
        if (cleaned) {
          for (const pair of cleaned.split("&")) {
            if (!pair) continue
            const eq = pair.indexOf("=")
            const k = eq === -1 ? pair : pair.slice(0, eq)
            const v = eq === -1 ? "" : pair.slice(eq + 1)
            this.entries.push([
              decodeURIComponent(k.replace(/\+/g, " ")),
              decodeURIComponent(v.replace(/\+/g, " ")),
            ])
          }
        }
      }

      get(key: string): string | undefined {
        const match = this.entries.find(([k]) => k === key)
        return match ? match[1] : undefined
      }

      has(key: string): boolean {
        return this.entries.some(([k]) => k === key)
      }

      append(key: string, value: string): void {
        this.entries.push([key, value])
        const nextQuery = this.entries
          .map(
            ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`
          )
          .join("&")
        this.onChange(nextQuery)
      }
    }

    class MinimalURL {
      private inner: InstanceType<typeof NativeURL>
      searchParams: MinimalURLSearchParams

      constructor(input: string, base?: string | MinimalURL) {
        this.inner =
          base !== undefined
            ? new NativeURL(input, base.toString())
            : new NativeURL(input)
        this.searchParams = new MinimalURLSearchParams(
          this.inner.search,
          () => this.inner.search,
          (q) => {
            this.inner.search = q
          }
        )
      }

      get origin(): string {
        return this.inner.origin
      }
      get protocol(): string {
        return this.inner.protocol
      }
      get host(): string {
        return this.inner.host
      }
      get pathname(): string {
        return this.inner.pathname
      }
      get search(): string {
        return this.inner.search
      }
      toString(): string {
        return this.inner.toString()
      }
    }

    globalThis.URL = MinimalURL as unknown as typeof URL
    try {
      stubFetch(async () =>
        htmlResponse(`
          <html><script>
            window.streams = [
              {"name":"Server1","active":false,"url":"https:\\/\\/vixcloud.cc\\/playlist\\/804229?cf=1&token=old"},
              {"name":"Server2","active":true,"url":"https:\\/\\/vixcloud.cc\\/playlist\\/804229?cf=0"}
            ];
            window.masterPlaylist = {
              params: {
                'token': 'fresh-token',
                'expires': '1803526226',
                'asn': ''
              },
              url: 'https://vixcloud.cc/playlist/804229'
            };
            window.canPlayFHD = false
          </script></html>
        `)
      )

      const source = new MinimalURL(
        "https://vixcloud.cc/embed/804229?token=embed-tok&lang=it&scz=1"
      ) as unknown as URL
      const playlists = await fetchVixcloudPlaylists(source)

      expect(playlists.map((u) => u.toString())).toEqual([
        "https://vixcloud.cc/playlist/804229?cf=0&token=fresh-token&expires=1803526226&scz=1&lang=it",
        "https://vixcloud.cc/playlist/804229?cf=1&token=fresh-token&expires=1803526226&scz=1&lang=it",
      ])
    } finally {
      globalThis.URL = NativeURL
    }
  })

  it("handles canPlayFHD variants and orders active streams first", async () => {
    stubFetch(async () =>
      htmlResponse(`
        <html><script>
          window.streams = [
            {"name":"Backup","active":false,"url":"https:\\/\\/vixcloud.cc\\/playlist\\/42?cf=1"},
            {"name":"Main","active":true,"url":"https:\\/\\/vixcloud.cc\\/playlist\\/42?cf=0"}
          ];
          window.masterPlaylist = {
            params: { token: 'tok', expires: '9999999999' },
            url: 'https://vixcloud.cc/playlist/42'
          };
          window.canPlayFHD = false
        </script></html>
      `)
    )

    const disabledCases = [
      "https://vixcloud.cc/embed/42",
      "https://vixcloud.cc/embed/42?canPlayFHD=0",
      "https://vixcloud.cc/embed/42?canPlayFHD=false",
      "https://vixcloud.cc/embed/42?canPlayFHD=FALSE",
    ]
    for (const url of disabledCases) {
      const playlists = await fetchVixcloudPlaylists(new URL(url))
      expect(playlists[0].toString()).toBe(
        "https://vixcloud.cc/playlist/42?cf=0&token=tok&expires=9999999999"
      )
      expect(playlists[1].toString()).toBe(
        "https://vixcloud.cc/playlist/42?cf=1&token=tok&expires=9999999999"
      )
    }

    const enabledCases = [
      "https://vixcloud.cc/embed/42?canPlayFHD=1",
      "https://vixcloud.cc/embed/42?canPlayFHD=",
    ]
    for (const url of enabledCases) {
      const playlists = await fetchVixcloudPlaylists(new URL(url))
      expect(playlists[0].toString()).toBe(
        "https://vixcloud.cc/playlist/42?cf=0&token=tok&expires=9999999999&h=1"
      )
    }
  })
})
