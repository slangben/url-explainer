/**
 * One local HTTP server standing in for every service the machinery talks to.
 * Each service lives under its own path prefix, and `env` holds the base
 * addresses and credentials that point the machinery's service clients at it,
 * whether they run in this process or in a child process.
 *
 * Routes are registered per test with `respond`. A request with no route gets
 * a 404, and every request is recorded, so tests can assert what was sent.
 */
import { createServer, type IncomingMessage } from "node:http";
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The services, plus the site itself and one deploy's permalink (a stand-in for `deploy_ssl_url`). */
export type Service = "netlify" | "sentry" | "goatcounter" | "search-console" | "google-token" | "github" | "pagespeed" | "site" | "permalink";
const SERVICES: Service[] = ["netlify", "sentry", "goatcounter", "search-console", "google-token", "github", "pagespeed", "site", "permalink"];

export interface RecordedRequest {
  service: Service;
  method: string;
  /** The path below the service's prefix, without the query. */
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage["headers"];
  /** Parsed as JSON when it is JSON, otherwise the raw text ("" when empty). */
  body: unknown;
}

export interface FakeResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Close the connection without answering, as a dropped keep-alive socket does. */
  drop?: boolean;
}

export type Responder = FakeResponse | ((request: RecordedRequest) => FakeResponse);

/** The access token the fake Google token endpoint hands out. */
export const FAKE_GOOGLE_ACCESS_TOKEN = "fake-google-access-token";

export interface FakeServices {
  url: string;
  /** Base addresses and credentials for every service client. */
  env: Record<string, string>;
  respond(service: Service, method: string, path: string, responder: Responder): void;
  requests(service?: Service): RecordedRequest[];
  /** Forget routes and recorded requests. */
  reset(): void;
  close(): Promise<void>;
}

export async function startFakeServices(): Promise<FakeServices> {
  const routes = new Map<string, Responder>();
  let recorded: RecordedRequest[] = [];

  // A service account key for the Search Console client, and the fake token
  // endpoint that only accepts assertions it signed.
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyFile = join(mkdtempSync(join(tmpdir(), "fake-services-")), "search-console-key.json");
  writeFileSync(
    keyFile,
    JSON.stringify({
      type: "service_account",
      client_email: "machinery@fake.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    }),
  );

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://fake");
    const [, prefix, ...rest] = url.pathname.split("/");
    const request: RecordedRequest = {
      service: prefix as Service,
      method: req.method ?? "GET",
      path: "/" + rest.join("/"),
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: parseBody(text, req.headers["content-type"]),
    };
    recorded.push(request);

    let response: FakeResponse;
    const responder = routes.get(routeKey(request.service, request.method, request.path));
    if (request.service === "google-token" && !responder) {
      response = googleToken(request, publicKey);
    } else if (responder) {
      response = typeof responder === "function" ? responder(request) : responder;
    } else {
      response = { status: 404, body: { error: `no fake route for ${request.method} /${prefix}${request.path}` } };
    }

    if (response.drop) {
      req.socket.destroy();
      return;
    }
    const body = response.body === undefined ? "" : typeof response.body === "string" ? response.body : JSON.stringify(response.body);
    res.writeHead(response.status ?? 200, {
      ...(typeof response.body === "string" ? { "content-type": "text/plain" } : { "content-type": "application/json" }),
      ...response.headers,
    });
    res.end(body);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the fake services server has no port");
  const url = `http://127.0.0.1:${address.port}`;

  return {
    url,
    env: {
      NETLIFY_API_URL: `${url}/netlify`,
      NETLIFY_AUTH_TOKEN: "fake-netlify-token",
      SENTRY_URL: `${url}/sentry`,
      SENTRY_AUTH_TOKEN: "fake-sentry-token",
      GOATCOUNTER_URL: `${url}/goatcounter`,
      GOATCOUNTER_API_KEY: "fake-goatcounter-key",
      SEARCH_CONSOLE_API_URL: `${url}/search-console`,
      GOOGLE_TOKEN_URL: `${url}/google-token`,
      SEARCH_CONSOLE_KEY_FILE: keyFile,
      GITHUB_API_URL: `${url}/github`,
      GH_TOKEN: "fake-github-token",
      PAGESPEED_API_URL: `${url}/pagespeed`,
    },
    respond(service, method, path, responder) {
      if (!SERVICES.includes(service)) throw new Error(`unknown fake service ${service}`);
      routes.set(routeKey(service, method, path), responder);
    },
    requests(service) {
      return service ? recorded.filter((r) => r.service === service) : [...recorded];
    },
    reset() {
      routes.clear();
      recorded = [];
    },
    close() {
      return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function routeKey(service: string, method: string, path: string) {
  return `${service} ${method.toUpperCase()} ${path}`;
}

function parseBody(text: string, contentType: string | undefined): unknown {
  if (contentType?.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (contentType?.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  return text;
}

/** Google's OAuth token endpoint for service accounts (the JWT bearer grant). */
function googleToken(request: RecordedRequest, publicKey: KeyObject): FakeResponse {
  const form = request.body as Record<string, string>;
  if (request.method !== "POST" || form.grant_type !== "urn:ietf:params:oauth:grant-type:jwt-bearer") {
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }
  const [header, claims, signature] = String(form.assertion).split(".");
  const valid = verify("sha256", Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature ?? "", "base64url"));
  if (!valid) return { status: 400, body: { error: "invalid_grant" } };
  return { body: { access_token: FAKE_GOOGLE_ACCESS_TOKEN, expires_in: 3599, token_type: "Bearer" } };
}
