import { test, expect } from "./fixtures";

// Smoke checks and rollback verification read which commit a deploy serves.

test("/api/version returns the build's commit, uncached", async ({ request }) => {
  const response = await request.get("/api/version");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/json");
  // Local and test builds have no Netlify COMMIT_REF, so they report "local".
  expect(await response.json()).toEqual({ commit: "local" });
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["netlify-cdn-cache-control"]).toContain("no-store");
});
