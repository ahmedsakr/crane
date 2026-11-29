import { sanitizeDiagnosticText } from "@crane/diagnostics";

/** What the factory answered when it refused a request. Never carries the token. */
export class FactoryRefused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "FactoryRefused";
  }
}

/** A request body: the compiler has no DOM library, so this is fetch's own parameter type. */
export type RequestBody = NonNullable<RequestInit["body"]>;

/** How a request is retried: `forever` for results that must not be lost, else a few times. */
export type RetryPolicy = "never" | "few" | "forever";

export interface RequestOptions {
  json?: unknown;
  body?: RequestBody;
  query?: Record<string, string[]>;
  retry?: RetryPolicy;
  signal?: AbortSignal;
  /** Statuses that are answers, not failures, such as 204 for "no bundle needed". */
  accept?: number[];
}

export interface ClientOptions {
  /** The factory's address, e.g. https://crane.example.com. */
  url: string;
  /** The container's token. Kept in a private field and only ever sent as the bearer header. */
  token: string;
  fetch?: typeof fetch;
  /** First retry delay; doubles to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** Stops retry loops when the container shuts down. */
  stopping?: AbortSignal;
}

/** How many times each policy tries a request. */
const ATTEMPTS: Record<RetryPolicy, number> = { never: 1, few: 5, forever: Infinity };
const REDACTED = "[container token]";

/** Network failures (fetch rejects with a TypeError) and the statuses that mean "try again later". */
export function retryable(err: unknown): boolean {
  if (err instanceof FactoryRefused) return err.status === 429 || err.status >= 500;
  return err instanceof TypeError;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * The container's side of `/api/runner/*`. The token lives only in this
 * object's private field: it is never logged, never put in an error, and
 * `redact` removes it from anything sent back, in case an agent found it.
 */
export class FactoryClient {
  readonly #token: string;
  private readonly base: URL;
  private readonly fetcher: typeof fetch;
  private readonly retryMs: number;
  private readonly maxRetryMs: number;
  private readonly stopping?: AbortSignal;

  constructor(opts: ClientOptions) {
    if (!/^[A-Za-z0-9_-]{16,}$/.test(opts.token)) throw new Error("That isn't a container token. Copy it again from crane runners add or rotate");
    this.#token = opts.token;
    this.base = new URL(opts.url.endsWith("/") ? opts.url : `${opts.url}/`);
    if (this.base.protocol !== "https:" && this.base.protocol !== "http:") throw new Error("--url must be an http or https address");
    this.fetcher = opts.fetch ?? fetch;
    this.retryMs = opts.retryMs ?? 500;
    this.maxRetryMs = opts.maxRetryMs ?? 30_000;
    this.stopping = opts.stopping;
  }

  /** The value with every occurrence of the token replaced. Works on strings and JSON-shaped values. */
  redact<T>(value: T): T {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (text === undefined || !text.includes(this.#token)) return value;
    const clean = text.replaceAll(this.#token, REDACTED);
    return (typeof value === "string" ? clean : JSON.parse(clean)) as T;
  }

  /** Send one request to `/api/runner/<path>`, retrying as `opts.retry` says. */
  async request(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
    const limit = ATTEMPTS[opts.retry ?? "never"];
    let delay = this.retryMs;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(method, path, opts);
      } catch (err) {
        const stopped = opts.signal?.aborted || (opts.retry !== "forever" && this.stopping?.aborted);
        if (stopped || attempt >= limit || !retryable(err)) throw err;
        await sleep(delay * (0.75 + Math.random() / 2), opts.signal);
        delay = Math.min(delay * 2, this.maxRetryMs);
      }
    }
  }

  async json<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.request(method, path, opts);
    return (res.status === 204 ? null : await res.json()) as T;
  }

  private async once(method: string, path: string, opts: RequestOptions): Promise<Response> {
    const url = new URL(`api/runner/${path}`, this.base);
    for (const [key, values] of Object.entries(opts.query ?? {})) for (const v of values) url.searchParams.append(key, v);
    const headers: Record<string, string> = { authorization: `Bearer ${this.#token}` };
    if (opts.json !== undefined) headers["content-type"] = "application/json";
    const body = opts.json !== undefined ? JSON.stringify(opts.json) : opts.body;
    const res = await this.fetcher(url, { method, headers, body, signal: opts.signal });
    if (res.ok || opts.accept?.includes(res.status)) return res;
    throw new FactoryRefused(res.status, await refusal(res));
  }
}

async function refusal(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let message = text;
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed.error === "string") message = parsed.error;
  } catch {
    // Not JSON: keep the text.
  }
  return sanitizeDiagnosticText(message || `HTTP ${res.status}`, 500).text;
}
