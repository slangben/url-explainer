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
 * Throws URIError on a malformed percent-escape (existing behaviour, which
 * renders a 500; the "malformed Share link" Required flow replaces it).
 */
export function decodeShareLinkPayload(data: string): string | null {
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
    // not JSON: fall through to the legacy format
  }

  return { format: "legacy", originalUrl: payload, segments: parseUrl(payload) };
}
