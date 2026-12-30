import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { checkDecisionsIntegrity } from "../bin/lib/check-integrity.ts";
import { checkSunsetDates } from "../bin/lib/debt.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import {
  checkGate2BFoundations,
  checkGoGate2BFoundations,
  checkSqlDataOwnershipAndIntegrity,
} from "../bin/lib/scan-sql-secrets.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("Stage 1 — Resilience idempotency, complete DAG & shared/ boundary", () => {
  test("fetchWithRetry retries GET/429 and idempotent POST, skips blind POST retries", async () => {
    const dir = await makeTempDir("dh-mod-s1-retry-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });
    const mod = (await import(join(dir, "shared/http/resilience.ts"))) as {
      isRetryableRequest: (init: RequestInit, explicitIdempotent?: boolean) => boolean;
      fetchWithRetry: (
        url: string,
        init?: RequestInit,
        options?: { retries?: number; baseDelayMs?: number; allowPrivateNetwork?: boolean },
      ) => Promise<Response>;
    };

    expect(mod.isRetryableRequest({ method: "GET" })).toBe(true);
    expect(mod.isRetryableRequest({ method: "POST" })).toBe(false);
    expect(mod.isRetryableRequest({ method: "POST", headers: { "Idempotency-Key": "k-1" } })).toBe(
      true,
    );
    expect(mod.isRetryableRequest({ method: "POST" }, true)).toBe(true);

    const originalFetch = globalThis.fetch;
    try {
      let postCalls = 0;
      globalThis.fetch = Object.assign(
        async () => {
          postCalls += 1;
          return new Response("boom", { status: 503 });
        },
        { preconnect: originalFetch.preconnect },
      );
      const postRes = await mod.fetchWithRetry(
        "http://127.0.0.1:9999/orders",
        { method: "POST" },
        { retries: 2, baseDelayMs: 1, allowPrivateNetwork: true },
      );
      expect(postRes.status).toBe(503);
      expect(postCalls).toBe(1);

      let getCalls = 0;
      globalThis.fetch = Object.assign(
        async () => {
          getCalls += 1;
          if (getCalls === 1) {
            return new Response("slow down", { status: 429, headers: { "Retry-After": "0" } });
          }
          return new Response("ok", { status: 200 });
        },
        { preconnect: originalFetch.preconnect },
      );
      const getRes = await mod.fetchWithRetry(
        "http://127.0.0.1:9999/orders",
        { method: "GET" },
        { retries: 2, baseDelayMs: 1, allowPrivateNetwork: true },
      );
      expect(getRes.status).toBe(200);
      expect(getCalls).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("changedFiles still detects TS/Go cycles & blocks relative ../, shared->module, and client relative barrel", async () => {
    const dir = await makeTempDir("dh-mod-s1-dag-");
    await mkdir(join(dir, "modules/alpha"), { recursive: true });
    await mkdir(join(dir, "modules/beta"), { recursive: true });
    await mkdir(join(dir, "shared/utils"), { recursive: true });
    await mkdir(join(dir, "src/routes/demo"), { recursive: true });
    await mkdir(join(dir, "internal/modules/a"), { recursive: true });
    await mkdir(join(dir, "internal/modules/b"), { recursive: true });
    await mkdir(join(dir, "internal/shared/util"), { recursive: true });

    await Bun.write(
      join(dir, "modules/alpha/index.ts"),
      'import { beta } from "../beta";\nexport const alpha = () => beta;\n',
    );
    await Bun.write(
      join(dir, "modules/beta/index.ts"),
      'import { alpha } from "../alpha";\nexport const beta = () => alpha;\n',
    );
    await Bun.write(
      join(dir, "shared/utils/bad.ts"),
      'import { alpha } from "$modules/alpha";\nexport const x = alpha;\n',
    );
    await Bun.write(
      join(dir, "src/routes/demo/+page.svelte"),
      '<script lang="ts">\nimport { alpha } from "../../../modules/alpha/index";\nvoid alpha;\n</script>\n',
    );
    await Bun.write(
      join(dir, "internal/modules/a/facade.go"),
      'package a\nimport "app/internal/modules/b"\nfunc A() { _ = b.B }\n',
    );
    await Bun.write(
      join(dir, "internal/modules/b/facade.go"),
      'package b\nimport "app/internal/modules/a"\nfunc B() { _ = a.A }\n',
    );
    await Bun.write(
      join(dir, "internal/shared/util/bad.go"),
      'package util\nimport "app/internal/modules/a"\nvar _ = a.A\n',
    );

    const res = await checkArchitectureBoundaries(dir, {
      changedFiles: new Set([
        "modules/alpha/index.ts",
        "shared/utils/bad.ts",
        "src/routes/demo/+page.svelte",
        "internal/modules/a/facade.go",
        "internal/shared/util/bad.go",
      ]),
    });
    const out = res.issues.join("\n");
    expect(out).toContain("Circular module dependency: alpha -> beta -> alpha");
    expect(out).toContain("shared layer must not import business module 'alpha'");
    expect(out).toContain("not relative server barrel");
    expect(out).toContain("Circular module dependency: go:a -> go:b -> go:a");
    expect(out).toContain("internal/shared/ must not import business module 'a'");
  });
});

describe("Stage 2 — Gate 2B observability/errors/cache/events, LOC ceilings, ADRs & CI/lefthook", () => {
  test("TS and Go Gate 2B scaffolds pass strict check, ast-grep & foundation validators", async () => {
    const tsDir = await makeTempDir("dh-mod-s2-ts-");
    await runInstall(tsDir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(tsDir, { level: "ts" });
    expect(await checkGate2BFoundations(tsDir)).toEqual([]);
    expect(await Bun.file(join(tsDir, "shared/logger/index.ts")).text()).toContain("module?:");
    expect(await Bun.file(join(tsDir, "shared/logger/index.ts")).text()).toContain("child:");
    expect(await Bun.file(join(tsDir, "shared/observability/telemetry.ts")).text()).toContain(
      "recordDurationMs",
    );
    expect(await Bun.file(join(tsDir, "shared/errors/pg-error.ts")).text()).toContain("23P01");
    expect(await Bun.file(join(tsDir, "src/hooks.server.ts")).text()).toContain("durationMs");
    expect(await Bun.file(join(tsDir, "shared/events/bus.ts")).exists()).toBe(true);
    expect(await Bun.file(join(tsDir, "shared/cache/port.ts")).exists()).toBe(true);
    expect(await runCheck(tsDir, "1.5.2", { arch: true, strict: true })).toBe(0);

    const goDir = await makeTempDir("dh-mod-s2-go-");
    await runInstall(goDir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(goDir, { level: "go" });
    expect(await checkGoGate2BFoundations(goDir)).toEqual([]);
    expect(await Bun.file(join(goDir, "internal/shared/http/resilience.go")).text()).toContain(
      "isIdempotentRequest",
    );
    expect(
      await Bun.file(join(goDir, "internal/shared/observability/telemetry.go")).text(),
    ).toContain("RequestLoggingMiddleware");
    expect(await Bun.file(join(goDir, "internal/shared/errors/errors.go")).text()).toContain(
      "WriteHTTPError",
    );
    expect(await Bun.file(join(goDir, "internal/shared/events/bus.go")).exists()).toBe(true);
    expect(await Bun.file(join(goDir, "internal/shared/cache/port.go")).exists()).toBe(true);
    expect((await runAstGrepScan(goDir, { strict: true })).status).toBe("pass");
  });

  test("LOC ceilings enforce domain/infra/compact hard limits and ADR checks enforce sunset & structure", async () => {
    const dir = await makeTempDir("dh-mod-s2-loc-adr-");
    await mkdir(join(dir, "modules/big/domain"), { recursive: true });
    await mkdir(join(dir, "modules/big/infrastructure"), { recursive: true });
    await mkdir(join(dir, "modules/compact"), { recursive: true });
    await mkdir(join(dir, ".harness/memory/decisions"), { recursive: true });

    const lines660 = "// pad\n".repeat(660);
    await Bun.write(join(dir, "modules/big/domain/model.ts"), lines660);
    await Bun.write(join(dir, "modules/big/infrastructure/repository.ts"), lines660);
    await Bun.write(join(dir, "modules/compact/service.ts"), "// pad\n".repeat(360));

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain("exceeds hard domain ceiling (650 LOC)");
    expect(out).toContain("exceeds hard infrastructure ceiling (650 LOC)");
    expect(out).toContain("exceeds hard compact module ceiling (350 LOC)");

    await Bun.write(
      join(dir, ".harness/memory/decisions/ADR-20260101-inc-99.md"),
      "# Incident Post-Mortem\n- **Date:** 2026-01-01\n- sunset_date: 2026-01-04\n",
    );
    const sunset = await checkSunsetDates(dir, "2026-12-30");
    expect(sunset.some((s) => s.includes("ADR-20260101-inc-99.md"))).toBe(true);
    const adrIssues = await checkDecisionsIntegrity(dir);
    expect(adrIssues[0]).toContain("Status");
    expect(adrIssues[0]).toContain("Decision");

    await Bun.write(
      join(dir, ".harness/memory/decisions/ADR-20260101-ok.md"),
      "# Ok\n- **Date:** 2026-01-01\n- **Status:** Accepted\n- **Decision:** Use Outbox\n- **Trade-offs:** Eventual consistency\n",
    );
    const updated = await checkDecisionsIntegrity(dir);
    expect(updated.some((i) => i.includes("ADR-20260101-ok.md"))).toBe(false);
  });

  test("CI and lefthook templates include svelte-check, astro check, L3 migrations, module integration & vite-plus", async () => {
    const ci = await Bun.file(join(import.meta.dir, "../template/.github/workflows/ci.yml")).text();
    expect(ci).toContain("svelte-check");
    expect(ci).toContain("astro check");
    expect(ci).toContain("internal/shared/database/migrations/*.sql");
    expect(ci).toContain("modules/*/tests/integration");

    const lh = await Bun.file(join(import.meta.dir, "../template/lefthook.yml")).text();
    expect(lh).toContain("vite-plus");
    expect(lh).toContain('"vp", "lint"');
  });
});

describe("Stage 3 — Data ownership, module topology, domain purity & application DI", () => {
  test("blocks mismatched pgSchema, cross-schema SQL/sqlc/FKs, missing PK & allows schema_core.audit_logs", async () => {
    const dir = await makeTempDir("dh-mod-s3-data-");
    await mkdir(join(dir, "modules/billing/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/modules/billing/infrastructure"), { recursive: true });
    await mkdir(join(dir, "shared/database/migrations"), { recursive: true });

    await Bun.write(
      join(dir, "modules/billing/infrastructure/schema.ts"),
      'export const bad = pgSchema("schema_orders");\n',
    );
    await Bun.write(
      join(dir, "modules/billing/infrastructure/repository.ts"),
      `export const q = (db: { execute: (s: string) => Promise<unknown> }) => {
  void db.execute("INSERT INTO schema_core.audit_logs (id) VALUES (1)");
  return db.execute("UPDATE schema_orders.orders SET status = 'paid' WHERE id = 1");
};\n`,
    );
    await Bun.write(
      join(dir, "internal/modules/billing/infrastructure/queries.sql"),
      "SELECT id FROM schema_orders.orders LIMIT 10;\n",
    );
    await Bun.write(
      join(dir, "shared/database/migrations/0002_bad.sql"),
      `CREATE TABLE schema_billing.invoices (
  id uuid,
  order_id uuid REFERENCES schema_orders.orders(id)
);
CREATE INDEX idx_inv_order ON schema_billing.invoices (order_id);\n`,
    );

    const directFindings = checkSqlDataOwnershipAndIntegrity(
      "ALTER TABLE schema_billing.invoices ADD CONSTRAINT fk_x FOREIGN KEY (order_id) REFERENCES schema_orders.orders(id);",
    );
    expect(directFindings[0]).toContain("cross-module FOREIGN KEY");

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain("does not match owning module 'schema_billing'");
    expect(out).toContain("forbidden cross-module SQL access to 'schema_orders.orders'");
    expect(out).not.toContain("schema_core.audit_logs");
    expect(out).toContain("queries.sql: forbidden cross-module SQL access");
    expect(out).toContain("cross-module FOREIGN KEY from 'schema_billing' to 'schema_orders'");
    expect(out).toContain("missing PRIMARY KEY constraint");
    // Data ownership & PK checks live in architectural issues, never securityIssues.
    expect(arch.securityIssues.join("\n")).not.toContain("missing PRIMARY KEY");
  });

  test("enforces module topology, domain purity, application DI, contracts/facade purity & cache confinement", async () => {
    const dir = await makeTempDir("dh-mod-s3-layers-");
    await mkdir(join(dir, "modules/orders/domain"), { recursive: true });
    await mkdir(join(dir, "modules/orders/application"), { recursive: true });
    await mkdir(join(dir, "modules/orders/contracts"), { recursive: true });
    await mkdir(join(dir, "modules/orders/utils"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders/application"), { recursive: true });

    await Bun.write(join(dir, "modules/orders/helpers.ts"), "export const h = 1;\n");
    await Bun.write(join(dir, "modules/orders/utils/x.ts"), "export const x = 1;\n");
    await Bun.write(
      join(dir, "modules/orders/domain/model.ts"),
      'import { writable } from "svelte/store";\nimport { svc } from "../application/svc";\nexport const run = () => fetch("https://x.test", { signal: AbortSignal.timeout(100) });\nvoid writable; void svc;\n',
    );
    await Bun.write(
      join(dir, "modules/orders/application/svc.ts"),
      'import { eq } from "drizzle-orm";\nimport Redis from "ioredis";\nexport const bad = [eq, Redis];\n',
    );
    await Bun.write(
      join(dir, "modules/orders/contracts/dto.ts"),
      'import { repo } from "../infrastructure/repo";\nexport const bad = repo;\n',
    );
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import type { PgTable } from "drizzle-orm/pg-core";\nexport type Bad = PgTable;\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/application/svc.go"),
      'package application\nimport (\n\t"database/sql"\n\t"github.com/redis/go-redis/v9"\n)\nvar _ = sql.ErrNoRows\nvar _ = redis.Nil\n',
    );

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain("unmapped module path 'helpers.ts'");
    expect(out).toContain("unmapped module path 'utils'");
    expect(out).toContain("domain layer must not import infrastructure/ORM/src/framework");
    expect(out).toContain("domain layer must not perform direct I/O");
    expect(out).toContain("application layer must not import ORM/DB client directly");
    expect(out).toContain("cache client must be isolated inside shared/cache/");
    expect(out).toContain("contracts layer must stay pure");
    expect(out).toContain("public module facade must not import or leak ORM types");
    expect(out).toContain("Go application layer must not import DB drivers directly");
    expect(out).toContain("cache client must be isolated inside internal/shared/cache/");
  });
});

describe("Stage 4 — Multi-doc AST rules, vite-plus doctor advisory & harness_map budget", () => {
  test("ast-grep enforces cache TTL, Go Keys(*), fetchWithRetry in tx, domain Error/IO & Go raw env", async () => {
    const dir = await makeTempDir("dh-mod-s4-ast-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/orders/domain"), { recursive: true });
    await mkdir(join(dir, "modules/orders/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders/infrastructure"), { recursive: true });

    await Bun.write(
      join(dir, "modules/orders/domain/rule.ts"),
      'export function check() { if (false) fetch("https://x.test", { signal: AbortSignal.timeout(100) }); throw new Error("raw"); }\n',
    );
    await Bun.write(
      join(dir, "modules/orders/infrastructure/repo.ts"),
      `export async function save(db: { transaction: (fn: () => Promise<void>) => Promise<void> }, cacheClient: { set: (k: string, v: string) => Promise<void> }) {
  await cacheClient.set("k", "v");
  await db.transaction(async () => {
    await fetchWithRetry("https://x.test");
  });
}\n`,
    );
    await Bun.write(
      join(dir, "internal/modules/orders/infrastructure/cache.go"),
      `package infrastructure
import "os"
func Bad(rdb interface{ Keys(string) []string }) {
	_ = os.Getenv("FOO")
	_ = rdb.Keys("orders:*")
}
`,
    );

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const out = sg.issues.join("\n");
    expect(out).toContain("no-cache-set-without-ttl");
    expect(out).toContain("go-no-cache-keys-wildcard");
    expect(out).toContain("no-fetch-retry-in-db-transaction");
    expect(out).toContain("no-raw-error-in-domain");
    expect(out).toContain("no-io-in-domain");
    expect(out).toContain("go-no-raw-env");

    const hMap = await generateHarnessMap(dir);
    expect(hMap.tokens).toBeLessThanOrEqual(700);
  });

  test("doctor warns when vite-plus lint config omits complexity/no-explicit-any", async () => {
    const dir = await makeTempDir("dh-mod-s4-vp-");
    await runInstall(dir, "1.5.2", { level: "l1", ides: [] });
    const statePath = join(dir, ".harness/AGENT_STATE.md");
    await Bun.write(
      statePath,
      (await Bun.file(statePath).text()).replace(
        'toolchain_profile: "[bun-biome | vite-plus]"',
        'toolchain_profile: "vite-plus"',
      ),
    );
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ name: "vp-app", devDependencies: { "vite-plus": "^0.1.0" } }),
    );
    await Bun.write(join(dir, "vite.config.ts"), "export default { lint: { rules: {} } };\n");
    expect(await runDoctor(dir, "1.5.2")).toBe(0);
  });
});
