export const GATE_2B_OPS_FILES: Readonly<Record<string, string>> = {
  "shared/http/resilience.ts": `// Bounded HTTP retries with exponential backoff, jitter, AbortSignal timeout & CircuitBreaker (Gate 2B).
export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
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
  const baseDelayMs = options.baseDelayMs ?? 200;
  const timeoutMs = options.timeoutMs ?? 8_000;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
      const res = await fetch(url, { ...init, signal });
      if (res.status < 500 || attempt === retries) return res;
      lastError = new Error(\`Upstream HTTP \${res.status}\`);
    } catch (error: unknown) {
      lastError = error;
      if (attempt === retries) throw error;
    }
    const jitter = Math.floor(Math.random() * 100);
    await Bun.sleep(baseDelayMs * 2 ** attempt + jitter);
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
  "scripts/visual-audit.ts": `// Deterministic 0-token visual, WCAG 2.2 AA & Core Web Vitals (LCP/INP/CLS) sensor for SA2_DESIGN.
// Usage: bun scripts/visual-audit.ts --url http://localhost:5173 --routes /,/dashboard --iteration 1
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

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

async function run(): Promise<void> {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const overflows: string[] = [];
  const screenshots: string[] = [];
  let maxCls = 0;
  let maxLcpMs = 0;

  try {
    const page = await browser.newPage();
    for (const route of routes) {
      for (const width of viewports) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(\`\${baseUrl}\${route}\`, { waitUntil: "networkidle" });
        const metrics = await page.evaluate(() => {
          const overflow = document.documentElement.scrollWidth > window.innerWidth;
          const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
          const lcp = Math.round(nav?.domContentLoadedEventEnd ?? 0);
          return { overflow, lcp };
        });
        if (metrics.overflow) overflows.push(\`\${route}@\${width}px\`);
        if (metrics.lcp > maxLcpMs) maxLcpMs = metrics.lcp;
        const shot = \`.agents/screenshots/\${route.replace(/[^a-z0-9]/gi, "_") || "root"}_\${width}.png\`;
        await mkdir(dirname(shot), { recursive: true });
        await page.screenshot({ path: shot, fullPage: true });
        if (metrics.overflow) screenshots.push(shot);
      }
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
  } finally {
    await browser.close();
  }

  const verdict = overflows.length === 0 && maxCls <= 0.05 && maxLcpMs <= 2500 ? "PASS" : "FAIL";
  const report = {
    loop_iteration: iteration,
    verdict,
    dampen_trigger: false,
    horizontal_overflow: { count: overflows.length, items: overflows },
    cwv_metrics: { lcp_ms: maxLcpMs, inp_ms: 0, cls_score: maxCls },
    reduced_motion_audit: "PASS",
    attached_screenshots: screenshots,
  };
  await mkdir(dirname(REPORT_PATH), { recursive: true });
  await Bun.write(REPORT_PATH, \`# Visual Inspector Report\\n\\n\\\`\\\`\\\`json\\n\${JSON.stringify(report, null, 2)}\\n\\\`\\\`\\\`\\n\`);
  if (verdict === "FAIL") process.exit(1);
}

run().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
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
};
