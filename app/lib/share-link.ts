import { decodeUrl } from "./encoding";
import { parseUrl } from "./url-parser";
import { UrlBreakdown, UrlSegment } from "./types";

/** The Share link formats that can be decoded. */
export type ShareLinkFormat = "v2" | "legacy";

export interface DecodedShareLink extends UrlBreakdown {
  format: ShareLinkFormat;
}

/**
 * Decode the `[data]` route segment of a Share link into its raw payload:
 * the v2 JSON or the legacy plain URL. Returns null when it isn't valid base64.
 * (Links with a malformed percent-escape never get here: the CDN rejects them
 * with a 400, and Next does too.)
 */
function decodeShareLinkPayload(data: string): string | null {
  return decodeUrl(decodeURIComponent(data));
}

/**
 * Decode a Share link in any format into its URL and segments.
 * v2 links carry their own segments (with descriptions); legacy links carry
 * only the URL, so its segments are parsed fresh. Returns null when the data
 * can't be decoded.
 */
export function decodeShareLink(data: string): DecodedShareLink | null {
  const payload = decodeShareLinkPayload(data);
  if (!payload) return null;

  // Legacy links carry a plain URL, which never starts with "{". A payload that
  // does is v2 JSON, and if it doesn't parse (a link cut short when copied),
  // the link is malformed rather than a URL.
  if (!payload.startsWith("{")) {
    return { format: "legacy", originalUrl: payload, segments: parseUrl(payload) };
  }
  try {
    const parsed = JSON.parse(payload);
    if (parsed.v === 2 && parsed.url && Array.isArray(parsed.segments)) {
      return {
        format: "v2",
        originalUrl: parsed.url as string,
        segments: parsed.segments as UrlSegment[],
      };
    }
  } catch {
    // truncated or corrupted JSON
  }
  return null;
}
