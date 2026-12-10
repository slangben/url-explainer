import { test, expect } from "./fixtures";

test("the home page tells search engines the site's name", async ({ request }) => {
  const html = await (await request.get("/")).text();
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)];
  expect(blocks.map(([, json]) => JSON.parse(json))).toEqual([
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "URL Explainer",
      alternateName: "url-explainer.com",
      url: "https://url-explainer.com/",
    },
  ]);
});
