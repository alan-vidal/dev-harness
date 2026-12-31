import { AUDIT_LOGS_MIGRATION_SQL } from "./scaffold-templates-core.ts";

export const GATE_2B_HTTP_FILES: Readonly<Record<string, string>> = {
  "shared/http/security-headers.ts": `// Single source of truth for HTTP security headers (Gate 2B, Layer 2).
// Preserves framework-generated Content-Security-Policy (e.g. SvelteKit 3 csp.mode: "auto" in vite.config.ts)
// and applies a strict fallback CSP only on non-HTML responses (JSON APIs, early errors).
const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const FALLBACK_API_CSP = "default-src 'none'; frame-ancestors 'none'";

export function applySecurityHeaders(response: Response, requestId: string): Response {
  for (const [header, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    response.headers.set(header, value);
  }
  if (!response.headers.has("Content-Security-Policy")) {
    response.headers.set("Content-Security-Policy", FALLBACK_API_CSP);
  }
  response.headers.set("X-Request-Id", requestId);
  return response;
}
`,
  "shared/http/rate-limit.ts": `// Pluggable sliding-window rate limiter for auth & LLM routes (Gate 2B, Layer 2).
// Multi-replica recipe: inject a Valkey OSS (CachePort) RateLimitStore into createDistributedRateLimiter().
export interface RateLimitResult {
  readonly allowed: boolean;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly maxBuckets?: number;
}

export interface RateLimitStore {
  get: (key: string) => Promise<number[]> | number[];
  set: (key: string, timestamps: number[], ttlMs: number) => Promise<void> | void;
}

export interface RateLimiter {
  check: (key: string, nowMs?: number) => RateLimitResult;
}

export interface AsyncRateLimiter {
  check: (key: string, nowMs?: number) => Promise<RateLimitResult>;
}

export function createMemoryRateLimitStore(maxBuckets = 10_000): RateLimitStore {
  const buckets = new Map<string, number[]>();
  return {
    get(key: string): number[] {
      return buckets.get(key) ?? [];
    },
    set(key: string, timestamps: number[]): void {
      if (!buckets.has(key) && buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      buckets.set(key, timestamps);
    },
  };
}

function evaluateWindow(
  existing: number[],
  options: RateLimiterOptions,
  nowMs: number,
): { result: RateLimitResult; next: number[] } {
  const cutoff = nowMs - options.windowMs;
  const active = existing.filter((ts) => ts > cutoff);
  if (active.length >= options.maxRequests) {
    const oldest = active[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - nowMs) / 1000));
    return { result: { allowed: false, remaining: 0, retryAfterSeconds }, next: active };
  }
  active.push(nowMs);
  return {
    result: {
      allowed: true,
      remaining: Math.max(0, options.maxRequests - active.length),
      retryAfterSeconds: 0,
    },
    next: active,
  };
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const store = createMemoryRateLimitStore(options.maxBuckets ?? 10_000);
  return {
    check(key: string, nowMs = Date.now()): RateLimitResult {
      const current = store.get(key);
      const timestamps = Array.isArray(current) ? current : [];
      const { result, next } = evaluateWindow(timestamps, options, nowMs);
      void store.set(key, next, options.windowMs);
      return result;
    },
  };
}

export function createDistributedRateLimiter(
  store: RateLimitStore,
  options: RateLimiterOptions,
): AsyncRateLimiter {
  return {
    async check(key: string, nowMs = Date.now()): Promise<RateLimitResult> {
      const timestamps = await store.get(key);
      const { result, next } = evaluateWindow(timestamps, options, nowMs);
      await store.set(key, next, options.windowMs);
      return result;
    },
  };
}

export const authRateLimiter = createRateLimiter({ maxRequests: 10, windowMs: 60_000 });
export const aiRateLimiter = createRateLimiter({ maxRequests: 30, windowMs: 60_000 });
`,
  "shared/validation/strict.ts": `// Zero-dependency strict input object validator blocking mass assignment (Gate 2B, Layer 3).
// Pair with Zod 4 z.strictObject() for full field-level type validation.
import { ValidationError } from "../errors/app-error.ts";

export function parseStrictObject<K extends string>(
  raw: unknown,
  allowedKeys: ReadonlyArray<K>,
): Record<K, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ValidationError("Expected a JSON object payload");
  }
  const allowed = new Set<string>(allowedKeys);
  const input = raw as Record<string, unknown>;
  const unexpected = Object.keys(input).filter((k) => !allowed.has(k));
  if (unexpected.length > 0) {
    throw new ValidationError(\`Unexpected property in payload: \${unexpected.join(", ")}\`);
  }
  const result: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (key in input) result[key] = input[key];
  }
  return result as Record<K, unknown>;
}
`,
  "modules/core/infrastructure/session.ts": `// Secure session hashing, TTL, rotation & cookie builder (Gate 2B, Layer 7).
export interface SessionRecord {
  readonly tokenHash: string;
  readonly actorId: string;
  readonly tenantId: string;
  readonly createdAtMs: number;
  readonly lastSeenAtMs: number;
  readonly absoluteExpiresAtMs: number;
  readonly idleTimeoutMs: number;
}

const DEFAULT_IDLE_MS = 30 * 60 * 1000;
const DEFAULT_ABSOLUTE_MS = 24 * 60 * 60 * 1000;

export function hashPassword(plainPassword: string): Promise<string> {
  return Bun.password.hash(plainPassword, { algorithm: "argon2id" });
}

export function verifyPassword(plainPassword: string, hash: string): Promise<boolean> {
  return Bun.password.verify(plainPassword, hash);
}

export function hashSessionToken(rawToken: string): string {
  return new Bun.CryptoHasher("sha256").update(rawToken).digest("hex");
}

export function createSessionToken(): { rawToken: string; tokenHash: string } {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const rawToken = Buffer.from(bytes).toString("base64url");
  return { rawToken, tokenHash: hashSessionToken(rawToken) };
}

export function isSessionActive(session: SessionRecord, nowMs = Date.now()): boolean {
  if (nowMs >= session.absoluteExpiresAtMs) return false;
  if (nowMs - session.lastSeenAtMs >= session.idleTimeoutMs) return false;
  return true;
}

export function createSessionRecord(params: {
  actorId: string;
  tenantId: string;
  nowMs?: number;
  idleTimeoutMs?: number;
  absoluteTimeoutMs?: number;
}): { rawToken: string; session: SessionRecord } {
  const now = params.nowMs ?? Date.now();
  const { rawToken, tokenHash } = createSessionToken();
  return {
    rawToken,
    session: {
      tokenHash,
      actorId: params.actorId,
      tenantId: params.tenantId,
      createdAtMs: now,
      lastSeenAtMs: now,
      idleTimeoutMs: params.idleTimeoutMs ?? DEFAULT_IDLE_MS,
      absoluteExpiresAtMs: now + (params.absoluteTimeoutMs ?? DEFAULT_ABSOLUTE_MS),
    },
  };
}

export function rotateSessionToken(session: SessionRecord, nowMs = Date.now()): {
  rawToken: string;
  session: SessionRecord;
} {
  const { rawToken, tokenHash } = createSessionToken();
  return { rawToken, session: { ...session, tokenHash, lastSeenAtMs: nowMs } };
}

export function buildSessionCookie(
  rawToken: string,
  options: { isProd: boolean; maxAgeSeconds?: number },
): string {
  const name = options.isProd ? "__Host-session" : "session";
  const maxAge = options.maxAgeSeconds ?? 86_400;
  const parts = [
    \`\${name}=\${rawToken}\`,
    "Path=/",
    \`Max-Age=\${maxAge}\`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (options.isProd) parts.push("Secure");
  return parts.join("; ");
}
`,
  "src/routes/+error.svelte": `<script lang="ts">
  // Safe global error boundary - never displays stack traces or SQL internals (Gate 2B, Layer 8).
  const props = $props<{ status?: number; error?: { message?: string } }>();
</script>

<main role="alert">
  <h1>{props.status ?? 500}</h1>
  <p>{props.status && props.status < 500 ? (props.error?.message ?? "Request failed") : "Unexpected server error"}</p>
</main>
`,
  "src/hooks.server.ts": `import { env } from "../shared/config/env.ts";
import { aiRateLimiter, authRateLimiter } from "../shared/http/rate-limit.ts";
import { applySecurityHeaders } from "../shared/http/security-headers.ts";
import { logger, runWithLogContext } from "../shared/logger/index.ts";

// Edge middleware enforcing security headers, HSTS, CORS allowlist, CSRF, body cap, rate-limit & error mapping (Gate 2B).
interface HandleEvent {
  locals: Record<string, unknown>;
  request?: Request;
  getClientAddress?: () => string;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_BODY_BYTES = 1_048_576;

function checkBodySize(req: Request): Response | null {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return null;
  const rawLen = req.headers.get("content-length");
  if (!rawLen) return null;
  const len = Number(rawLen);
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
    return new Response("Payload Too Large", { status: 413 });
  }
  return null;
}

function isAllowedOrigin(origin: string, requestOrigin: string): boolean {
  return origin === requestOrigin || env.ALLOWED_ORIGINS.includes(origin);
}

function getClientKey(event: HandleEvent, req: Request): string {
  const addr = event.getClientAddress?.();
  if (addr) return addr;
  if (env.TRUST_PROXY) {
    return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  }
  return "local";
}

function checkRateLimit(event: HandleEvent, req: Request, pathname: string): Response | null {
  const isAuth = pathname.startsWith("/api/auth/") || pathname === "/login";
  const isAi = pathname.startsWith("/api/ai/");
  if (!isAuth && !isAi) return null;
  const limiter = isAuth ? authRateLimiter : aiRateLimiter;
  const result = limiter.check(\`\${isAuth ? "auth" : "ai"}:\${getClientKey(event, req)}\`);
  if (result.allowed) return null;
  return new Response("Too Many Requests", {
    status: 429,
    headers: { "Retry-After": String(result.retryAfterSeconds) },
  });
}

function checkCsrf(req: Request, url: URL, origin: string | null): Response | null {
  const method = req.method.toUpperCase();
  if (!MUTATING_METHODS.has(method) || url.pathname.startsWith("/api/webhooks/")) return null;
  const fetchSite = req.headers.get("sec-fetch-site");
  if (origin && !isAllowedOrigin(origin, url.origin)) {
    return new Response("Forbidden: CSRF origin mismatch", { status: 403 });
  }
  if (!origin && fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return new Response("Forbidden: cross-site request blocked", { status: 403 });
  }
  return null;
}

export async function handle({
  event,
  resolve,
}: {
  event: HandleEvent;
  resolve: (e: HandleEvent) => Promise<Response>;
}): Promise<Response> {
  const requestId = crypto.randomUUID();
  event.locals.requestId = requestId;
  const req = event.request;
  const origin = req?.headers.get("origin") ?? null;

  if (req) {
    const tooLarge = checkBodySize(req);
    if (tooLarge) return applySecurityHeaders(tooLarge, requestId);
    const url = new URL(req.url);
    const limited = checkRateLimit(event, req, url.pathname);
    if (limited) return applySecurityHeaders(limited, requestId);
    const csrfBlocked = checkCsrf(req, url, origin);
    if (csrfBlocked) return applySecurityHeaders(csrfBlocked, requestId);
  }

  return runWithLogContext({ requestId }, async () => {
    const startedAt = performance.now();
    const response = await resolve(event);
    const durationMs = Math.round(performance.now() - startedAt);
    applySecurityHeaders(response, requestId);
    if (env.NODE_ENV === "production" || env.NODE_ENV === "staging") {
      response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (origin && env.ALLOWED_ORIGINS.includes(origin)) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Access-Control-Allow-Credentials", "true");
      response.headers.set("Vary", "Origin");
    }
    logger.info("http request completed", {
      method: req?.method ?? "GET",
      path: req ? new URL(req.url).pathname : "/",
      status: response.status,
      durationMs,
    });
    return response;
  });
}

export function handleError({
  error,
  event,
}: {
  error: unknown;
  event: HandleEvent;
}): { code: string; message: string; requestId: string } {
  const requestId = typeof event.locals.requestId === "string" ? event.locals.requestId : "unknown";
  logger.error("Unhandled edge error", { requestId, error });
  return { code: "INTERNAL_ERROR", message: "Unexpected error", requestId };
}
`,
  "src/routes/healthz/+server.ts": `// Liveness & readiness probe endpoint with bounded timeout (Gate 2B, Layer 8).
export function createHealthzHandler(
  checkReadiness?: () => Promise<boolean>,
  timeoutMs = 2_000,
): () => Promise<Response> {
  return async () => {
    const timestamp = new Date().toISOString();
    const headers = { "Cache-Control": "private, no-store" };
    if (!checkReadiness) {
      return Response.json({ status: "ok", readiness: "ok", timestamp }, { status: 200, headers });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ok = await Promise.race([
        checkReadiness(),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
      if (ok) {
        return Response.json({ status: "ok", readiness: "ok", timestamp }, { status: 200, headers });
      }
      return Response.json(
        { status: "degraded", readiness: "fail", timestamp },
        { status: 503, headers },
      );
    } catch {
      return Response.json(
        { status: "degraded", readiness: "fail", timestamp },
        { status: 503, headers },
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

export const GET = createHealthzHandler();
`,
  "shared/flags/registry.json": `{
  "flags": []
}
`,
  "shared/database/migrations/0000_audit_logs_partitioned.sql": AUDIT_LOGS_MIGRATION_SQL,
};
