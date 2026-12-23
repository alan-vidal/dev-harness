import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkArchitectureBoundaries,
  detectModuleCycles,
  extractGoImports,
  extractTsImports,
  hasUnsanitizedSvelteHtml,
} from "../bin/lib/arch-scan.ts";
import { resolveAstGrepBinary, runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { extractFrontmatterReferences, runCheck } from "../bin/lib/check.ts";
import {
  checkExemplarsIntegrity,
  checkHarnessVersionDrift,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "../bin/lib/debt.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import {
  ensureMandatoryGitignoreEntries,
  evaluateGitignoreDirectoryStatus,
  isValidPinnedRef,
  pickHighestSemverTag,
  runInstall,
  runUpdate,
} from "../bin/lib/fs-ops.ts";
import { runLearn } from "../bin/lib/learn.ts";
import { readManifest } from "../bin/lib/manifest.ts";
import {
  extractGoExportedSymbols,
  extractGoModuleDeps,
  extractTsExportNames,
  extractTsModuleDeps,
  runMap,
} from "../bin/lib/map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { extractPromptWriteLists, runVerifyDiff } from "../bin/lib/verify-diff.ts";

const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `dev-harness-unit-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("dev-harness in-process unit & security verification", () => {
  test("EC-01: pinned ref validation rejects floating branches and selects highest SemVer", async () => {
    expect(isValidPinnedRef("v1.2.3")).toBe(true);
    expect(isValidPinnedRef("v0.2.0-beta.1")).toBe(true);
    expect(isValidPinnedRef("11d5960a326750d5838078e36cf38b85af677262")).toBe(true);
    expect(isValidPinnedRef("main")).toBe(false);
    expect(isValidPinnedRef("refactor")).toBe(false);
    expect(pickHighestSemverTag(["v0.1.0", "v1.0.0-rc.1", "v1.0.0", "v0.9.5"])).toBe("v1.0.0");
    expect(pickHighestSemverTag([])).toBeNull();

    const dir = await createTempDir("pinned-ref");
    await runInstall(dir, "0.1.0");
    await expect(
      runUpdate(dir, "0.1.0", "https://example.invalid/repo.git", {
        forceLocal: false,
        ref: "main",
      }),
    ).rejects.toThrow("never a floating branch");
  });

  test("EC-02: real ast-grep binary resolves without /usr/bin/sg collision and catches TS + Svelte issues", async () => {
    const dir = await createTempDir("ast-grep-real");
    await runInstall(dir, "0.1.0");

    const bin = await resolveAstGrepBinary(dir);
    expect(bin).not.toBeNull();

    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "modules/users/application"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/Page.svelte"),
      `<script lang="ts">\nimport { getUser } from "$modules/users";\n</script>\n<div>{@html unsanitized}</div>\n<div>{@html sanitizeHtml(ok)}</div>\n`,
    );
    await Bun.write(
      join(dir, "modules/users/application/service.ts"),
      `export const k = Bun.env.SECRET;\ntry { console.log(k); } catch {}\n`,
    );

    const res = await runAstGrepScan(dir, true);
    expect(res.status).toBe("fail");
    expect(res.issues.join("\n")).toContain("no-unsafe-html");
    expect(res.issues.join("\n")).toContain("no-svelte-server-barrel-markup");
    expect(res.issues.join("\n")).toContain("no-raw-process-env");
    expect(res.issues.join("\n")).toContain("no-empty-catch");
  });

  test("EC-03: blocks all 6 adversarial bypasses (dynamic import, Bun.env, {@html}, test/fixture secrets, role===admin, missing .gitignore)", async () => {
    const dir = await createTempDir("adversarial");
    await runInstall(dir, "0.1.0");
    await rm(join(dir, ".gitignore"));

    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "modules/auth/domain"), { recursive: true });
    await mkdir(join(dir, "modules/users/infrastructure"), { recursive: true });
    await mkdir(join(dir, "fixtures"), { recursive: true });

    await Bun.write(
      join(dir, "src/routes/+server.ts"),
      `const orm = await import("drizzle-orm");\nconst deep = await import("$modules/users/infrastructure/repo");\nexport const GET = () => ({ orm, deep });\n`,
    );
    await Bun.write(
      join(dir, "modules/auth/domain/token.ts"),
      `export const s = Bun.env.JWT_SECRET || "hardcoded-fallback";\n`,
    );
    await Bun.write(
      join(dir, "src/routes/+page.svelte"),
      `<div>{@html attackerPayload /* TODO: sanitize */}</div>\n`,
    );
    const syntheticApiKey = `${"sk"}-1234567890abcdefghijklmnop`;
    const syntheticPgUri = `${"postgres"}://admin:supersecret@prod.db:5432/app`;
    await Bun.write(
      join(dir, "modules/users/infrastructure/repo.test.ts"),
      `const key = "${syntheticApiKey}";\n`,
    );
    await Bun.write(join(dir, "fixtures/creds.ts"), `export const db = "${syntheticPgUri}";\n`);
    await Bun.write(
      join(dir, "modules/users/infrastructure/repo.ts"),
      `export const check = (role: string, q: string) => { if (role === "admin") return db.execute("SELECT * FROM users WHERE id = " + q); };\n`,
    );

    const arch = await checkArchitectureBoundaries(dir);
    const joined = arch.issues.join("\n");
    expect(joined).toContain("forbidden ORM import in src/");
    expect(joined).toContain("forbidden deep import into module 'users/infrastructure'");
    expect(joined).toContain("domain layer must not access process.env/Bun.env directly");
    expect(joined).toContain("hardcoded secret fallback detected");
    expect(joined).toContain("unsanitized {@html} detected");
    expect(joined).toContain("potential literal OpenAI/API key detected");
    expect(joined).toContain("potential literal Postgres credential URI detected");
    expect(joined).toContain("hardcoded role check detected");
    expect(joined).toContain("interpolated template inside sql.raw() detected");

    const exitCode = await runCheck(dir, "0.1.0", { arch: true, strict: true });
    expect(exitCode).toBe(1);
  });

  test("EC-05: install deploys shift-left files, merges existing .gitignore, and update preserves them", async () => {
    const dir = await createTempDir("shift-left-install");
    await Bun.write(join(dir, ".gitignore"), "custom-output/\n");
    await runInstall(dir, "0.1.0");

    const gi = await Bun.file(join(dir, ".gitignore")).text();
    expect(gi).toContain("custom-output/");
    expect(evaluateGitignoreDirectoryStatus(gi, ".agents")).toBe(true);
    expect(evaluateGitignoreDirectoryStatus(gi, "docs/raw/private")).toBe(true);
    expect(evaluateGitignoreDirectoryStatus(gi, ".env")).toBe(true);
    expect(await ensureMandatoryGitignoreEntries(dir)).toBe(false);

    await Bun.write(join(dir, "lefthook.yml"), "# custom project hooks\n");
    await runUpdate(dir, "0.1.0", "https://example.invalid/repo.git", { forceLocal: true });
    expect(await Bun.file(join(dir, "lefthook.yml")).text()).toBe("# custom project hooks\n");
    expect(await runCheck(dir, "0.1.0", { arch: true, strict: true })).toBe(0);
  });

  test("EC-06: verify-diff enforces sub-agent write_permissions and blocks destructive SQL & auth edits", async () => {
    const dir = await createTempDir("verify-diff");
    await runInstall(dir, "0.1.0");

    // SA3_DESIGN allowed on .svelte UI, forbidden on server routes
    expect(
      await runVerifyDiff(dir, {
        agent: "SA3_DESIGN",
        files: ["src/routes/dashboard/+page.svelte"],
        diffText: "+<section>Clean</section>",
      }),
    ).toBe(0);

    expect(
      await runVerifyDiff(dir, {
        agent: "SA3_DESIGN",
        files: ["src/routes/dashboard/+page.server.ts"],
        diffText: "+export const load = () => ({});",
      }),
    ).toBe(1);

    // SA_BUILDER blocked on destructive SQL or sensitive auth foundations without --approved-escalation
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["modules/orders/infrastructure/migration.sql"],
        diffText: "+DROP TABLE schema_orders.orders;",
      }),
    ).toBe(1);

    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["shared/auth/context.ts"],
        diffText: "+export const x = 1;",
      }),
    ).toBe(1);

    // Approved escalation allows explicit human-approved sensitive edit
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["shared/auth/context.ts"],
        diffText: "+export const x = 1;",
        approvedEscalation: true,
      }),
    ).toBe(0);
  });

  test("covers deterministic helpers, doctor --strict, map, learn, and lessons.jsonl validation", async () => {
    const manifest = await readManifest();
    expect(manifest.version.length).toBeGreaterThan(0);

    expect(
      extractTsImports('import a from "x";\nimport "y";\nconst z = await import("z");'),
    ).toEqual(["x", "y", "z"]);
    expect(extractGoImports('import "fmt"\nimport (\n  "os"\n)')).toEqual(["fmt", "os"]);
    expect(hasUnsanitizedSvelteHtml("{@html sanitizeHtml(a)}")).toBe(false);
    expect(hasUnsanitizedSvelteHtml("{@html unsanitized}")).toBe(true);
    expect(extractTsExportNames("export function a() {}\nexport { b as c };")).toEqual(["a", "c"]);
    expect(extractTsModuleDeps('import x from "$modules/billing";', "orders")).toEqual(["billing"]);
    expect(extractGoExportedSymbols("func GetOrder() {}\ntype Invoice struct{}")).toEqual([
      "GetOrder",
      "Invoice",
    ]);
    expect(extractGoModuleDeps('"app/internal/modules/billing"', "orders")).toEqual(["billing"]);

    const graph = new Map<string, Set<string>>([
      ["b", new Set(["a"])],
      ["a", new Set(["b"])],
    ]);
    expect(detectModuleCycles(graph)).toEqual(["Circular module dependency: a -> b -> a"]);

    const fm = extractFrontmatterReferences("---\norchestrator: ./.harness/AGENT.md\n---\n# Hi");
    expect(fm.hasFrontmatter).toBe(true);
    expect(fm.references[0]?.rawPath).toBe("./.harness/AGENT.md");

    const lists = extractPromptWriteLists(
      "---\nwrite_permissions:\n  - ./src/**\nforbidden_writes:\n  - ./.harness/**\n---\n",
    );
    expect(lists.writePermissions).toEqual(["./src/**"]);
    expect(lists.forbiddenWrites).toEqual(["./.harness/**"]);

    const dir = await createTempDir("strict-doctor-learn");
    await runInstall(dir, "0.1.0");
    await Bun.write(join(dir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n');
    expect(await runDoctor(dir, "0.1.0", { strict: true })).toBe(1);

    await Bun.write(join(dir, ".harness/memory/lessons.jsonl"), "{broken-json\n");
    expect(await runCheck(dir, "0.1.0", { arch: false })).toBe(1);
    expect(await runLearn(dir)).toBe(0);
    expect(await runMap(dir)).toBe(0);
  });

  test("covers Go L3 boundaries, TS+Go repo map, doctor env parity/vite-plus, and learn promotions in-process", async () => {
    const dir = await createTempDir("full-coverage");
    await runInstall(dir, "0.1.0");

    // TS + Go modules for runMap & checkArchitectureBoundaries
    await mkdir(join(dir, "modules/billing/application"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await mkdir(join(dir, "internal/modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders"), { recursive: true });
    await mkdir(join(dir, "internal/transport/http"), { recursive: true });
    await mkdir(join(dir, "src/routes"), { recursive: true });

    await Bun.write(
      join(dir, "modules/billing/index.ts"),
      "export function getBill() { return 1; }\n",
    );
    await Bun.write(join(dir, "modules/billing/client.ts"), "export const BillTag = 'bill';\n");
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import { getBill } from "$modules/billing";\nexport const getOrder = () => getBill();\n',
    );
    await Bun.write(join(dir, "src/routes/+page.server.ts"), "export const load = () => ({});\n");
    await Bun.write(
      join(dir, "internal/modules/billing/facade.go"),
      'package billing\n\nimport "app/internal/modules/orders"\n\nfunc GetBill() string { return orders.GetOrder() }\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/facade.go"),
      'package orders\n\nimport "app/internal/modules/billing"\n\nfunc GetOrder() string { return billing.GetBill() }\n',
    );
    await Bun.write(
      join(dir, "internal/modules/billing/domain/bad.go"),
      'package domain\n\nimport (\n\t"os"\n\t"app/internal/modules/billing/infrastructure"\n)\n\nvar s = os.Getenv("X")\n',
    );
    await Bun.write(
      join(dir, "internal/transport/http/handler.go"),
      'package http\n\nimport (\n\t"database/sql"\n\t"app/internal/modules/billing/infrastructure"\n)\n',
    );

    expect(await runMap(dir)).toBe(0);
    const repoMap = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(repoMap).toContain("getBill");
    expect(repoMap).toContain("GetBill");

    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.issues.join("\n")).toContain("forbidden DB driver import");
    expect(arch.issues.join("\n")).toContain(
      "Circular module dependency: go:billing -> go:orders -> go:billing",
    );

    // Doctor env parity + vite-plus XOR
    await Bun.write(join(dir, ".env.example"), "DB_URL=\nSECRET=\n");
    expect(await runDoctor(dir, "0.1.0")).toBe(1);
    await Bun.write(join(dir, ".env"), "DB_URL=local\n");
    expect(await runDoctor(dir, "0.1.0")).toBe(1);
    await Bun.write(join(dir, ".env"), "DB_URL=local\nSECRET=ok\n");
    const state = (await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text()).replace(
      'toolchain_profile: "[bun-biome | vite-plus]"',
      'toolchain_profile: "vite-plus"',
    );
    await Bun.write(join(dir, ".harness/AGENT_STATE.md"), state);
    await Bun.write(join(dir, "biome.json"), "{}\n");
    expect(await runDoctor(dir, "0.1.0")).toBe(1);
    await rm(join(dir, "biome.json"));
    await Bun.write(join(dir, "vite.config.ts"), "export default {};\n");
    expect(await runDoctor(dir, "0.1.0")).toBe(0);

    // Learn promotion candidates + oversized scoped rule warning
    await Bun.write(
      join(dir, ".harness/memory/lessons.jsonl"),
      `${JSON.stringify({ id: "L-1", layer: "domain", trigger: "t", anti_pattern: "a", pattern: "p", count: 2, status: "active", promotion_target: "ast-grep" })}\n${JSON.stringify({ id: "L-2", layer: "ui", trigger: "t", anti_pattern: "a", pattern: "p", count: 1, status: "active", promotion_target: "scoped-rule" })}\n`,
    );
    await Bun.write(
      join(dir, ".harness/memory/rules/ui.md"),
      `---\nname: ui\n---\n${"- rule\n".repeat(55)}`,
    );
    expect(await runLearn(dir)).toBe(0);
    expect(await runCheck(dir, "0.1.0", { arch: false })).toBe(1);
  });

  test("Blocks A-C: L1 profile, Astro map, Gate 2B scaffold, Compact Module, import type, L3 frontend/Go SQLi, --module, and upgrade cleanup", async () => {
    const l1Dir = await createTempDir("l1-profile");
    await mkdir(join(l1Dir, "src/pages"), { recursive: true });
    await Bun.write(join(l1Dir, "src/pages/index.astro"), "---\n---\n<h1>Hi</h1>\n");
    await runInstall(l1Dir, "0.2.0", { level: "l1" });
    expect(await Bun.file(join(l1Dir, ".harness/contracts/ARCHITECTURE.md")).exists()).toBe(false);
    expect(await Bun.file(join(l1Dir, "lefthook.yml")).text()).toContain("dev-harness#v0.2.0");
    expect(await runCheck(l1Dir, "0.2.0", { arch: true, strict: true })).toBe(0);
    expect(await runMap(l1Dir)).toBe(0);
    expect(await Bun.file(join(l1Dir, ".agents/repo_map.md")).text()).toContain(
      "src/pages/index.astro",
    );

    const l2Dir = await createTempDir("l2-scaffold");
    await runInstall(l2Dir, "0.2.0");
    expect(await runScaffoldGate2B(l2Dir)).toBe(0);
    expect(await runScaffoldGate2B(l2Dir)).toBe(0);
    await mkdir(join(l2Dir, "modules/tags"), { recursive: true });
    await mkdir(join(l2Dir, "src/routes/tags"), { recursive: true });
    await Bun.write(join(l2Dir, "modules/tags/index.ts"), "export interface Tag { id: string; }\n");
    await Bun.write(join(l2Dir, "modules/tags/client.ts"), "export const TAG_LIMIT = 10;\n");
    await Bun.write(
      join(l2Dir, "modules/tags/schema.ts"),
      "export const tags = { created_at: 1, updated_at: 1 };\n",
    );
    await Bun.write(join(l2Dir, "modules/tags/service.ts"), "// compact\n".repeat(260));
    await Bun.write(
      join(l2Dir, "src/routes/tags/+page.svelte"),
      `<script lang="ts">\nimport type { Tag } from "$modules/tags";\nexport let tag: Tag;\n</script>\n<p>{tag.id}</p>\n`,
    );
    expect(await runCheck(l2Dir, "0.2.0", { arch: true, strict: true })).toBe(0);

    expect(
      await runVerifyDiff(l2Dir, {
        agent: "SA_BUILDER",
        modules: ["tags"],
        files: ["modules/billing/service.ts"],
        diffText: "",
      }),
    ).toBe(1);
    expect(
      await runVerifyDiff(l2Dir, {
        agent: "SA_BUILDER",
        modules: ["tags"],
        files: ["modules/tags/service.ts", "package.json", "drizzle.config.ts"],
        diffText: "",
      }),
    ).toBe(0);

    const l3Dir = await createTempDir("l3-full");
    await runInstall(l3Dir, "0.2.0");
    await mkdir(join(l3Dir, "frontend/src/routes"), { recursive: true });
    await mkdir(join(l3Dir, "cmd/api"), { recursive: true });
    await mkdir(join(l3Dir, "internal/modules/orders/infrastructure"), { recursive: true });
    const fakeKey = `${"sk"}-9876543210abcdefghijklmnop`;
    await Bun.write(join(l3Dir, "frontend/src/routes/+page.svelte"), "<div>{@html raw}</div>\n");
    await Bun.write(join(l3Dir, "cmd/api/main.go"), `package main\nconst k = "${fakeKey}"\n`);
    await Bun.write(
      join(l3Dir, "internal/modules/orders/infrastructure/repo.go"),
      `package infrastructure\nimport "fmt"\nfunc Q(id string) string { return fmt.Sprintf("SELECT * FROM orders WHERE id = %s", id) }\n`,
    );
    const l3Arch = await checkArchitectureBoundaries(l3Dir);
    expect(l3Arch.issues.join("\n")).toContain("unsanitized {@html}");
    expect(l3Arch.issues.join("\n")).toContain("potential literal OpenAI/API key");
    expect(l3Arch.issues.join("\n")).toContain("potential Go SQL injection via fmt.Sprintf");
    expect(
      await runVerifyDiff(l3Dir, {
        agent: "SA3_DESIGN",
        files: ["frontend/src/routes/+page.svelte"],
        diffText: "",
      }),
    ).toBe(0);

    const upDir = await createTempDir("upgrade-v01");
    await runInstall(upDir, "0.2.0");
    await Bun.write(join(upDir, ".harness/rules/sgconfig.yml"), "ruleDirs:\n  - .\n");
    await runUpdate(upDir, "0.2.0", "https://example.invalid/repo.git", { forceLocal: true });
    expect(await Bun.file(join(upDir, ".harness/rules/sgconfig.yml")).exists()).toBe(false);
    expect(await runCheck(upDir, "0.2.0", { arch: true, strict: true })).toBe(0);
  });

  test("Anti-debt Waves 1-3 (SR-01..SR-05): zero-downtime SQL, hard ceilings, ratchet, EXEMPLARS, sunset_date, version sync, REFACTOR_PATH --modules, learn --prune, and ALS/Error.cause scaffold", async () => {
    const dir = await createTempDir("anti-debt-sr");
    await runInstall(dir, "0.3.0");
    await runScaffoldGate2B(dir);

    // SR-05: scaffold includes AsyncLocalStorage, Error.cause, flags registry, partitioned audit_logs, and dependabot.yml
    expect(await Bun.file(join(dir, ".github/dependabot.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "shared/logger/index.ts")).text()).toContain(
      "AsyncLocalStorage",
    );
    expect(await Bun.file(join(dir, "shared/errors/app-error.ts")).text()).toContain(
      "cause?: unknown",
    );
    expect(
      await Bun.file(
        join(dir, "shared/database/migrations/0000_audit_logs_partitioned.sql"),
      ).exists(),
    ).toBe(true);

    // SR-01: Zero-downtime SQL check (RENAME COLUMN + ADD COLUMN NOT NULL without DEFAULT)
    await Bun.write(
      join(dir, "shared/database/migrations/0010_bad.sql"),
      "ALTER TABLE orders RENAME COLUMN a TO b;\nALTER TABLE orders ADD COLUMN tax numeric NOT NULL;\n",
    );
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        modules: ["orders"],
        files: ["shared/database/migrations/0010_bad.sql"],
        diffText: "+ALTER TABLE orders RENAME COLUMN a TO b;",
      }),
    ).toBe(1);

    // SR-04: Cross-module split passes with --modules billing,invoicing
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        modules: ["billing", "invoicing"],
        files: ["modules/billing/index.ts", "modules/invoicing/index.ts"],
        diffText: "+export const split = 1;",
      }),
    ).toBe(0);

    // SR-02: Hard ceilings, @ts-ignore, unticketed TODO, unversioned event, multitenancy tenant_id, and debt ratchet
    await mkdir(join(dir, "modules/billing/application"), { recursive: true });
    await mkdir(join(dir, "modules/billing/infrastructure"), { recursive: true });
    await mkdir(join(dir, "shared/events"), { recursive: true });
    await mkdir(join(dir, "shared/utils"), { recursive: true });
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
      "export const t = { created_at: 1, updated_at: 1 };\n",
    );
    const arch = await checkArchitectureBoundaries(dir, { multitenancy: true });
    const text = arch.issues.join("\n");
    expect(text).toContain("RENAME COLUMN/TABLE");
    expect(text).toContain("ADD COLUMN ... NOT NULL without DEFAULT");
    expect(text).toContain("@ts-ignore/@ts-nocheck");
    expect(text).toContain("unticketed TODO/FIXME");
    expect(text).toContain("exceeds hard service ceiling (650 LOC)");
    expect(text).toContain("exceeds hard shared/ ceiling (300 LOC)");
    expect(text).toContain("must declare a 'version' field");
    expect(text).toContain("multi-tenant project requires 'tenant_id'");

    const snap = await evaluateDebtRatchet(dir, { archIssues: 5, softWarnings: 2 }, true);
    expect(snap.issues).toEqual([]);
    const regressed = await evaluateDebtRatchet(dir, { archIssues: 6, softWarnings: 2 }, false);
    expect(regressed.issues[0]).toContain("Debt ratchet violated");

    // SR-03: Broken EXEMPLARS, expired sunset_date, version drift & update pin sync, learn --prune
    await Bun.write(
      join(dir, ".harness/memory/EXEMPLARS.md"),
      "---\nname: ex\n---\n| Domain | `modules/deleted/domain/x.ts` | old |\n",
    );
    expect((await checkExemplarsIntegrity(dir))[0]).toContain("stale golden pointer");

    await Bun.write(join(dir, "docs/STACK_ADJUSTMENT.md"), '---\nsunset_date: "2024-01-01"\n---\n');
    await Bun.write(
      join(dir, "shared/flags/registry.json"),
      JSON.stringify({ flags: [{ name: "old_flag", owner: "eng", sunset_date: "2024-06-01" }] }),
    );
    const expired = await checkSunsetDates(dir, "2026-12-23");
    expect(expired.length).toBe(2);

    await Bun.write(
      join(dir, "lefthook.yml"),
      "run: bunx github:alan-vidal/dev-harness#v0.1.0 check\n",
    );
    expect((await checkHarnessVersionDrift(dir, "0.3.0"))[0]).toContain(
      "drifts from installed harness",
    );
    await runUpdate(dir, "0.3.0", "https://example.invalid/repo.git", { forceLocal: true });
    expect(await checkHarnessVersionDrift(dir, "0.3.0")).toEqual([]);

    await Bun.write(
      join(dir, ".harness/memory/DECISIONS.md"),
      `---\nname: d\n---\n${"line\n".repeat(420)}`,
    );
    await Bun.write(
      join(dir, ".harness/memory/lessons.jsonl"),
      `${Array.from({ length: 12 }, (_, i) => JSON.stringify({ id: `P-${i}`, layer: "ui", trigger: "t", anti_pattern: "a", pattern: "p", count: 3, status: "promoted", promotion_target: "ast-grep" })).join("\n")}\n`,
    );
    expect((await checkMemoryFreshness(dir, "2026-12-23")).length).toBeGreaterThanOrEqual(2);
    expect(await runLearn(dir, { prune: true })).toBe(0);
    expect(await Bun.file(join(dir, ".harness/memory/lessons.archive.jsonl")).exists()).toBe(true);
  });
});
