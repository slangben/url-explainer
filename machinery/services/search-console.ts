import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { jsonApi, required } from "./http.ts";

const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

/**
 * Google Search Console's API, read-only, as the service account whose key
 * file `SEARCH_CONSOLE_KEY_FILE` points at. Paths are below /webmasters/v3,
 * e.g. `/sites/{site}/searchAnalytics/query`, or below `root` (URL
 * Inspection lives below /v1). It signs in on first use and reuses the
 * access token until shortly before it expires.
 */
export function searchConsole(env: NodeJS.ProcessEnv = process.env, { root = "/webmasters/v3" }: { root?: string } = {}) {
  const key = JSON.parse(readFileSync(required(env, "SEARCH_CONSOLE_KEY_FILE"), "utf8")) as {
    client_email: string;
    private_key: string;
  };
  const tokenUrl = env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
  const url = (env.SEARCH_CONSOLE_API_URL || "https://searchconsole.googleapis.com").replace(/\/+$/, "");

  let token: { value: string; expiresAt: number } | undefined;
  async function accessToken() {
    if (!token || Date.now() > token.expiresAt) {
      const issuedAt = Math.floor(Date.now() / 1000);
      const assertion = signJwt(
        { iss: key.client_email, scope: SCOPE, aud: tokenUrl, iat: issuedAt, exp: issuedAt + 3600 },
        key.private_key,
      );
      const response = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`Google sign-in: POST / answered ${response.status}: ${text.slice(0, 500)}`);
      const { access_token, expires_in } = JSON.parse(text) as { access_token: string; expires_in: number };
      token = { value: access_token, expiresAt: Date.now() + (expires_in - 60) * 1000 };
    }
    return token.value;
  }

  return jsonApi("Search Console", `${url}${root}`, async () => ({
    Authorization: `Bearer ${await accessToken()}`,
  }));
}

function signJwt(claims: Record<string, unknown>, privateKey: string) {
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url");
  return `${unsigned}.${signature}`;
}
