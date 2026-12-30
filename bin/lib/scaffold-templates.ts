export const AUDIT_LOGS_MIGRATION_SQL = `-- Monthly range-partitioned immutable append-only audit log table (Gate 2B).
-- Create monthly partitions proactively and drop partitions older than retention TTL (e.g. 12-24 months).
-- Monitor schema_core.audit_logs_default row count; it exists only to prevent Day-0 INSERT failures.
CREATE SCHEMA IF NOT EXISTS schema_core;

CREATE TABLE IF NOT EXISTS schema_core.audit_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE IF NOT EXISTS schema_core.audit_logs_default
  PARTITION OF schema_core.audit_logs DEFAULT;

CREATE OR REPLACE FUNCTION schema_core.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'schema_core.audit_logs is append-only (UPDATE/DELETE forbidden)';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON schema_core.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON schema_core.audit_logs
  FOR EACH ROW EXECUTE FUNCTION schema_core.prevent_audit_log_mutation();

ALTER TABLE schema_core.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE schema_core.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant_isolation ON schema_core.audit_logs
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
`;

export const ROLES_LEAST_PRIVILEGE_SQL = `-- Least-privilege PostgreSQL role separation (Gate 2B, DATABASE_BACKUP.md).
-- Run as DB admin during bootstrap; assign passwords via secret manager / IAM, never inline.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_migrator') THEN
    CREATE ROLE app_migrator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_backup') THEN
    CREATE ROLE app_backup NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
  END IF;
END
$$;
`;

export const GATE_2B_FILES: Readonly<Record<string, string>> = {
  "shared/config/env.ts": `// Fail-fast environment validation with Layer B production/staging safeguards (Gate 2B).
// Extend this schema with Zod v4 z.strictObject() in real projects and keep synced with .env.example.
export type NodeEnv = "development" | "staging" | "test" | "production";
export type DatabaseEngine = "postgresql" | "mysql" | "sqlite" | "mongodb" | "none";

const LOCAL_DB_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "db",
  "db-test",
  "postgres",
  "mysql",
  "mongo",
  "mongodb",
]);

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(\`Missing required environment variable: \${name}\`);
  }
  return value;
}

function parseNodeEnv(raw: string | undefined): NodeEnv {
  const val = raw?.trim() || "development";
  if (val === "development" || val === "staging" || val === "test" || val === "production") {
    return val;
  }
  throw new Error(\`Invalid NODE_ENV '\${val}'. Expected development, staging, test, or production.\`);
}

function parseDbEngine(raw: string | undefined): DatabaseEngine {
  const val = raw?.trim().toLowerCase() || "postgresql";
  if (
    val === "postgresql" ||
    val === "mysql" ||
    val === "sqlite" ||
    val === "mongodb" ||
    val === "none"
  ) {
    return val;
  }
  throw new Error(\`Invalid DATABASE_ENGINE '\${val}'.\`);
}

export function validateNonProdDatabaseIsolation(
  url: string,
  engine: DatabaseEngine,
  nodeEnv: NodeEnv,
): void {
  if ((nodeEnv !== "development" && nodeEnv !== "test") || engine === "none" || engine === "sqlite") {
    return;
  }
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (!LOCAL_DB_HOSTS.has(host) && !host.endsWith(".local") && !host.endsWith(".localhost")) {
    throw new Error(
      \`Refusing to connect to non-local database host '\${host}' when NODE_ENV=\${nodeEnv} (environment segregation guardrail)\`,
    );
  }
}

export function validateProductionDatabaseUrl(
  url: string,
  engine: DatabaseEngine,
  nodeEnv: NodeEnv,
): void {
  if (engine === "none") return;
  if (nodeEnv === "development" || nodeEnv === "test") {
    validateNonProdDatabaseIsolation(url, engine, nodeEnv);
    return;
  }
  if (engine === "postgresql") {
    if (!/[?&]sslmode=(?:verify-full|verify-ca|require)\\b/i.test(url)) {
      throw new Error("Production/staging PostgreSQL DATABASE_URL must enforce sslmode=verify-full or require");
    }
    if (/^postgres(?:ql)?:\\/\\/postgres(?::|@)/i.test(url)) {
      throw new Error("Production/staging PostgreSQL DATABASE_URL must not use superuser 'postgres' role");
    }
  } else if (engine === "mysql") {
    if (!/[?&](?:ssl-mode=(?:VERIFY_IDENTITY|VERIFY_CA|REQUIRED)|tls=true)\\b/i.test(url)) {
      throw new Error("Production/staging MySQL DATABASE_URL must enforce TLS (ssl-mode=VERIFY_IDENTITY)");
    }
  } else if (engine === "mongodb") {
    const isSrv = /^mongodb\\+srv:\\/\\//i.test(url);
    if (!isSrv && !/[?&](?:tls|ssl)=true\\b/i.test(url)) {
      throw new Error("Production/staging MongoDB DATABASE_URL must enforce tls=true or mongodb+srv://");
    }
  } else if (engine === "sqlite") {
    if (/^\\s*(?:file:)?\\/tmp\\/|:memory:/i.test(url)) {
      throw new Error("Production/staging SQLite DATABASE_URL must not use ephemeral /tmp/ or :memory:");
    }
    if (process.env.SQLITE_REQUIRE_ENCRYPTION === "true" && !process.env.DATABASE_ENCRYPTION_KEY?.trim()) {
      throw new Error("DATABASE_ENCRYPTION_KEY is required when SQLITE_REQUIRE_ENCRYPTION=true");
    }
  }
}

function parseAllowedOrigins(raw: string | undefined, nodeEnv: NodeEnv): ReadonlyArray<string> {
  if (!raw?.trim()) return [];
  const origins = raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if ((nodeEnv === "production" || nodeEnv === "staging") && origins.includes("*")) {
    throw new Error("Production/staging ALLOWED_ORIGINS must not contain wildcard '*'");
  }
  return origins;
}

const NODE_ENV = parseNodeEnv(process.env.NODE_ENV);
const DATABASE_ENGINE = parseDbEngine(process.env.DATABASE_ENGINE);
const DATABASE_URL = DATABASE_ENGINE === "none" ? "" : requireEnv("DATABASE_URL");
const SESSION_SECRET = requireEnv("SESSION_SECRET");
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.ALLOWED_ORIGINS, NODE_ENV);

if ((NODE_ENV === "production" || NODE_ENV === "staging") && SESSION_SECRET.length < 32) {
  throw new Error("Production/staging SESSION_SECRET must be at least 32 characters long");
}
validateProductionDatabaseUrl(DATABASE_URL, DATABASE_ENGINE, NODE_ENV);

export const env = {
  NODE_ENV,
  DATABASE_ENGINE,
  DATABASE_URL,
  SESSION_SECRET,
  ALLOWED_ORIGINS,
} as const;
`,
  "shared/logger/index.ts": `import { AsyncLocalStorage } from "node:async_hooks";

// Structured JSON logger with AsyncLocalStorage request correlation and PII redaction (Gate 2B).
export interface LogContext {
  requestId: string;
  tenantId?: string;
  actorId?: string;
  module?: string;
}

const REDACTED_KEYS = new Set([
  "password",
  "token",
  "secret",
  "authorization",
  "cookie",
  "email",
  "database_url",
  "dsn",
  "connectionstring",
  "pgpassword",
  "mysql_pwd",
  "apikey",
  "api_key",
  "privatekey",
  "private_key",
  "encryption_key",
  "access_token",
  "refresh_token",
]);
const URI_CRED_RE = /\\b(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?):\\/\\/[^:\\s"']+:[^@\\s"']+@/gi;
const BEARER_RE = /\\bBearer\\s+[A-Za-z0-9._~+/-]+=*/gi;
const JWT_RE = /\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b/g;
const API_KEY_RE = /\\b(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\\b/g;
const CTRL_CHAR_RE = /[\\r\\n\\u0000-\\u001f\\u007f]+/g;
const MAX_REDACT_DEPTH = 6;
const logContextStore = new AsyncLocalStorage<LogContext>();

export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return logContextStore.run(ctx, fn);
}

function scrubString(raw: string): string {
  return raw
    .replace(CTRL_CHAR_RE, " ")
    .replace(URI_CRED_RE, (m) => \`\${m.slice(0, m.indexOf("://") + 3)}[REDACTED]@\`)
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(JWT_RE, "[REDACTED_JWT]")
    .replace(API_KEY_RE, "[REDACTED_KEY]")
    .trim();
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubString(value);
  if (value instanceof Error) {
    return { name: value.name, message: scrubString(value.message) };
  }
  if (depth >= MAX_REDACT_DEPTH || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    clean[key] = REDACTED_KEYS.has(key.toLowerCase()) ? "[REDACTED]" : sanitizeValue(entry, depth + 1);
  }
  return clean;
}

function sanitize(meta: Record<string, unknown>): Record<string, unknown> {
  return sanitizeValue(meta, 0) as Record<string, unknown>;
}

function writeLog(
  level: "info" | "warn" | "error",
  msg: string,
  meta: Record<string, unknown> = {},
): void {
  const ctx = logContextStore.getStore();
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: scrubString(msg),
    ...(ctx
      ? {
          requestId: ctx.requestId,
          tenantId: ctx.tenantId,
          actorId: ctx.actorId,
          ...(ctx.module ? { module: ctx.module } : {}),
        }
      : {}),
    ...sanitize(meta),
  });
  if (level === "error") console.error(payload);
  else if (level === "warn") console.warn(payload);
  else console.log(payload);
}

export const logger = {
  info: (msg: string, meta?: Record<string, unknown>) => writeLog("info", msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => writeLog("warn", msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => writeLog("error", msg, meta),
  child: (baseMeta: Record<string, unknown>) => ({
    info: (msg: string, meta?: Record<string, unknown>) =>
      writeLog("info", msg, { ...baseMeta, ...meta }),
    warn: (msg: string, meta?: Record<string, unknown>) =>
      writeLog("warn", msg, { ...baseMeta, ...meta }),
    error: (msg: string, meta?: Record<string, unknown>) =>
      writeLog("error", msg, { ...baseMeta, ...meta }),
  }),
};
`,
  "shared/observability/telemetry.ts": `import { metrics, SpanStatusCode, trace } from "@opentelemetry/api";

// OpenTelemetry OTLP bridge (Gate 2B, Layer 8).
// Uses @opentelemetry/api (also a SvelteKit 3.7+ peerDependency) with zero mutable global buffers.
const SERVICE_NAME = "app";
const tracer = trace.getTracer(SERVICE_NAME);
const meter = metrics.getMeter(SERVICE_NAME);
const counterCache = new Map<string, ReturnType<typeof meter.createCounter>>();
const histogramCache = new Map<string, ReturnType<typeof meter.createHistogram>>();

export async function withSpan<T>(
  name: string,
  attrs: Record<string, string | number | boolean>,
  fn: () => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes: attrs }, async (span) => {
    try {
      const result = await fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error: unknown) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function incrementCounter(
  name: string,
  value = 1,
  attrs?: Record<string, string | number | boolean>,
): void {
  let counter = counterCache.get(name);
  if (!counter) {
    counter = meter.createCounter(name);
    counterCache.set(name, counter);
  }
  counter.add(value, attrs);
}

export function recordDurationMs(
  name: string,
  durationMs: number,
  attrs?: Record<string, string | number | boolean>,
): void {
  let histogram = histogramCache.get(name);
  if (!histogram) {
    histogram = meter.createHistogram(name, { unit: "ms" });
    histogramCache.set(name, histogram);
  }
  histogram.record(durationMs, attrs);
}
`,
  "shared/errors/app-error.ts": `// Canonical typed error hierarchy preserving Error.cause for production debugging (Gate 2B).
export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, code = "VALIDATION_ERROR", cause?: unknown) {
    super(code, 400, message, { cause });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Authentication required", cause?: unknown) {
    super("UNAUTHORIZED", 401, message, { cause });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Insufficient permissions", cause?: unknown) {
    super("FORBIDDEN", 403, message, { cause });
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Resource not found", cause?: unknown) {
    super("NOT_FOUND", 404, message, { cause });
  }
}

export class ConflictError extends AppError {
  constructor(message: string, code = "CONFLICT", cause?: unknown) {
    super(code, 409, message, { cause });
  }
}

export class DomainError extends AppError {
  constructor(message: string, code = "DOMAIN_ERROR", cause?: unknown) {
    super(code, 422, message, { cause });
  }
}

export class InfrastructureError extends AppError {
  constructor(message = "Upstream infrastructure error", code = "INFRA_ERROR", cause?: unknown) {
    super(code, 503, message, { cause });
  }
}
`,
  "shared/errors/pg-error.ts": `import { AppError, ConflictError, InfrastructureError, ValidationError } from "./app-error.ts";

const CONSTRAINT_MESSAGES: Readonly<Record<string, string>> = {};

function readPgField(error: object, key: "code" | "constraint"): string | undefined {
  if (!(key in error)) return undefined;
  const val = Reflect.get(error, key);
  return typeof val === "string" ? val : undefined;
}

// Inspects both root errors (postgres-js / Bun.sql) and error.cause (Drizzle ORM 0.45+ DrizzleQueryError).
function unwrapPgError(error: unknown, depth = 0): { code?: string; constraint?: string } {
  if (!error || typeof error !== "object" || depth > 3) return {};
  const code = readPgField(error, "code");
  const constraint = readPgField(error, "constraint");
  if (code) return { code, constraint };
  if ("cause" in error) return unwrapPgError(Reflect.get(error, "cause"), depth + 1);
  return {};
}

export function mapPgError(error: unknown): AppError | null {
  const { code, constraint } = unwrapPgError(error);
  const custom = constraint ? CONSTRAINT_MESSAGES[constraint] : undefined;
  if (code === "23505") {
    return new ConflictError(custom ?? "Record already exists", "CONFLICT", error);
  }
  if (code === "23P01") {
    return new ConflictError(custom ?? "Database exclusion constraint violated", "DB_EXCLUSION", error);
  }
  if (code === "23502") {
    return new ValidationError(custom ?? "Required database field missing", "DB_NOT_NULL", error);
  }
  if (code === "23503" || code === "23514") {
    return new ValidationError(custom ?? "Database integrity constraint violated", "DB_CONSTRAINT", error);
  }
  if (code === "40001" || code === "40P01") {
    return new InfrastructureError("Transient database contention; retry operation", "DB_RETRYABLE", error);
  }
  return null;
}
`,
  "shared/errors/wrappers.ts": `import { type ActorContext, requirePermission } from "../auth/context.ts";
import { logger } from "../logger/index.ts";
import { AppError } from "./app-error.ts";
import { mapPgError } from "./pg-error.ts";

// Canonical HTTP & SvelteKit action error wrappers preserving Error.cause (Gate 2B).
export interface ActionFailureResult {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export interface ActionSuccessResult<T> {
  readonly ok: true;
  readonly data: T;
}

export type ActionResult<T> = ActionSuccessResult<T> | ActionFailureResult;

export interface GuardedAuditEntry {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly metadata?: Record<string, unknown>;
}

function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  return mapPgError(error);
}

export async function runAction<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error: unknown) {
    const mapped = toAppError(error);
    if (mapped) {
      logger.warn("Action failed with domain error", { code: mapped.code, status: mapped.status });
      return { ok: false, status: mapped.status, code: mapped.code, message: mapped.message };
    }
    logger.error("Unhandled action error", {
      error: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, status: 500, code: "INTERNAL_ERROR", message: "Unexpected error" };
  }
}

export async function runApiHandler<T>(fn: () => Promise<T>): Promise<Response> {
  const result = await runAction(fn);
  if (result.ok) {
    return Response.json(result.data, { status: 200 });
  }
  return Response.json(
    { error: { code: result.code, message: result.message } },
    { status: result.status },
  );
}

export interface GuardedOptions {
  readonly audit?: (actor: ActorContext) => Promise<void>;
  readonly readOnly?: boolean;
}

export function guarded<T>(
  actor: ActorContext | null | undefined,
  permission: string,
  fn: (verifiedActor: ActorContext) => Promise<T>,
  options?: GuardedOptions,
): Promise<ActionResult<T>> {
  return runAction(async () => {
    const verified = requirePermission(actor, permission);
    const result = await fn(verified);
    if (options?.audit) {
      await options.audit(verified);
    } else if (!options?.readOnly) {
      logger.warn("guarded mutation executed without audit callback", {
        permission,
        actorId: verified.actorId,
      });
    }
    return result;
  });
}
`,
  "shared/auth/context.ts": `import { ForbiddenError, UnauthorizedError } from "../errors/app-error.ts";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly permissions: ReadonlySet<string>;
  readonly requestId: string;
}

export function hasPermission(
  actor: ActorContext | null | undefined,
  permission: string,
): boolean {
  return Boolean(actor?.permissions.has(permission));
}

export function requirePermission(
  actor: ActorContext | null | undefined,
  permission: string,
): ActorContext {
  if (!actor) throw new UnauthorizedError();
  if (!actor.permissions.has(permission)) {
    throw new ForbiddenError(\`Missing required permission: \${permission}\`);
  }
  return actor;
}
`,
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
  // Safe global error boundary — never displays stack traces or SQL internals (Gate 2B, Layer 8).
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

// Edge middleware enforcing security headers, HSTS, CORS allowlist, CSRF, rate-limit & error mapping (Gate 2B).
interface HandleEvent {
  locals: Record<string, unknown>;
  request?: Request;
  getClientAddress?: () => string;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isAllowedOrigin(origin: string, requestOrigin: string): boolean {
  return origin === requestOrigin || env.ALLOWED_ORIGINS.includes(origin);
}

function getClientKey(event: HandleEvent, req: Request): string {
  return event.getClientAddress?.() ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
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
  "src/routes/healthz/+server.ts": `// Liveness & readiness probe endpoint (Gate 2B, Layer 8).
export function GET(): Response {
  return Response.json(
    { status: "ok", timestamp: new Date().toISOString() },
    { status: 200, headers: { "Cache-Control": "private, no-store" } },
  );
}
`,
  "shared/flags/registry.json": `{
  "flags": []
}
`,
  "shared/database/migrations/0000_audit_logs_partitioned.sql": AUDIT_LOGS_MIGRATION_SQL,
};
