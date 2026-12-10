/**
 * The JSON-over-HTTP core every service client shares. A client is a base
 * address plus the headers that authenticate it; every base address can be
 * overridden by an environment variable, which is how tests point the
 * machinery at a fake server.
 */

export type Query = Record<string, string | number | boolean | undefined>;

export interface JsonApi {
  /** The address paths are appended to, e.g. https://api.netlify.com/api/v1. */
  readonly baseUrl: string;
  request<T = unknown>(method: string, path: string, options?: { query?: Query; body?: unknown }): Promise<T>;
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
}

const GET_ATTEMPTS = 3;
/** The longest a rate-limited GET waits before asking again. */
const MAX_RATE_LIMIT_WAIT_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The wait a 429 names in its Retry-After header (seconds), capped. */
function retryAfter(response: Response): number | null {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_RATE_LIMIT_WAIT_MS) : null;
}

/**
 * @param service the name errors carry
 * @param headers sent with every request; a function is called per request
 */
export function jsonApi(
  service: string,
  baseUrl: string,
  headers: Record<string, string> | (() => Promise<Record<string, string>>),
): JsonApi {
  const base = baseUrl.replace(/\/+$/, "");

  async function request<T>(method: string, path: string, { query, body }: { query?: Query; body?: unknown } = {}) {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const send = async () =>
      fetch(url, {
        method,
        headers: {
          ...(typeof headers === "function" ? await headers() : headers),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    // A GET can be sent again safely. After a long Claude run the kept-alive
    // connection may be gone, and fetch fails instead of reconnecting; and a
    // rate-limited GET (429) is worth asking again after the wait it names.
    let response: Response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await send();
      } catch (error) {
        if (method !== "GET" || attempt === GET_ATTEMPTS) throw error;
        await sleep(500 * attempt);
        continue;
      }
      if (response.status !== 429 || method !== "GET" || attempt === GET_ATTEMPTS) break;
      await response.body?.cancel();
      await sleep(retryAfter(response) ?? 1000 * attempt);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${service}: ${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  return {
    baseUrl: base,
    request,
    get: (path, query) => request("GET", path, { query }),
    post: (path, body) => request("POST", path, { body }),
  };
}

/** Read a credential from the environment, failing early with its name. */
export function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
