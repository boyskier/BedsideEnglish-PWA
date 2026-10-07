// Port of utils/YoutubeImporter.kt — the pure video-id parser, plus the transcript fetch as an
// injectable seam. Android scrapes the watch page and timedtext XML directly; a browser cannot
// (CORS), so PRACTICE.md §8 routes the fetch through the provider gateway. Until a gateway is
// installed the default fetcher fails, and the Lounge shows the same "Could not fetch transcript:"
// copy Android shows for any fetch failure — never a fabricated transcript.

const ID_PATTERNS: readonly RegExp[] = [
  /(?:v=)([A-Za-z0-9_-]{11})/,
  /youtu\.be\/([A-Za-z0-9_-]{11})/,
  /shorts\/([A-Za-z0-9_-]{11})/,
  /embed\/([A-Za-z0-9_-]{11})/,
  /live\/([A-Za-z0-9_-]{11})/,
]
const RAW_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/

/** java.net.URLDecoder.decode(s, "UTF-8"): `+` is a space, `%XX` bytes; malformed input throws. */
function urlDecode(s: string): string {
  return decodeURIComponent(s.replace(/\+/g, ' '))
}

/** YoutubeImporter.kt:27 */
export function extractVideoId(url: string | null | undefined): string | null {
  if (url == null || url.trim().length === 0) return null
  let trimmed = url.trim()
  if (trimmed.length === 0) return null
  try {
    trimmed = urlDecode(trimmed)
  } catch {
    // keep trimmed
  }
  for (const pattern of ID_PATTERNS) {
    const m = pattern.exec(trimmed)
    if (m) return m[1]
  }
  if (RAW_ID_PATTERN.test(trimmed)) return trimmed
  return null
}

/** `YoutubeImporter.fetchTranscript(videoId, langMode)` — the gateway seam. */
export type TranscriptFetcher = (videoId: string, langMode: string) => Promise<string>

/** Default: no gateway is configured in this build, so the fetch fails with a plain reason. */
export const gatewayUnavailableTranscriptFetcher: TranscriptFetcher = async () => {
  throw new Error('The transcript service is not available in this build.')
}

export const YoutubeImporter = {
  extractVideoId,
  /** Replaced by the gateway port when one is installed. */
  fetchTranscript: gatewayUnavailableTranscriptFetcher as TranscriptFetcher,
}
