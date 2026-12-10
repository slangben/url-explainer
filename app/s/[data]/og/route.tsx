import { ImageResponse } from "next/og";
import { decodeShareLink } from "@/app/lib/share-link";
import { getSegmentColorHex, sortSegments } from "@/app/lib/segment-colors";
import { colorizeUrl } from "@/app/lib/colorize-url";
import { UrlBreakdown, UrlSegment } from "@/app/lib/types";
import { splitParam } from "@/app/lib/url-parser";
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { ogImagePath } from "@/app/lib/analytics";
import { countHit } from "@/app/lib/server-hits";

export const runtime = "edge";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ data: string }> }
) {
  const { data } = await params;
  // Any Share link format: v2 carries its URL and annotated segments.
  const breakdown = decodeShareLink(data);
  // Counted on the server once the image has been sent, so no CDN may answer
  // in our place.
  after(() => countHit(ogImagePath(breakdown?.format ?? null)));
  return uncached(await image(breakdown));
}

async function image(breakdown: UrlBreakdown | null): Promise<Response> {
  if (!breakdown) return messageImage("Invalid URL breakdown");

  // Rendered up front, so a failure can still get an image.
  try {
    const image = breakdownImage(breakdown);
    return new Response(await image.arrayBuffer(), { status: image.status, headers: image.headers });
  } catch (error) {
    Sentry.captureException(error);
    return messageImage("URL Explainer");
  }
}

function uncached(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Netlify-CDN-Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

/** A plain card with one line of Latin text, which always renders. */
function messageImage(message: string) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#fafafa",
          fontSize: 32,
          color: "#71717a",
        }}
      >
        {message}
      </div>
    ),
    { width: 1200, height: 630 }
  );
}

// Satori can't render Arabic text: shaping it needs an OpenType feature (in
// the font next/og fetches) that satori throws on.
const ARABIC = /[\u{600}-\u{6FF}]+(?:\s+[\u{600}-\u{6FF}]+)*/gu;

/** Text for the image: without what satori can't render, and cut to `max` characters. */
function excerpt(text: string, max: number): string {
  const drawable = text.replace(ARABIC, "…");
  return drawable.length > max ? drawable.slice(0, max) + "…" : drawable;
}

function breakdownImage(breakdown: UrlBreakdown) {
  const allVisible = sortSegments(breakdown.segments).filter(
    (s) => s.type !== "protocol" && s.type !== "host"
  );
  const visible = allVisible.slice(0, 6);
  const hasMore = allVisible.length > visible.length;

  // Dynamic height calculation
  const URL_CHARS_PER_LINE = 75; // ~1080px / (24px * 0.6 monospace ratio)
  const urlLines = Math.max(1, Math.ceil(breakdown.originalUrl.length / URL_CHARS_PER_LINE));
  const segCount = visible.length;
  const height = Math.max(
    300,
    60 + // top padding
    30 + // "URL Explainer" label (18px) + 12px margin
    urlLines * 34 + // URL display
    32 + // section margin
    segCount * 52 + Math.max(0, segCount - 1) * 12 + // cards + gaps
    (hasMore ? 30 : 0) + // "more segments" footer
    60 // bottom padding
  );

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "#fafafa",
          padding: "60px",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", marginBottom: "32px" }}>
          <div style={{ fontSize: 18, fontWeight: 600, color: "#18181b", marginBottom: "12px" }}>
            URL Explainer
          </div>
          <div
            style={{
              fontSize: 24,
              fontFamily: "monospace",
              maxWidth: "1080px",
              display: "flex",
              flexWrap: "wrap",
              gap: "2px",
            }}
          >
            {colorizeUrl(breakdown.originalUrl, breakdown.segments).map((piece, i) => {
              const text = excerpt(piece.text, 30);
              if (!piece.segment) {
                return (
                  <span key={i} style={{ color: "#a1a1aa" }}>{text}</span>
                );
              }
              const colors = getSegmentColorHex(piece.segment, breakdown.segments);
              return (
                <span
                  key={i}
                  style={{
                    backgroundColor: colors.bg,
                    color: colors.text,
                    borderRadius: "4px",
                    padding: "1px 4px",
                  }}
                >
                  {text}
                </span>
              );
            })}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "12px", flex: 1 }}>
          {visible.map((seg: UrlSegment, i: number) => {
            const colors = getSegmentColorHex(seg, breakdown.segments);
            const isParam = seg.type === "search-param";
            const [paramKey, paramVal] = splitParam(seg.value);

            return (
              <div
                key={i}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "16px",
                  backgroundColor: colors.bg,
                  border: `2px solid ${colors.border}`,
                  borderRadius: "12px",
                  padding: "14px 20px",
                }}
              >
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 700,
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    color: colors.text,
                    opacity: 0.7,
                    minWidth: "80px",
                  }}
                >
                  {isParam ? "Param" : seg.label}
                </div>
                {isParam ? (
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontFamily: "monospace", fontSize: 16, color: colors.text, fontWeight: 600 }}>
                    <span>{excerpt(paramKey, 20)}</span>
                    <span style={{ opacity: 0.5 }}>=</span>
                    <span>{excerpt(paramVal, 30)}</span>
                  </div>
                ) : (
                  <div style={{ fontSize: 16, fontFamily: "monospace", color: colors.text, fontWeight: 600 }}>
                    {excerpt(seg.value, 40)}
                  </div>
                )}
                {seg.description && (
                  <div style={{ fontSize: 14, color: colors.text, opacity: 0.6, marginLeft: "auto" }}>
                    {excerpt(seg.description, 50)}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {hasMore && (
          <div style={{ fontSize: 14, color: "#a1a1aa", marginTop: "8px" }}>
            {/* One text node: satori rejects a div with several children unless it's display: flex. */}
            {`+${allVisible.length - visible.length} more segments`}
          </div>
        )}
      </div>
    ),
    { width: 1200, height }
  );
}
