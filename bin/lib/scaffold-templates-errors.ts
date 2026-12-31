const APP_ERROR_TS = `// Canonical typed error hierarchy preserving Error.cause for production debugging (Gate 2B).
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
`;

const PG_ERROR_TS = `import { AppError, ConflictError, InfrastructureError, ValidationError } from "./app-error.ts";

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
`;

const WRAPPERS_TS = `import { type ActorContext, requirePermission } from "../auth/context.ts";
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
    if (!options?.readOnly && !options?.audit) {
      throw new AppError(
        "AUDIT_REQUIRED",
        500,
        "Guarded mutation requires an audit callback or explicit readOnly: true",
      );
    }
    const result = await fn(verified);
    if (options.audit) {
      await options.audit(verified);
    }
    return result;
  });
}
`;

const AUTH_CONTEXT_TS = `import { ForbiddenError, UnauthorizedError } from "../errors/app-error.ts";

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
`;

export const GATE_2B_ERRORS_AUTH_FILES: Readonly<Record<string, string>> = {
  "shared/errors/app-error.ts": APP_ERROR_TS,
  "shared/errors/pg-error.ts": PG_ERROR_TS,
  "shared/errors/wrappers.ts": WRAPPERS_TS,
  "shared/auth/context.ts": AUTH_CONTEXT_TS,
};
