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
`;

export const GATE_2B_FILES: Readonly<Record<string, string>> = {
  "shared/config/env.ts": `// Fail-fast environment validation with Layer B production safeguards (Gate 2B).
// Extend this schema with Zod v4 in real projects and keep synced with .env.example.
export type NodeEnv = "development" | "test" | "production";
export type DatabaseEngine = "postgresql" | "mysql" | "sqlite" | "mongodb" | "none";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(\`Missing required environment variable: \${name}\`);
  }
  return value;
}

function parseNodeEnv(raw: string | undefined): NodeEnv {
  const val = raw?.trim() || "development";
  if (val === "development" || val === "test" || val === "production") return val;
  throw new Error(\`Invalid NODE_ENV '\${val}'. Expected development, test, or production.\`);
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

export function validateProductionDatabaseUrl(
  url: string,
  engine: DatabaseEngine,
  nodeEnv: NodeEnv,
): void {
  if (nodeEnv !== "production" || engine === "none") return;
  if (engine === "postgresql") {
    const allowInsecure = process.env.ALLOW_INSECURE_DB_TLS === "true";
    if (!allowInsecure && !/[?&]sslmode=(?:verify-full|verify-ca|require)\\b/i.test(url)) {
      throw new Error("Production PostgreSQL DATABASE_URL must enforce sslmode=verify-full or require");
    }
    if (
      process.env.ALLOW_DB_SUPERUSER !== "true" &&
      /^postgres(?:ql)?:\\/\\/postgres(?::|@)/i.test(url)
    ) {
      throw new Error("Production PostgreSQL DATABASE_URL must not use superuser 'postgres' role");
    }
  } else if (engine === "mysql") {
    if (!/[?&](?:ssl-mode=(?:VERIFY_IDENTITY|VERIFY_CA|REQUIRED)|tls=true)\\b/i.test(url)) {
      throw new Error("Production MySQL DATABASE_URL must enforce TLS (ssl-mode=VERIFY_IDENTITY)");
    }
  } else if (engine === "mongodb") {
    const isSrv = /^mongodb\\+srv:\\/\\//i.test(url);
    if (!isSrv && !/[?&](?:tls|ssl)=true\\b/i.test(url)) {
      throw new Error("Production MongoDB DATABASE_URL must enforce tls=true or mongodb+srv://");
    }
  } else if (engine === "sqlite") {
    if (/^\\s*(?:file:)?\\/tmp\\/|:memory:/i.test(url)) {
      throw new Error("Production SQLite DATABASE_URL must not use ephemeral /tmp/ or :memory:");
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
  if (nodeEnv === "production" && origins.includes("*")) {
    throw new Error("Production ALLOWED_ORIGINS must not contain wildcard '*'");
  }
  return origins;
}

const NODE_ENV = parseNodeEnv(process.env.NODE_ENV);
const DATABASE_ENGINE = parseDbEngine(process.env.DATABASE_ENGINE);
const DATABASE_URL = DATABASE_ENGINE === "none" ? "" : requireEnv("DATABASE_URL");
const SESSION_SECRET = requireEnv("SESSION_SECRET");
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.ALLOWED_ORIGINS, NODE_ENV);

if (NODE_ENV === "production" && SESSION_SECRET.length < 32) {
  throw new Error("Production SESSION_SECRET must be at least 32 characters long");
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
const MAX_REDACT_DEPTH = 6;
const logContextStore = new AsyncLocalStorage<LogContext>();

export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return logContextStore.run(ctx, fn);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") {
    return value.replace(URI_CRED_RE, (m) => \`\${m.slice(0, m.indexOf("://") + 3)}[REDACTED]@\`);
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
    msg,
    ...(ctx ? { requestId: ctx.requestId, tenantId: ctx.tenantId, actorId: ctx.actorId } : {}),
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
};
`,
  "shared/observability/telemetry.ts": `import { metrics, SpanStatusCode, trace } from "@opentelemetry/api";

// OpenTelemetry OTLP bridge (Gate 2B, Layer 8).
// Uses @opentelemetry/api (also a SvelteKit 3.7+ peerDependency) with zero mutable global buffers.
const SERVICE_NAME = "app";
const tracer = trace.getTracer(SERVICE_NAME);
const meter = metrics.getMeter(SERVICE_NAME);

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
  meter.createCounter(name).add(value, attrs);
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
  "shared/errors/pg-error.ts": `import { AppError, ConflictError, ValidationError } from "./app-error.ts";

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
  if (code === "23505") {
    const custom = constraint ? CONSTRAINT_MESSAGES[constraint] : undefined;
    return new ConflictError(custom ?? "Record already exists", "CONFLICT", error);
  }
  if (code === "23503" || code === "23514") {
    return new ValidationError("Database integrity constraint violated", "DB_CONSTRAINT", error);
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
    if (options?.audit) await options.audit(verified);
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
  "src/hooks.server.ts": `import { env } from "../shared/config/env.ts";
import { applySecurityHeaders } from "../shared/http/security-headers.ts";
import { runWithLogContext } from "../shared/logger/index.ts";

// Edge middleware enforcing security headers, HSTS, CORS allowlist, CSRF Origin check & request correlation (Gate 2B).
interface HandleEvent {
  locals: Record<string, unknown>;
  request?: Request;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isAllowedOrigin(origin: string, requestOrigin: string): boolean {
  return origin === requestOrigin || env.ALLOWED_ORIGINS.includes(origin);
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

  if (req && origin) {
    const url = new URL(req.url);
    const isWebhook = url.pathname.startsWith("/api/webhooks/");
    if (MUTATING_METHODS.has(req.method.toUpperCase()) && !isWebhook && !isAllowedOrigin(origin, url.origin)) {
      return new Response("Forbidden: CSRF origin mismatch", { status: 403 });
    }
  }

  return runWithLogContext({ requestId }, async () => {
    const response = await resolve(event);
    applySecurityHeaders(response, requestId);
    if (env.NODE_ENV === "production") {
      response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (origin && env.ALLOWED_ORIGINS.includes(origin)) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Access-Control-Allow-Credentials", "true");
      response.headers.set("Vary", "Origin");
    }
    return response;
  });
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
