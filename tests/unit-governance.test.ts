import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runCheck } from "../bin/lib/check.ts";
import {
  checkExemplarsIntegrity,
  checkHarnessVersionDrift,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "../bin/lib/debt.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall, runUpdate } from "../bin/lib/fs-ops.ts";
import { runLearn } from "../bin/lib/learn.ts";
import {
  extractGoExportedSymbols,
  extractGoModuleDeps,
  extractTsExportNames,
  extractTsModuleDeps,
  runMap,
} from "../bin/lib/map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `dev-harness-gov-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("dev-harness L1/L2/L3 governance, debt ratchet, scaffold & doctor tests", () => {
  test("L1 profile installs lean file set, maps Astro pages & passes strict check", async () => {
    const dir = await createTempDir("l1-profile");
    await mkdir(join(dir, "src/pages"), { recursive: true });
    await Bun.write(join(dir, "src/pages/index.astro"), "---\n---\n<h1>Hi</h1>\n");

    await runInstall(dir, "0.4.0", { level: "l1" });
    expect(await Bun.file(join(dir, ".harness/contracts/ARCHITECTURE.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, "lefthook.yml")).text()).toContain("dev-harness#v0.4.0");
    expect(await runCheck(dir, "0.4.0", { arch: true, strict: true })).toBe(0);
    expect(await runMap(dir, { now: new Date("2026-06-01T00:00:00Z") })).toBe(0);

    const mapText = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(mapText).toContain("2026-06-01");
    expect(mapText).toContain("src/pages/index.astro");
  });

  test("Q-06: Gate 2B scaffold creates wrappers, ALS logger, Error.cause, flags & audit SQL", async () => {
    const dir = await createTempDir("gate2b-scaffold");
    await runInstall(dir, "0.4.0");
    expect(await runScaffoldGate2B(dir)).toBe(0);
    expect(await runScaffoldGate2B(dir)).toBe(0);
    expect(await runScaffoldGate2B(dir, { force: true })).toBe(0);

    expect(await Bun.file(join(dir, ".github/dependabot.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "shared/logger/index.ts")).text()).toContain(
      "AsyncLocalStorage",
    );
    expect(await Bun.file(join(dir, "shared/errors/app-error.ts")).text()).toContain(
      "cause?: unknown",
    );
    const wrappers = await Bun.file(join(dir, "shared/errors/wrappers.ts")).text();
    expect(wrappers).toContain("export async function runAction");
    expect(wrappers).toContain("export async function runApiHandler");
    expect(wrappers).toContain("export function guarded");
    expect(await Bun.file(join(dir, "shared/errors/pg-error.ts")).text()).not.toContain(
      "as PgLikeError",
    );
    expect(await runCheck(dir, "0.4.0", { arch: true, strict: true })).toBe(0);
  });

  test("L2 compact module, import type allowance & --modules scope enforcement", async () => {
    const dir = await createTempDir("l2-compact");
    await runInstall(dir, "0.4.0");
    await mkdir(join(dir, "modules/tags"), { recursive: true });
    await mkdir(join(dir, "src/routes/tags"), { recursive: true });
    await Bun.write(join(dir, "modules/tags/index.ts"), "export interface Tag { id: string; }\n");
    await Bun.write(join(dir, "modules/tags/client.ts"), "export const TAG_LIMIT = 10;\n");
    await Bun.write(
      join(dir, "modules/tags/schema.ts"),
      "export const t = { created_at: 1, updated_at: 1 };\n",
    );
    await Bun.write(join(dir, "modules/tags/service.ts"), "// compact\n".repeat(260));
    await Bun.write(
      join(dir, "src/routes/tags/+page.svelte"),
      `<script lang="ts">\nimport type { Tag } from "$modules/tags";\nexport let tag: Tag;\n</script>\n<p>{tag.id}</p>\n`,
    );

    expect(await runCheck(dir, "0.4.0", { arch: true, strict: true })).toBe(0);
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        modules: ["tags"],
        files: ["modules/billing/service.ts"],
        diffText: "",
      }),
    ).toBe(1);
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        modules: ["billing", "invoicing"],
        files: ["modules/billing/index.ts", "modules/invoicing/index.ts"],
        diffText: "+export const split = 1;",
      }),
    ).toBe(0);
  });

  test("L3 Go boundaries, SQLi detection, cycle detection & TS+Go repo map", async () => {
    const dir = await createTempDir("l3-go");
    await runInstall(dir, "0.4.0");
    await mkdir(join(dir, "internal/modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/transport/http"), { recursive: true });
    await mkdir(join(dir, "frontend/src/routes"), { recursive: true });

    await Bun.write(
      join(dir, "internal/modules/billing/facade.go"),
      'package billing\nimport "app/internal/modules/orders"\nfunc GetBill() string { return orders.GetOrder() }\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/facade.go"),
      'package orders\nimport "app/internal/modules/billing"\nfunc GetOrder() string { return billing.GetBill() }\n',
    );
    await Bun.write(
      join(dir, "internal/modules/billing/domain/bad.go"),
      'package domain\nimport (\n\t"os"\n\t"app/internal/modules/billing/infrastructure"\n)\nvar s = os.Getenv("X")\n',
    );
    await Bun.write(
      join(dir, "internal/transport/http/handler.go"),
      'package http\nimport (\n\t"database/sql"\n\t"app/internal/modules/billing/infrastructure"\n)\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/infrastructure/repo.go"),
      'package infrastructure\nimport "fmt"\nfunc Q(id string) string { return fmt.Sprintf("SELECT * FROM o WHERE id=%s", id) }\n',
    );
    await Bun.write(join(dir, "frontend/src/routes/+page.svelte"), "<div>{@html raw}</div>\n");

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain("forbidden DB driver import");
    expect(out).toContain("Circular module dependency: go:billing -> go:orders -> go:billing");
    expect(out).toContain("potential Go SQL injection via fmt.Sprintf");
    expect(out).toContain("unsanitized {@html}");
    expect(await runMap(dir)).toBe(0);
    expect(await Bun.file(join(dir, ".agents/repo_map.md")).text()).toContain("GetBill");
  });

  test("map helpers & route compression for large repositories (> 40 routes)", async () => {
    expect(extractTsExportNames("export function a() {}\nexport { b as c };")).toEqual(["a", "c"]);
    expect(extractTsModuleDeps('import x from "$modules/billing";', "orders")).toEqual(["billing"]);
    expect(extractGoExportedSymbols("func GetOrder() {}\ntype Invoice struct{}")).toEqual([
      "GetOrder",
      "Invoice",
    ]);
    expect(extractGoModuleDeps('"app/internal/modules/billing"', "orders")).toEqual(["billing"]);

    const dir = await createTempDir("map-compress");
    await mkdir(join(dir, "modules/billing"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await Bun.write(
      join(dir, "modules/billing/index.ts"),
      "export function getBill() { return 1; }\n",
    );
    await Bun.write(join(dir, "modules/billing/client.ts"), "export const BillTag = 'b';\n");
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import { getBill } from "$modules/billing";\nexport const getOrder = () => getBill();\n',
    );
    for (let i = 0; i < 45; i += 1) {
      await mkdir(join(dir, `src/routes/mod-${i % 5}/sub-${i}`), { recursive: true });
      await Bun.write(join(dir, `src/routes/mod-${i % 5}/sub-${i}/+page.svelte`), "<p>r</p>\n");
    }
    expect(await runMap(dir, { now: new Date("2026-07-01T00:00:00Z") })).toBe(0);
    const mapOut = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(mapOut).toContain("45 total");
    expect(mapOut).toContain("getBill");
  });

  test("SR-01 & SR-02: zero-downtime SQL, hard ceilings, event versioning & multitenancy", async () => {
    const dir = await createTempDir("sr-boundaries");
    await runInstall(dir, "0.4.0");
    await mkdir(join(dir, "shared/database/migrations"), { recursive: true });
    await mkdir(join(dir, "modules/billing/application"), { recursive: true });
    await mkdir(join(dir, "modules/billing/infrastructure"), { recursive: true });
    await mkdir(join(dir, "shared/events"), { recursive: true });
    await mkdir(join(dir, "shared/utils"), { recursive: true });

    await Bun.write(
      join(dir, "shared/database/migrations/0010_bad.sql"),
      "ALTER TABLE orders RENAME COLUMN a TO b;\nALTER TABLE orders ADD COLUMN tax numeric NOT NULL;\n",
    );
    await Bun.write(
      join(dir, "modules/billing/application/god.ts"),
      `// @ts-ignore quick\n// TODO: fix someday\n${"// pad\n".repeat(660)}`,
    );
    await Bun.write(join(dir, "shared/utils/big.ts"), "// util\n".repeat(310));
    await Bun.write(
      join(dir, "shared/events/order.ts"),
      "export interface OrderCreated { id: string; }\n",
    );
    await Bun.write(
      join(dir, "modules/billing/infrastructure/schema.ts"),
      "export const t = { created_at: 1 };\n",
    );

    const text = (await checkArchitectureBoundaries(dir, { multitenancy: true })).issues.join("\n");
    expect(text).toContain("RENAME COLUMN/TABLE");
    expect(text).toContain("ADD COLUMN ... NOT NULL without DEFAULT");
    expect(text).toContain("@ts-ignore/@ts-nocheck");
    expect(text).toContain("unticketed TODO/FIXME");
    expect(text).toContain("exceeds hard service ceiling (650 LOC)");
    expect(text).toContain("exceeds hard shared/ ceiling (300 LOC)");
    expect(text).toContain("must declare a 'version' field");
    expect(text).toContain("multi-tenant project requires 'tenant_id'");
  });

  test("SR-02 & Q-03: debt ratchet validates schema, blocks regressions & celebrates improvements", async () => {
    const dir = await createTempDir("debt-ratchet");
    await mkdir(join(dir, ".harness"), { recursive: true });

    const snap = await evaluateDebtRatchet(
      dir,
      { archIssues: 5, softWarnings: 2 },
      { snapshotDebt: true, todayIso: "2026-06-01" },
    );
    expect(snap.issues).toEqual([]);

    const regressed = await evaluateDebtRatchet(dir, { archIssues: 6, softWarnings: 3 });
    expect(regressed.issues.length).toBe(2);

    const improved = await evaluateDebtRatchet(dir, { archIssues: 3, softWarnings: 1 });
    expect(improved.issues).toEqual([]);
    expect(improved.message).toContain("Debt reduced below budget");

    await Bun.write(join(dir, ".harness/debt-budget.json"), JSON.stringify({ archIssues: "bad" }));
    const badSchema = await evaluateDebtRatchet(dir, { archIssues: 0, softWarnings: 0 });
    expect(badSchema.issues[0]).toContain("invalid budget schema");

    await Bun.write(join(dir, ".harness/debt-budget.json"), "{not-json");
    const badJson = await evaluateDebtRatchet(dir, { archIssues: 0, softWarnings: 0 });
    expect(badJson.issues[0]).toContain("invalid JSON");
  });

  test("SR-03: EXEMPLARS integrity, sunset dates, invalid flag schema, version drift & freshness", async () => {
    const dir = await createTempDir("anti-rot");
    await runInstall(dir, "0.4.0");

    await Bun.write(
      join(dir, ".harness/memory/EXEMPLARS.md"),
      "---\nname: ex\n---\n| Domain | `modules/deleted/domain/x.ts` | old |\n| Esc | `../outside.ts` | esc |\n",
    );
    const exIssues = await checkExemplarsIntegrity(dir);
    expect(exIssues.join("\n")).toContain("stale golden pointer");
    expect(exIssues.join("\n")).toContain("escapes project root");

    await Bun.write(join(dir, "docs/STACK_ADJUSTMENT.md"), '---\nsunset_date: "2024-01-01"\n---\n');
    await mkdir(join(dir, "shared/flags"), { recursive: true });
    await Bun.write(
      join(dir, "shared/flags/registry.json"),
      JSON.stringify({ flags: [{ name: "old", sunset_date: "2024-06-01" }, { name: "no_date" }] }),
    );
    expect((await checkSunsetDates(dir, "2026-12-23")).length).toBe(3);

    await Bun.write(join(dir, "shared/flags/registry.json"), JSON.stringify({ flags: "bad" }));
    expect((await checkSunsetDates(dir, "2026-12-23")).join("\n")).toContain("invalid schema");

    await Bun.write(
      join(dir, "lefthook.yml"),
      "run: bunx github:alan-vidal/dev-harness#v0.1.0 check\n",
    );
    expect((await checkHarnessVersionDrift(dir, "0.4.0"))[0]).toContain(
      "drifts from installed harness",
    );
    await runUpdate(dir, "0.4.0", "https://example.invalid/repo.git", { forceLocal: true });
    expect(await checkHarnessVersionDrift(dir, "0.4.0")).toEqual([]);
  });

  test("learn: validates schema, prunes promoted lessons & handles missing inbox", async () => {
    const empty = await createTempDir("learn-empty");
    expect(await runLearn(empty)).toBe(1);

    const dir = await createTempDir("learn-full");
    await runInstall(dir, "0.4.0");
    await Bun.write(
      join(dir, ".harness/memory/DECISIONS.md"),
      `---\nname: d\n---\n${"line\n".repeat(420)}`,
    );
    const makeRec = (id: string, status: string, count: number) =>
      JSON.stringify({
        id,
        layer: "ui",
        trigger: "t",
        anti_pattern: "a",
        pattern: "p",
        count,
        status,
        promotion_target: "ast-grep",
      });
    const promoted = Array.from({ length: 12 }, (_, i) => makeRec(`P-${i}`, "promoted", 3));
    const active = makeRec("A-1", "active", 2);
    await Bun.write(
      join(dir, ".harness/memory/lessons.jsonl"),
      `${promoted.join("\n")}\n${active}\n{"id":"broken-schema"}\n`,
    );
    expect((await checkMemoryFreshness(dir, "2026-12-23")).length).toBeGreaterThanOrEqual(2);
    expect(await runLearn(dir, { prune: true })).toBe(0);
    expect(await Bun.file(join(dir, ".harness/memory/lessons.archive.jsonl")).exists()).toBe(true);
    expect(await runLearn(dir, { prune: true })).toBe(0);
  });

  test("doctor: enforces env parity, strict tsconfig/biome, vite-plus XOR & L3 stack checks", async () => {
    const dir = await createTempDir("doctor");
    await runInstall(dir, "0.4.0");
    await Bun.write(join(dir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n');
    expect(await runDoctor(dir, "0.4.0", { strict: true })).toBe(1);

    await Bun.write(join(dir, ".env.example"), "DB_URL=\nSECRET=\n");
    expect(await runDoctor(dir, "0.4.0")).toBe(1);
    await Bun.write(join(dir, ".env"), "DB_URL=local\n");
    expect(await runDoctor(dir, "0.4.0")).toBe(1);
    await Bun.write(join(dir, ".env"), "DB_URL=local\nSECRET=ok\n");

    const state = (await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text())
      .replace('toolchain_profile: "[bun-biome | vite-plus]"', 'toolchain_profile: "vite-plus"')
      .replace('stack_level: "[uninitialized | L1 | L2 | L3]"', 'stack_level: "L3"');
    await Bun.write(join(dir, ".harness/AGENT_STATE.md"), state);
    await Bun.write(join(dir, "biome.json"), "{}\n");
    expect(await runDoctor(dir, "0.4.0")).toBe(1);

    await rm(join(dir, "biome.json"));
    await Bun.write(join(dir, "vite.config.ts"), "export default {};\n");
    expect(await runDoctor(dir, "0.4.0")).toBe(0);
  });
});
