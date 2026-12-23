import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface ScaffoldOptions {
  force?: boolean;
}

const GATE_2B_FILES: Readonly<Record<string, string>> = {
  "shared/config/env.ts": `// Fail-fast environment validation (Gate 2B).
// Extend this schema with Zod in real projects and keep synced with .env.example.
function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(\`Missing required environment variable: \${name}\`);
  }
  return value;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  DATABASE_URL: requireEnv("DATABASE_URL"),
  SESSION_SECRET: requireEnv("SESSION_SECRET"),
} as const;
`,
  "shared/logger/index.ts": `import { AsyncLocalStorage } from "node:async_hooks";

// Structured JSON logger with AsyncLocalStorage request correlation and PII redaction (Gate 2B).
export interface LogContext {
  requestId: string;
  tenantId?: string;
  actorId?: string;
}

const REDACTED_KEYS = new Set(["password", "token", "secret", "authorization", "cookie", "email"]);
const logContextStore = new AsyncLocalStorage<LogContext>();

export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
  return logContextStore.run(ctx, fn);
}

function sanitize(meta: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    clean[key] = REDACTED_KEYS.has(key.toLowerCase()) ? "[REDACTED]" : value;
  }
  return clean;
}

function writeLog(level: "info" | "warn" | "error", msg: string, meta: Record<string, unknown> = {}): void {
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
`,
  "shared/errors/pg-error.ts": `import { AppError, ConflictError, ValidationError } from "./app-error.ts";

interface PgLikeError {
  code?: string;
  constraint?: string;
}

const CONSTRAINT_MESSAGES: Readonly<Record<string, string>> = {};

export function mapPgError(error: unknown): AppError | null {
  if (!error || typeof error !== "object") return null;
  const pgErr = error as PgLikeError;
  if (pgErr.code === "23505") {
    const custom = pgErr.constraint ? CONSTRAINT_MESSAGES[pgErr.constraint] : undefined;
    return new ConflictError(custom ?? "Record already exists", "CONFLICT", error);
  }
  if (pgErr.code === "23503" || pgErr.code === "23514") {
    return new ValidationError("Database integrity constraint violated", "DB_CONSTRAINT", error);
  }
  return null;
}
`,
  "shared/auth/context.ts": `import { ForbiddenError, UnauthorizedError } from "../errors/app-error.ts";

export interface ActorContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly permissions: ReadonlySet<string>;
  readonly requestId: string;
}

export function hasPermission(actor: ActorContext | null | undefined, permission: string): boolean {
  return Boolean(actor?.permissions.has(permission));
}

export function requirePermission(actor: ActorContext | null | undefined, permission: string): ActorContext {
  if (!actor) throw new UnauthorizedError();
  if (!actor.permissions.has(permission)) {
    throw new ForbiddenError(\`Missing required permission: \${permission}\`);
  }
  return actor;
}
`,
  "src/hooks.server.ts": `import { runWithLogContext } from "../shared/logger/index.ts";

// Edge middleware enforcing security headers and AsyncLocalStorage request correlation (Gate 2B).
interface HandleEvent {
  locals: Record<string, unknown>;
}

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export async function handle({
  event,
  resolve,
}: {
  event: HandleEvent;
  resolve: (e: HandleEvent) => Promise<Response>;
}): Promise<Response> {
  const requestId = crypto.randomUUID();
  event.locals.requestId = requestId;
  return runWithLogContext({ requestId }, async () => {
    const response = await resolve(event);
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      response.headers.set(header, value);
    }
    response.headers.set("X-Request-Id", requestId);
    return response;
  });
}
`,
  "shared/flags/registry.json": `{
  "flags": []
}
`,
  "shared/database/migrations/0000_audit_logs_partitioned.sql": `-- Monthly range-partitioned unified audit log table (Gate 2B).
-- Schedule quarterly partition creation and drop partitions older than retention TTL (e.g. 12-24 months).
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
`,
};

export async function runScaffoldGate2B(
  targetRoot: string,
  options: ScaffoldOptions = {},
): Promise<number> {
  console.log(`Scaffolding Gate 2B Day-0 Foundations in ${targetRoot}\n`);
  let created = 0;
  let skipped = 0;

  for (const [relPath, content] of Object.entries(GATE_2B_FILES)) {
    const dest = join(targetRoot, relPath);
    const exists = await Bun.file(dest).exists();
    if (exists && !options.force) {
      skipped += 1;
      console.log(`  [=] ${relPath} (skipped: already exists)`);
      continue;
    }
    await mkdir(dirname(dest), { recursive: true });
    await Bun.write(dest, content);
    created += 1;
    console.log(`  [${exists ? "~" : "+"}] ${relPath}`);
  }

  console.log(`\nDone: ${created} file(s) created/updated, ${skipped} skipped.`);
  return 0;
}
