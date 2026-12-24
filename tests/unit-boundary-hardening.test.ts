import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { checkLessonsInbox, checkTokenBudgets } from "../bin/lib/check-integrity.ts";
import {
  checkExemplarsIntegrity,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "../bin/lib/debt.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runMap } from "../bin/lib/map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

const tempDirs: string[] = [];

async function makeTempProject(prefix: string): Promise<string> {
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

describe("Wave 1 boundary fixes (FR-01, FR-03, FR-08, FR-11)", () => {
  test("FR-01: SA3_DESIGN permits editing .astro pages, layouts, and components", async () => {
    const dir = await makeTempProject("dh-fr01-");
    await runInstall(dir, "1.1.0", { level: "l1", ides: [] });
    const code = await runVerifyDiff(dir, {
      agent: "SA3_DESIGN",
      files: ["src/pages/pricing.astro", "src/layouts/Base.astro", "src/components/Hero.astro"],
      diffText: "",
    });
    expect(code).toBe(0);
  });

  test("FR-03: blocks multi-tenant repository query without tenant_id and unbounded SELECT", async () => {
    const dir = await makeTempProject("dh-fr03-");
    await mkdir(join(dir, "modules/patients/infrastructure"), { recursive: true });
    await Bun.write(
      join(dir, "modules/patients/infrastructure/repository.ts"),
      `export async function listPatients(db: { execute: (q: string) => Promise<unknown> }) {
  return db.execute("SELECT id, full_name FROM schema_patients.patients");
}\n`,
    );
    const bad = await checkArchitectureBoundaries(dir, { multitenancy: true });
    expect(bad.issues.some((i) => i.includes("tenant_id"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("unbounded SQL SELECT"))).toBe(true);

    await Bun.write(
      join(dir, "modules/patients/infrastructure/repository.ts"),
      `export async function listPatients(
  db: { execute: (q: string) => Promise<unknown> },
  tenantId: string,
) {
  return db.execute(\`SELECT id, full_name FROM schema_patients.patients WHERE tenant_id = $1 LIMIT 50\`);
}\n`,
    );
    const good = await checkArchitectureBoundaries(dir, { multitenancy: true });
    expect(good.issues).toEqual([]);
  });

  test("FR-08: debt ratchet snapshots astGrepIssues and blocks only regressions", async () => {
    const dir = await makeTempProject("dh-fr08-");
    await runInstall(dir, "1.1.0", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/legacy/application"), { recursive: true });
    await Bun.write(
      join(dir, "modules/legacy/application/service.ts"),
      "// TODO: legacy debt\nexport function run() { console.log('legacy'); }\n",
    );

    const snapCode = await runCheck(dir, "1.1.0", { arch: true, snapshotDebt: true });
    expect(snapCode).toBe(0);

    const budget = await Bun.file(join(dir, ".harness/debt-budget.json")).json();
    expect(budget.astGrepIssues).toBeGreaterThan(0);

    await Bun.write(
      join(dir, "modules/legacy/application/clean.ts"),
      "export function add(a: number, b: number): number { return a + b; }\n",
    );
    const cleanCode = await runCheck(dir, "1.1.0", { arch: true });
    expect(cleanCode).toBe(0);

    await Bun.write(
      join(dir, "modules/legacy/application/new-debt.ts"),
      "export function leak() { console.log('new violation'); }\n",
    );
    const regressCode = await runCheck(dir, "1.1.0", { arch: true });
    expect(regressCode).toBe(1);
  });

  test("FR-08 unit: evaluateDebtRatchet detects astGrepIssues increase directly", async () => {
    const dir = await makeTempProject("dh-fr08u-");
    await mkdir(join(dir, ".harness"), { recursive: true });
    await evaluateDebtRatchet(
      dir,
      { archIssues: 2, softWarnings: 1, astGrepIssues: 3 },
      { snapshotDebt: true, todayIso: "2026-12-23" },
    );
    const ok = await evaluateDebtRatchet(dir, {
      archIssues: 2,
      softWarnings: 1,
      astGrepIssues: 3,
    });
    expect(ok.issues).toEqual([]);
    const fail = await evaluateDebtRatchet(dir, {
      archIssues: 2,
      softWarnings: 1,
      astGrepIssues: 4,
    });
    expect(fail.issues.some((i) => i.includes("astGrepIssues increased from 3 to 4"))).toBe(true);
  });

  test("FR-11: checkMemoryFreshness inspects append-by-file decisions/*.md and lessons/*.json", async () => {
    const dir = await makeTempProject("dh-fr11-");
    await mkdir(join(dir, ".harness/memory/decisions"), { recursive: true });
    await mkdir(join(dir, ".harness/memory/lessons"), { recursive: true });
    for (let i = 0; i < 52; i += 1) {
      await Bun.write(
        join(dir, `.harness/memory/decisions/ADR-${String(i).padStart(3, "0")}.md`),
        "# ADR\n",
      );
    }
    for (let i = 0; i < 12; i += 1) {
      await Bun.write(
        join(dir, `.harness/memory/lessons/lesson-${i}.json`),
        JSON.stringify({ id: `L-${i}`, status: "promoted" }),
      );
    }
    const warnings = await checkMemoryFreshness(dir, "2026-12-23");
    expect(warnings.some((w) => w.includes(".harness/memory/decisions/"))).toBe(true);
    expect(warnings.some((w) => w.includes(".harness/memory/lessons/"))).toBe(true);
  });
});

describe("Wave 2 scale, ergonomics & high-load TS guards (FR-02, FR-04, FR-05, FR-06, FR-09, FR-10)", () => {
  test("FR-02: L1 install deploys slim cold-start (<= 1000 tokens) and doctor accepts package.json vite-plus", async () => {
    const dir = await makeTempProject("dh-fr02-");
    await runInstall(dir, "1.1.0", { level: "l1", ides: [] });
    const budgets = await checkTokenBudgets(dir);
    expect(budgets.issues).toEqual([]);
    expect(budgets.coldStartTokens).toBeLessThanOrEqual(1000);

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
      JSON.stringify({ name: "l1-site", devDependencies: { "vite-plus": "^0.1.0" } }),
    );
    await Bun.write(join(dir, "vite.config.ts"), "export default {};\n");
    const docCode = await runDoctor(dir, "1.1.0", { strict: true });
    expect(docCode).toBe(0);
  });

  test("FR-04: enforces i18n_enabled: true on .svelte and .astro files", async () => {
    const dir = await makeTempProject("dh-fr04-");
    await mkdir(join(dir, "src/routes/patients"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/patients/+page.svelte"),
      "<h1>Pacientes sin traducir</h1>\n",
    );
    const bad = await checkArchitectureBoundaries(dir, { i18nEnabled: true });
    expect(bad.issues.some((i) => i.includes("hardcoded visible UI text"))).toBe(true);

    await Bun.write(
      join(dir, "src/routes/patients/+page.svelte"),
      "<script lang=\"ts\">const title = 'ok';</script>\n<h1>{title}</h1>\n",
    );
    const good = await checkArchitectureBoundaries(dir, { i18nEnabled: true });
    expect(good.issues).toEqual([]);
  });

  test("FR-05 & FR-10: supports append-by-file exemplars/*.md and shared/flags/registry.d/*.json", async () => {
    const dir = await makeTempProject("dh-fr05-10-");
    await mkdir(join(dir, ".harness/memory/exemplars"), { recursive: true });
    await mkdir(join(dir, "shared/flags/registry.d"), { recursive: true });
    await mkdir(join(dir, "modules/billing"), { recursive: true });
    await Bun.write(join(dir, "modules/billing/index.ts"), "export const ok = true;\n");
    await Bun.write(
      join(dir, ".harness/memory/exemplars/billing.md"),
      "path: modules/billing/index.ts\n",
    );
    await Bun.write(
      join(dir, ".harness/memory/exemplars/broken.md"),
      "path: modules/missing/index.ts\n",
    );
    const exIssues = await checkExemplarsIntegrity(dir);
    expect(exIssues.length).toBe(1);
    expect(exIssues[0]).toContain("modules/missing/index.ts");

    await Bun.write(
      join(dir, "shared/flags/registry.d/checkout-v2.json"),
      JSON.stringify({ name: "checkout_v2", owner: "team-a", sunset_date: "2025-01-01" }),
    );
    const flagIssues = await checkSunsetDates(dir, "2026-12-23");
    expect(flagIssues.some((i) => i.includes("zombie feature flag 'checkout_v2'"))).toBe(true);
  });

  test("FR-06: blocks N+1 loop await, global mutable Map, unbounded Promise.all.map, and unsigned webhooks", async () => {
    const dir = await makeTempProject("dh-fr06-");
    await runInstall(dir, "1.1.0", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/catalog/infrastructure"), { recursive: true });
    await mkdir(join(dir, "src/routes/api/webhooks/stripe"), { recursive: true });
    await Bun.write(
      join(dir, "modules/catalog/infrastructure/loader.ts"),
      `const globalCache = new Map<string, string>();
export async function loadMany(ids: string[], fetchOne: (id: string) => Promise<string>) {
  const out: string[] = [];
  for (const id of ids) {
    out.push(await fetchOne(id));
  }
  const parallel = await Promise.all(ids.map((id) => fetchOne(id)));
  globalCache.set("k", parallel[0] ?? "");
  return out;
}\n`,
    );
    await Bun.write(
      join(dir, "src/routes/api/webhooks/stripe/+server.ts"),
      `export async function POST({ request }: { request: Request }) {
  const body = await request.text();
  return new Response(body);
}\n`,
    );
    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const joined = sg.issues.join("\n");
    expect(joined).toContain("no-n-plus-one-loop-await");
    expect(joined).toContain("no-server-global-mutable-cache");
    expect(joined).toContain("no-unbounded-promise-all-map");

    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.issues.some((i) => i.includes("webhook handler missing HMAC"))).toBe(true);
  });

  test("FR-09: compresses repo_map.md <= 900 tokens at 60 modules and short-circuits non-code --changed", async () => {
    const dir = await makeTempProject("dh-fr09-");
    await runInstall(dir, "1.1.0", { level: "full", ides: [] });
    for (let i = 0; i < 60; i += 1) {
      const slug = `mod_${String(i).padStart(2, "0")}`;
      await mkdir(join(dir, `modules/${slug}`), { recursive: true });
      const dep = i > 0 && i % 10 === 0 ? `import { fn } from "$modules/mod_00";\n` : "";
      await Bun.write(
        join(dir, `modules/${slug}/index.ts`),
        `${dep}export function fn${i}(): number { return ${i}; }\n`,
      );
    }
    await runMap(dir);
    const repoMap = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(Math.ceil(repoMap.length / 4)).toBeLessThanOrEqual(900);
    expect(repoMap).toContain("Compact view active (>40 modules)");

    await runMap(dir, { scope: "mod_00" });
    const scopedMap = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(scopedMap).toContain("fn0");

    const sg = await runAstGrepScan(dir, { strict: true, changedFiles: ["README.md"] });
    expect(sg.status).toBe("pass");
  });
});

describe("Wave 3 Go Level 3 parity & resilience (FR-07)", () => {
  test("FR-07: Go ast-grep rules catch fmt.Println, http.Post, ListenAndServe, unscoped goroutine & SQL concat", async () => {
    const dir = await makeTempProject("dh-fr07-go-");
    await runInstall(dir, "1.1.0", { level: "full", ides: [] });
    await mkdir(join(dir, "internal/modules/ai/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/workers"), { recursive: true });
    await mkdir(join(dir, "cmd/api"), { recursive: true });

    await Bun.write(
      join(dir, "internal/modules/ai/infrastructure/llm.go"),
      `package infrastructure
import ("fmt"; "net/http")
func Ask(prompt string) {
	fmt.Println(prompt)
	_, _ = http.Post("https://llm.local/v1", "application/json", nil)
	_ = fmt.Sprintf("SELECT * FROM prompts WHERE id = %s", prompt)
}
`,
    );
    await Bun.write(
      join(dir, "internal/workers/payout_worker.go"),
      `package workers
func Dispatch() {
	go func() {
		_ = 1
	}()
}
`,
    );
    await Bun.write(
      join(dir, "cmd/api/main.go"),
      `package main
import "net/http"
func main() {
	_ = http.ListenAndServe(":8080", nil)
}
`,
    );

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const out = sg.issues.join("\n");
    expect(out).toContain("go-no-fmt-print");
    expect(out).toContain("go-no-default-http-client");
    expect(out).toContain("go-no-naked-listen-and-serve");
    expect(out).toContain("go-no-unscoped-goroutine");
    expect(out).toContain("go-no-sql-concat");

    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.scannedFiles).toBeGreaterThanOrEqual(3);
  });

  test("FR-07: scaffold --gate2b --level go creates Day-0 Go foundations that pass ast-grep cleanly", async () => {
    const dir = await makeTempProject("dh-fr07-scaf-");
    await runInstall(dir, "1.1.0", { level: "full", ides: [] });
    const code = await runScaffoldGate2B(dir, { level: "go" });
    expect(code).toBe(0);
    expect(await Bun.file(join(dir, "internal/shared/logger/logger.go")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "internal/shared/errors/errors.go")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "internal/shared/http/server.go")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "internal/shared/http/resilience.go")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".golangci.yml")).exists()).toBe(true);

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("pass");
  });

  test("NR-01 & NR-02: checkLessonsInbox enforces canonical learn.ts schema and --snapshot-debt reminds to commit", async () => {
    const dir = await makeTempProject("dh-nr01-02-");
    await mkdir(join(dir, ".harness/memory/lessons"), { recursive: true });
    await Bun.write(
      join(dir, ".harness/memory/lessons/incomplete.json"),
      JSON.stringify({ id: "L-99", count: 1, status: "promoted" }),
    );
    const badIssues = await checkLessonsInbox(dir);
    expect(badIssues.some((i) => i.includes("invalid lesson schema"))).toBe(true);

    await Bun.write(
      join(dir, ".harness/memory/lessons/incomplete.json"),
      JSON.stringify({
        id: "L-99",
        layer: "persistence",
        trigger: "missing-limit",
        anti_pattern: "SELECT without LIMIT",
        pattern: "Add LIMIT",
        count: 2,
        status: "promoted",
        promotion_target: "ast-grep",
      }),
    );
    expect(await checkLessonsInbox(dir)).toEqual([]);

    const snap = await evaluateDebtRatchet(
      dir,
      { archIssues: 1, softWarnings: 0, astGrepIssues: 1 },
      { snapshotDebt: true, todayIso: "2026-12-23" },
    );
    expect(snap.message).toContain("commit .harness/debt-budget.json before running 'verify-diff'");
  });
});
