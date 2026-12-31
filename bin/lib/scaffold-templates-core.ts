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

const ENV_TS = `// Fail-fast environment validation with Layer B production/staging safeguards (Gate 2B).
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
const TRUST_PROXY = process.env.TRUST_PROXY === "true";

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
  TRUST_PROXY,
} as const;
`;

const LOGGER_TS = `import { AsyncLocalStorage } from "node:async_hooks";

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
const URI_CRED_RE = /\\b(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis(?:s)?|valkey(?:s)?|https?):\\/\\/[^:\\s"']+:[^@\\s"']+@/gi;
const BEARER_RE = /\\b(?:Bearer|Basic)\\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b/g;
const API_KEY_RE = /\\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|(?:whsec|rk_live|sk_live)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})\\b/g;
const PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const REDACTED_SUBSTR_RE = /(?:password|secret|token|apikey|api_key|private_key|privatekey|authorization|cookie|email|dsn|database_url)/i;
const CTRL_CHAR_RE = /[\\r\\n\\u0000-\\u001f\\u007f]+/g;
const MAX_REDACT_DEPTH = 6;
const logContextStore = new AsyncLocalStorage<LogContext>();

export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return logContextStore.run(ctx, fn);
}

function scrubString(raw: string): string {
  return raw
    .replace(CTRL_CHAR_RE, " ")
    .replace(PEM_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(URI_CRED_RE, (m) => \`\${m.slice(0, m.indexOf("://") + 3)}[REDACTED]@\`)
    .replace(BEARER_RE, (m) => \`\${m.split(/\\s+/)[0]} [REDACTED]\`)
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
    clean[key] =
      REDACTED_KEYS.has(key.toLowerCase()) || REDACTED_SUBSTR_RE.test(key)
        ? "[REDACTED]"
        : sanitizeValue(entry, depth + 1);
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
`;

const TELEMETRY_TS = `import { metrics, SpanStatusCode, trace } from "@opentelemetry/api";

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
`;

export const GATE_2B_CORE_FILES: Readonly<Record<string, string>> = {
  "shared/config/env.ts": ENV_TS,
  "shared/logger/index.ts": LOGGER_TS,
  "shared/observability/telemetry.ts": TELEMETRY_TS,
};
