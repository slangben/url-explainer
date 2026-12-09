import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAKE_GOOGLE_ACCESS_TOKEN, startFakeServices, type FakeServices, type Service } from "./fake-services.ts";
import { netlify } from "../services/netlify.ts";
import { sentry } from "../services/sentry.ts";
import { goatcounter } from "../services/goatcounter.ts";
import { searchConsole } from "../services/search-console.ts";
import { github } from "../services/github.ts";
import type { JsonApi } from "../services/http.ts";

let fake: FakeServices;
before(async () => (fake = await startFakeServices()));
after(() => fake.close());
beforeEach(() => fake.reset());

/**
 * Each client, the fake service it talks to, the API path prefix the real
 * service uses, and the Authorization header it must send.
 */
const clients: {
  name: string;
  service: Service;
  make: (env: NodeJS.ProcessEnv) => JsonApi;
  apiPrefix: string;
  authorization: string;
  productionBase: string;
}[] = [
  {
    name: "Netlify",
    service: "netlify",
    make: netlify,
    apiPrefix: "",
    authorization: "Bearer fake-netlify-token",
    productionBase: "https://api.netlify.com/api/v1",
  },
  {
    name: "Sentry",
    service: "sentry",
    make: sentry,
    apiPrefix: "/api/0",
    authorization: "Bearer fake-sentry-token",
    productionBase: "https://de.sentry.io/api/0",
  },
  {
    name: "GoatCounter",
    service: "goatcounter",
    make: goatcounter,
    apiPrefix: "/api/v0",
    authorization: "Bearer fake-goatcounter-key",
    productionBase: "https://slangben.goatcounter.com/api/v0",
  },
  {
    name: "Search Console",
    service: "search-console",
    make: searchConsole,
    apiPrefix: "/webmasters/v3",
    authorization: `Bearer ${FAKE_GOOGLE_ACCESS_TOKEN}`,
    productionBase: "https://searchconsole.googleapis.com/webmasters/v3",
  },
  {
    name: "GitHub",
    service: "github",
    make: github,
    apiPrefix: "",
    authorization: "Bearer fake-github-token",
    productionBase: "https://api.github.com",
  },
];

for (const client of clients) {
  describe(`the ${client.name} client`, () => {
    test("calls the base address from the environment, with its credentials", async () => {
      fake.respond(client.service, "GET", `${client.apiPrefix}/things`, { body: [{ id: 1 }] });

      const answer = await client.make(fake.env).get("/things", { page: "2" });

      assert.deepEqual(answer, [{ id: 1 }]);
      const [request] = fake.requests(client.service);
      assert.equal(request.path, `${client.apiPrefix}/things`);
      assert.deepEqual(request.query, { page: "2" });
      assert.equal(request.headers.authorization, client.authorization);
    });

    test("posts JSON", async () => {
      fake.respond(client.service, "POST", `${client.apiPrefix}/things`, { status: 201, body: { created: true } });

      const answer = await client.make(fake.env).post("/things", { name: "a" });

      assert.deepEqual(answer, { created: true });
      const [request] = fake.requests(client.service);
      assert.equal(request.headers["content-type"], "application/json");
      assert.deepEqual(request.body, { name: "a" });
    });

    test("fails with the service, request and status when the service answers an error", async () => {
      fake.respond(client.service, "GET", `${client.apiPrefix}/things`, { status: 500, body: { error: "boom" } });

      await assert.rejects(
        client.make(fake.env).get("/things"),
        new RegExp(`^Error: ${client.name}: GET /things answered 500: \\{"error":"boom"\\}`),
      );
    });

    test("answers null for an empty response", async () => {
      fake.respond(client.service, "POST", `${client.apiPrefix}/things`, { status: 204 });
      assert.equal(await client.make(fake.env).post("/things"), null);
    });

    test("defaults to the production address", () => {
      const env = Object.fromEntries(Object.entries(fake.env).filter(([key]) => !/_URL$/.test(key)));
      assert.equal(client.make(env).baseUrl, client.productionBase);
    });
  });
}

test("GoatCounter reads send a JSON content type, which its API requires even for GET", async () => {
  fake.respond("goatcounter", "GET", "/api/v0/stats/hits", { body: { hits: [] } });
  await goatcounter(fake.env).get("/stats/hits");
  assert.equal(fake.requests("goatcounter")[0].headers["content-type"], "application/json");
});

test("GitHub requests ask for its versioned JSON API", async () => {
  fake.respond("github", "GET", "/repos/o/r", { body: {} });
  await github(fake.env).get("/repos/o/r");
  const [request] = fake.requests("github");
  assert.equal(request.headers.accept, "application/vnd.github+json");
  assert.equal(request.headers["x-github-api-version"], "2022-11-28");
});

test("without GH_TOKEN the GitHub client uses the token `gh` is logged in with", async () => {
  const bin = mkdtempSync(join(tmpdir(), "stub-gh-"));
  writeFileSync(join(bin, "gh"), '#!/bin/sh\n[ "$*" = "auth token" ] && echo token-from-gh\n');
  chmodSync(join(bin, "gh"), 0o755);
  fake.respond("github", "GET", "/user", { body: {} });

  await github({ ...fake.env, GH_TOKEN: "", PATH: `${bin}:${process.env.PATH}` }).get("/user");

  assert.equal(fake.requests("github")[0].headers.authorization, "Bearer token-from-gh");
});

test("the Search Console client signs in as its service account once, then reuses the token", async () => {
  fake.respond("search-console", "GET", "/webmasters/v3/sites", { body: { siteEntry: [] } });

  const client = searchConsole(fake.env);
  await client.get("/sites");
  await client.get("/sites");

  const tokenRequests = fake.requests("google-token");
  assert.equal(tokenRequests.length, 1);
  const assertion = (tokenRequests[0].body as { assertion: string }).assertion;
  const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
  assert.equal(claims.iss, "machinery@fake.iam.gserviceaccount.com");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/webmasters.readonly");
  assert.equal(claims.aud, fake.env.GOOGLE_TOKEN_URL);
  assert.equal(claims.exp - claims.iat, 3600);
});

test("the Search Console client fails when its sign-in is refused", async () => {
  fake.respond("google-token", "POST", "/", { status: 400, body: { error: "invalid_grant" } });
  await assert.rejects(searchConsole(fake.env).get("/sites"), /^Error: Google sign-in: POST \/ answered 400/);
});

for (const [name, make, variable] of [
  ["Netlify", netlify, "NETLIFY_AUTH_TOKEN"],
  ["Sentry", sentry, "SENTRY_AUTH_TOKEN"],
  ["GoatCounter", goatcounter, "GOATCOUNTER_API_KEY"],
  ["Search Console", searchConsole, "SEARCH_CONSOLE_KEY_FILE"],
] as const) {
  test(`the ${name} client names its missing credential`, () => {
    const env = { ...fake.env, [variable]: "" };
    assert.throws(() => make(env), new RegExp(`${variable} is not set`));
  });
}
