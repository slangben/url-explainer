import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

// The coverage build (E2E_COVERAGE=1, made by the Gate runner) adds source maps
// so coverage maps back to app source. It goes to its own folder and is never
// deployed: Netlify builds without the flag.
const coverageBuild = process.env.E2E_COVERAGE === "1";

const nextConfig: NextConfig = {
  experimental: {
    // The stylesheet (~8 KB gzipped) goes into the HTML instead of a
    // render-blocking request (Lighthouse, SEO pass 2026-12-13: est. 140 ms).
    inlineCss: true,
    // Unminified: the minifier inlines and merges functions, which then map
    // back to no source function and count as never run.
    ...(coverageBuild && { serverSourceMaps: true, turbopackMinify: false }),
  },
  ...(coverageBuild && {
    distDir: ".next-coverage",
    productionBrowserSourceMaps: true,
    turbopack: { root: __dirname },
    // The typecheck Gate has already run.
    typescript: { ignoreBuildErrors: true },
  }),

  // The deployed commit, inlined at build time for /api/version.
  env: { BUILD_COMMIT_REF: process.env.COMMIT_REF || "local" },

  // ADR 0002: share pages and their preview images carry the shared URL, which
  // may contain private tokens, so search engines must never index them. The
  // header also covers crawlers that see the robots meta tag late (streamed).
  async headers() {
    return [
      {
        source: "/s/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default withSentryConfig(nextConfig, {
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "stefanl",

  project: "javascript-nextjs",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  tunnelRoute: "/monitoring",

  // The coverage build never uploads source maps (nor deletes them after).
  sourcemaps: { disable: coverageBuild },

  webpack: {
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  }
});
