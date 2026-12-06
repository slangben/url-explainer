// The commit this deploy was built from, for smoke checks and rollback
// verification. Netlify sets COMMIT_REF during the build; next.config inlines
// it, and builds without it (local, e2e) report "local".

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { commit: process.env.BUILD_COMMIT_REF },
    {
      headers: {
        "Cache-Control": "no-store",
        // Netlify's CDN reads its own header first; keep it from caching too.
        "Netlify-CDN-Cache-Control": "no-store",
      },
    },
  );
}
