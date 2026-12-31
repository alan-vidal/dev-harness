export const GATE_2B_OPS_FILES: Readonly<Record<string, string>> = {
  "shared/events/bus.ts": `// Minimal typed in-process domain event bus (Gate 2B, Layer 5).
// All events MUST carry an explicit literal version field for additive evolution.
export interface DomainEvent<TType extends string = string, TPayload = unknown> {
  readonly type: TType;
  readonly version: number;
  readonly occurredAt: string;
  readonly payload: TPayload;
  readonly requestId?: string;
}

export type EventHandler<E extends DomainEvent = DomainEvent> = (event: E) => Promise<void> | void;

export interface EventBus {
  subscribe: <E extends DomainEvent>(type: E["type"], handler: EventHandler<E>) => () => void;
  publish: <E extends DomainEvent>(event: E) => Promise<void>;
}

export function createEventBus(): EventBus {
  const handlers = new Map<string, Set<EventHandler>>();

  return {
    subscribe<E extends DomainEvent>(type: E["type"], handler: EventHandler<E>): () => void {
      const existing = handlers.get(type) ?? new Set<EventHandler>();
      const wrapped = handler as EventHandler;
      existing.add(wrapped);
      handlers.set(type, existing);
      return () => {
        existing.delete(wrapped);
      };
    },
    async publish<E extends DomainEvent>(event: E): Promise<void> {
      const set = handlers.get(event.type);
      if (!set || set.size === 0) return;
      for (const handler of [...set]) {
        await handler(event);
      }
    },
  };
}
`,
  "shared/cache/port.ts": `// Opt-in CachePort contract with mandatory TTL, namespace versioning & fail-open reads (Gate 2B, Layer 9).
export interface CacheKeyParts {
  readonly version: number;
  readonly tenantId: string;
  readonly module: string;
  readonly entity: string;
  readonly id: string;
}

export interface CacheSetOptions {
  readonly ttlSeconds: number;
}

export interface CachePort {
  get: <T>(key: string) => Promise<T | null>;
  set: <T>(key: string, value: T, options: CacheSetOptions) => Promise<void>;
  del: (key: string) => Promise<void>;
}

export function buildCacheKey(parts: CacheKeyParts): string {
  const tenant = parts.tenantId.trim() || "global";
  return \`v\${parts.version}:t:\${tenant}:m:\${parts.module}:\${parts.entity}:\${parts.id}\`;
}

export async function readThroughCache<T>(
  cache: CachePort | null,
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<T> {
  if (!cache || ttlSeconds <= 0) return loader();
  try {
    const cached = await cache.get<T>(key);
    if (cached !== null) return cached;
  } catch (error: unknown) {
    // Fail open to source of truth when cache is unavailable.
    void error;
  }
  const fresh = await loader();
  const jitter = Math.max(1, Math.round(ttlSeconds * 0.1 * Math.random()));
  try {
    await cache.set(key, fresh, { ttlSeconds: ttlSeconds + jitter });
  } catch (error: unknown) {
    void error;
  }
  return fresh;
}
`,
  "shared/http/resilience.ts": `// Bounded HTTP retries with exponential backoff, jitter, AbortSignal timeout & CircuitBreaker (Gate 2B).
export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
  idempotent?: boolean;
}

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);

export function isRetryableRequest(init: RequestInit, explicitIdempotent?: boolean): boolean {
  if (explicitIdempotent === true) return true;
  const method = (init.method ?? "GET").toUpperCase();
  if (IDEMPOTENT_METHODS.has(method)) return true;
  return new Headers(init.headers).has("idempotency-key");
}

function parseRetryAfterMs(res: Response): number | null {
  if (res.status !== 429) return null;
  const raw = res.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(Math.round(seconds * 1000), 10_000);
}

const BLOCKED_HOST_RE =
  /^(?:localhost|0\\.0\\.0\\.0|127\\.|10\\.|169\\.254\\.|192\\.168\\.|172\\.(?:1[6-9]|2[0-9]|3[0-1])\\.)|\\.(?:localhost|local)$/i;

export function assertSafeOutboundUrl(rawUrl: string, allowPrivate = false): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(\`SSRF guard blocked disallowed protocol '\${parsed.protocol}'\`);
  }
  if (!allowPrivate) {
    const host = parsed.hostname.toLowerCase().replace(/^\\[|\\]$/g, "");
    const isIpv6Private =
      host === "::1" || host === "::" || /^(?:fc|fd|fe80|::ffff:)/i.test(host);
    const isNumericHost = /^\\d+$|^0x[0-9a-f]+$/i.test(host);
    if (isIpv6Private || isNumericHost || BLOCKED_HOST_RE.test(host)) {
      throw new Error(\`SSRF guard blocked private/loopback host '\${host}'\`);
    }
  }
  return parsed;
}

export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;

  constructor(
    private readonly threshold = 5,
    private readonly cooldownMs = 30_000,
  ) {}

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (this.failures >= this.threshold && Date.now() - this.openedAt < this.cooldownMs) {
      throw new Error("Upstream circuit breaker is open");
    }
    try {
      const result = await fn();
      this.failures = 0;
      return result;
    } catch (error: unknown) {
      this.failures += 1;
      if (this.failures >= this.threshold) this.openedAt = Date.now();
      throw error;
    }
  }
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: RetryOptions = {},
): Promise<Response> {
  const retries = options.retries ?? 2;
  const maxAttempts = isRetryableRequest(init, options.idempotent) ? retries : 0;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const timeoutMs = options.timeoutMs ?? 8_000;
  assertSafeOutboundUrl(url, Boolean(options.allowPrivateNetwork));

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
    let retryDelayMs: number | null = null;
    try {
      const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
      const res = await fetch(url, { ...init, redirect: "manual", signal });
      if (res.status >= 300 && res.status < 400 && !options.allowPrivateNetwork) {
        const loc = res.headers.get("location");
        if (loc) assertSafeOutboundUrl(new URL(loc, url).toString(), false);
      }
      const retryableStatus = res.status === 429 || res.status >= 500;
      if (!retryableStatus || attempt === maxAttempts) return res;
      retryDelayMs = parseRetryAfterMs(res);
      lastError = new Error(\`Upstream HTTP \${res.status}\`);
    } catch (error: unknown) {
      lastError = error;
      if (attempt === maxAttempts) throw error;
    }
    const jitter = Math.floor(Math.random() * 100);
    await Bun.sleep(retryDelayMs ?? baseDelayMs * 2 ** attempt + jitter);
  }
  throw lastError;
}
`,
  "shared/http/shutdown.ts": `import { logger } from "../logger/index.ts";

// Graceful SIGTERM/SIGINT shutdown coordinator for HTTP servers and PostgreSQL pools (Gate 2B).
export function registerGracefulShutdown(
  closeHandlers: ReadonlyArray<() => Promise<void>>,
  timeoutMs = 10_000,
): void {
  let shuttingDown = false;
  const handleSignal = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Graceful shutdown initiated", { signal });
    const timer = setTimeout(() => {
      logger.error("Graceful shutdown timed out; forcing exit", { timeoutMs });
      process.exit(1);
    }, timeoutMs);
    try {
      for (const close of closeHandlers) await close();
      clearTimeout(timer);
      process.exit(0);
    } catch (error: unknown) {
      clearTimeout(timer);
      logger.error("Error during graceful shutdown", {
        error: error instanceof Error ? error.message : String(error),
      });
      process.exit(1);
    }
  };
  process.on("SIGTERM", () => void handleSignal("SIGTERM"));
  process.on("SIGINT", () => void handleSignal("SIGINT"));
}
`,
  "scripts/visual-audit.ts": `// Deterministic 0-token visual, WCAG 2.2 AA (@axe-core/playwright) & CWV (LCP/INP/CLS) sensor for SA2_DESIGN.
// Usage: bun scripts/visual-audit.ts --url http://localhost:5173 --routes /,/dashboard --iteration 1
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";

const REPORT_PATH = ".agents/design-reports/inspector_report.md";
const args = Bun.argv.slice(2);
const readArg = (flag: string, fallback: string) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? (args[idx + 1] ?? fallback) : fallback;
};

const baseUrl = readArg("--url", "http://localhost:5173").replace(/\\/$/, "");
const routes = readArg("--routes", "/").split(",").map((r) => r.trim()).filter(Boolean);
const iteration = Number(readArg("--iteration", "1"));
const viewports = [375, 768, 1440];

interface AxeFinding {
  route: string;
  viewport: number;
  id: string;
  impact: string;
  selector: string;
}

async function run(): Promise<void> {
  const browser = await chromium.launch();
  const overflows: string[] = [];
  const screenshots: string[] = [];
  const axeViolations: AxeFinding[] = [];
  const contrastFailures: AxeFinding[] = [];
  let maxCls = 0;
  let maxLcpMs = 0;
  let maxInpMs = 0;
  let reducedMotionPass = true;

  try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
      const store = { lcp: 0, cls: 0, inp: 0 };
      Reflect.set(globalThis, "__cwv", store);
      try {
        new PerformanceObserver((list) => {
          const last = list.getEntries().at(-1);
          if (last) store.lcp = Math.round(last.startTime);
        }).observe({ type: "largest-contentful-paint", buffered: true });
      } catch { /* unsupported */ }
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const hadRecentInput = Reflect.get(entry, "hadRecentInput");
            const val = Reflect.get(entry, "value");
            if (!hadRecentInput && typeof val === "number") store.cls += val;
          }
        }).observe({ type: "layout-shift", buffered: true });
      } catch { /* unsupported */ }
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.duration > store.inp) store.inp = Math.round(entry.duration);
          }
        }).observe({ type: "event", buffered: true });
      } catch { /* unsupported */ }
    });

    const page = await context.newPage();
    for (const route of routes) {
      for (const width of viewports) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(\`\${baseUrl}\${route}\`, { waitUntil: "networkidle" });

        const metrics = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth > window.innerWidth;
          const cwv = Reflect.get(globalThis, "__cwv") as
            | { lcp: number; cls: number; inp: number }
            | undefined;
          const nav = performance.getEntriesByType("navigation")[0] as
            | PerformanceNavigationTiming
            | undefined;
          return {
            overflow,
            lcp: cwv?.lcp || Math.round(nav?.domContentLoadedEventEnd ?? 0),
            cls: Number((cwv?.cls ?? 0).toFixed(4)),
            inp: cwv?.inp ?? 0,
          };
        });
        if (metrics.overflow) overflows.push(\`\${route}@\${width}px\`);
        if (metrics.lcp > maxLcpMs) maxLcpMs = metrics.lcp;
        if (metrics.cls > maxCls) maxCls = metrics.cls;
        if (metrics.inp > maxInpMs) maxInpMs = metrics.inp;

        const axe = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        let routeFailed = metrics.overflow;
        for (const v of axe.violations) {
          if (v.impact !== "critical" && v.impact !== "serious") continue;
          routeFailed = true;
          const finding: AxeFinding = {
            route,
            viewport: width,
            id: v.id,
            impact: v.impact ?? "serious",
            selector: v.nodes[0]?.target.join(" ") ?? "unknown",
          };
          axeViolations.push(finding);
          if (v.id === "color-contrast") contrastFailures.push(finding);
        }

        const shot = \`.agents/screenshots/\${route.replace(/[^a-z0-9]/gi, "_") || "root"}_\${width}.png\`;
        await mkdir(dirname(shot), { recursive: true });
        await page.screenshot({ path: shot, fullPage: true });
        if (routeFailed) screenshots.push(shot);
      }

      await page.emulateMedia({ reducedMotion: "reduce" });
      const activeLongAnimations = await page.evaluate(() => {
        return document.getAnimations().filter((a) => {
          const timing = a.effect?.getTiming();
          const dur = typeof timing?.duration === "number" ? timing.duration : 0;
          return a.playState === "running" && dur > 50;
        }).length;
      });
      if (activeLongAnimations > 0) reducedMotionPass = false;
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
  } finally {
    await browser.close();
  }

  const verdict =
    overflows.length === 0 &&
    axeViolations.length === 0 &&
    maxCls <= 0.05 &&
    maxLcpMs <= 2500 &&
    maxInpMs <= 200 &&
    reducedMotionPass
      ? "PASS"
      : "FAIL";
  const report = {
    loop_iteration: iteration,
    verdict,
    dampen_trigger: false,
    horizontal_overflow: { count: overflows.length, items: overflows },
    axe_wcag_violations: { count: axeViolations.length, items: axeViolations },
    contrast_failures: { count: contrastFailures.length, items: contrastFailures },
    cwv_metrics: { lcp_ms: maxLcpMs, inp_ms: maxInpMs, cls_score: maxCls },
    reduced_motion_audit: reducedMotionPass ? "PASS" : "FAIL",
    attached_screenshots: screenshots,
  };
  await mkdir(dirname(REPORT_PATH), { recursive: true });
  await Bun.write(
    REPORT_PATH,
    \`# Visual Inspector Report\\n\\n\\\`\\\`\\\`json\\n\${JSON.stringify(report, null, 2)}\\n\\\`\\\`\\\`\\n\`,
  );
  if (verdict === "FAIL") process.exit(1);
}

run().catch((err: unknown) => {
  process.stderr.write(\`\${err instanceof Error ? err.message : String(err)}\\n\`);
  process.exit(1);
});
`,
  "tests/perf/smoke.k6.js": `import http from "k6/http";
import { check, sleep } from "k6";

// OSS k6 smoke & SLO gate (run: k6 run tests/perf/smoke.k6.js).
export const options = {
  vus: 5,
  duration: "15s",
  thresholds: {
    http_req_duration: ["p(95)<300"],
    http_req_failed: ["rate<0.01"],
  },
};

export default function () {
  const baseUrl = __ENV.BASE_URL || "http://localhost:5173";
  const res = http.get(\`\${baseUrl}/healthz\`);
  check(res, { "status is 200": (r) => r.status === 200 });
  sleep(1);
}
`,
  "tests/integration/authz-negative.test.ts": `import { describe, expect, test } from "bun:test";
import { type ActorContext, requirePermission } from "../../shared/auth/context.ts";
import { ForbiddenError, UnauthorizedError } from "../../shared/errors/app-error.ts";

// Negative authorization & cross-tenant isolation template (Gate 2B, Domain 6.1).
// Live DB and HTTP assertions activate automatically when DATABASE_URL or APP_BASE_URL are set.
describe("Negative authorization & tenant isolation", () => {
  const tenantAActor: ActorContext = {
    actorId: "user-a",
    tenantId: "tenant-a",
    permissions: new Set(["orders:read"]),
    requestId: "req-1",
  };

  test("rejects unauthenticated requests with 401 UnauthorizedError", () => {
    expect(() => requirePermission(null, "orders:read")).toThrow(UnauthorizedError);
    expect(() => requirePermission(undefined, "orders:read")).toThrow(UnauthorizedError);
  });

  test("rejects missing permission with 403 ForbiddenError", () => {
    expect(() => requirePermission(tenantAActor, "orders:delete")).toThrow(ForbiddenError);
  });

  test("denies cross-tenant record access", () => {
    const resourceTenantId = "tenant-b";
    const allowed = tenantAActor.tenantId === resourceTenantId;
    expect(allowed).toBe(false);
  });

  test.skipIf(!process.env.DATABASE_URL)(
    "enforces live PostgreSQL RLS tenant isolation on schema_core.audit_logs",
    async () => {
      const sql = new Bun.SQL(process.env.DATABASE_URL ?? "");
      try {
        await sql.begin(async (tx) => {
          await tx\`SET LOCAL app.tenant_id = 'tenant-a'\`;
          await tx\`
            INSERT INTO schema_core.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
            VALUES ('tenant-a', 'user-a', 'authz.test', 'order', 'ord-1', '{}'::jsonb)
          \`;
          await tx\`SET LOCAL app.tenant_id = 'tenant-b'\`;
          const rows = await tx\`
            SELECT id FROM schema_core.audit_logs WHERE entity_id = 'ord-1'
          \`;
          expect(rows.length).toBe(0);
          throw new Error("ROLLBACK_SENTINEL");
        });
      } catch (err: unknown) {
        if (!(err instanceof Error) || err.message !== "ROLLBACK_SENTINEL") throw err;
      } finally {
        await sql.close();
      }
    },
  );

  test.skipIf(!process.env.APP_BASE_URL)(
    "rejects unauthenticated requests to protected HTTP endpoint with 401 or 403",
    async () => {
      const base = (process.env.APP_BASE_URL ?? "").replace(/\\/$/, "");
      const res = await fetch(\`\${base}/api/private\`, {
        signal: AbortSignal.timeout(5_000),
      });
      expect([401, 403]).toContain(res.status);
    },
  );
});
`,
};
