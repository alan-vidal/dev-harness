export const GATE_2B_FILES: Readonly<Record<string, string>> = {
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

const CONSTRAINT_MESSAGES: Readonly<Record<string, string>> = {};

function readPgField(error: object, key: "code" | "constraint"): string | undefined {
  if (!(key in error)) return undefined;
  const val = Reflect.get(error, key);
  return typeof val === "string" ? val : undefined;
}

export function mapPgError(error: unknown): AppError | null {
  if (!error || typeof error !== "object") return null;
  const code = readPgField(error, "code");
  const constraint = readPgField(error, "constraint");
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

export function guarded<T>(
  actor: ActorContext | null | undefined,
  permission: string,
  fn: (verifiedActor: ActorContext) => Promise<T>,
): Promise<ActionResult<T>> {
  return runAction(() => fn(requirePermission(actor, permission)));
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
  "shared/database/migrations/0000_audit_logs_partitioned.sql": `-- Monthly range-partitioned immutable append-only audit log table (Gate 2B).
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

CREATE OR REPLACE FUNCTION schema_core.prevent_audit_log_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'schema_core.audit_logs is append-only (UPDATE/DELETE forbidden)';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON schema_core.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON schema_core.audit_logs
  FOR EACH ROW EXECUTE FUNCTION schema_core.prevent_audit_log_mutation();
`,
};
