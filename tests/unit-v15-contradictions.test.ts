import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { checkHarnessVersionDrift } from "../bin/lib/debt.ts";
import {
  checkDependencyFreshness,
  findGoModPrereleases,
  readActiveStackExemptions,
} from "../bin/lib/dep-freshness.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall, runUpdate } from "../bin/lib/fs-ops.ts";
import { runMap } from "../bin/lib/map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { checkGate2BFoundations, checkGoGate2BFoundations } from "../bin/lib/scan-sql-secrets.ts";
import { hasUnsanitizedAstroHtml } from "../bin/lib/scan-ts-hygiene.ts";
import { auditInstalledSkills } from "../bin/lib/skill-audit.ts";
import {
  checkPackageScriptsSafety,
  checkTransitiveLicenses,
  runGenerateSbom,
} from "../bin/lib/supply-chain.ts";
import { detectUnsafeSqlInText, runVerifyDiff } from "../bin/lib/verify-diff.ts";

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

describe("v1.5.0 Wave 1-3 contradiction fixes across L1, L2, L3 & supply chain", () => {
  test("X-01: dep-freshness distinguishes peer-constrained majors, active exemptions & go.mod prereleases", async () => {
    const dir = await makeTempProject("dh-x01-");
    await mkdir(join(dir, "docs"), { recursive: true });
    await mkdir(join(dir, "node_modules/@sveltejs/kit"), { recursive: true });
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        dependencies: { zod: "^4.0.0", "beta-lib": "^2.0.0-beta.1" },
        devDependencies: { typescript: "^6.0.3", vite: "^6.0.0" },
      }),
    );
    await Bun.write(join(dir, "bun.lock"), "{}\n");
    await Bun.write(
      join(dir, "node_modules/@sveltejs/kit/package.json"),
      JSON.stringify({ name: "@sveltejs/kit", peerDependencies: { typescript: "^6.0.0" } }),
    );
    await Bun.write(
      join(dir, "docs/STACK_ADJUSTMENT.md"),
      '## ADJ-001\nsunset_date: "2027-06-01"\nAllow `beta-lib` during migration.\n',
    );
    await Bun.write(
      join(dir, "go.mod"),
      "module app\ngo 1.25\nrequire github.com/example/sdk v1.2.0-rc.1\n",
    );

    const exemptions = await readActiveStackExemptions(dir, "2026-12-28");
    expect(exemptions.has("beta-lib")).toBe(true);
    expect(await findGoModPrereleases(dir)).toEqual(["github.com/example/sdk@v1.2.0-rc.1"]);

    const res = await checkDependencyFreshness(dir, {
      todayIso: "2026-12-28",
      runOutdated: async () => ({
        exitCode: 0,
        timedOut: false,
        stdout: [
          "| typescript (dev) | 6.0.3 | 6.0.3 | 7.1.2 |",
          "| vite (dev)       | 6.3.0 | 6.3.5 | 8.4.6 |",
        ].join("\n"),
        stderr: "",
      }),
    });
    expect(res.prereleases).toEqual([]);
    expect(res.exemptedPrereleases).toEqual(["beta-lib@^2.0.0-beta.1"]);
    expect(res.peerConstrained.length).toBe(1);
    expect(res.peerConstrained[0]?.pkg.name).toBe("typescript");
    expect(res.majorUpgrades.map((m) => m.name)).toEqual(["vite"]);
  });

  test("X-02 (C-07): checkHarnessVersionDrift catches floating refs in package.json and update pins them", async () => {
    const dir = await makeTempProject("dh-x02-");
    await runInstall(dir, "1.5.0", { level: "full", ides: [] });
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        name: "app",
        scripts: { "harness:check": "bunx github:alan-vidal/dev-harness check --arch" },
      }),
    );

    const drift = await checkHarnessVersionDrift(dir, "1.5.0");
    expect(drift.some((d) => d.includes("package.json") && d.includes("unpinned floating"))).toBe(
      true,
    );

    await runUpdate(dir, "1.5.0", "https://example.invalid/r.git", { forceLocal: true });
    expect(await Bun.file(join(dir, "package.json")).text()).toContain(
      "github:alan-vidal/dev-harness#v1.5.0",
    );
    expect(await checkHarnessVersionDrift(dir, "1.5.0")).toEqual([]);
  });

  test("X-03: doctor parses JSONC tsconfig (extends + 5 flags) and rejects biome rules set to off", async () => {
    const dir = await makeTempProject("dh-x03-");
    await runInstall(dir, "1.5.0", { level: "l1", ides: [] });
    await mkdir(join(dir, "node_modules/.bin"), { recursive: true });
    await Bun.write(join(dir, "node_modules/.bin/biome"), "#!/bin/sh\nexit 0\n");
    await Bun.write(
      join(dir, "tsconfig.json"),
      `{
        // Astro strict preset implies strict: true
        "extends": "astro/tsconfigs/strict",
        "compilerOptions": {
          "noUncheckedIndexedAccess": true,
          "noImplicitOverride": true,
          "noImplicitReturns": true,
          "noFallthroughCasesInSwitch": true,
        }
      }\n`,
    );
    await Bun.write(
      join(dir, "biome.json"),
      JSON.stringify({
        linter: {
          rules: {
            suspicious: { noExplicitAny: "off", noConsole: "error" },
            style: { noNonNullAssertion: "error", useDefaultSwitchClause: "error" },
            complexity: { noExcessiveCognitiveComplexity: { level: "error" } },
            nursery: { noFloatingPromises: "error" },
          },
        },
      }),
    );
    expect(await runDoctor(dir, "1.5.0", { strict: true })).toBe(1);

    await Bun.write(
      join(dir, "biome.json"),
      JSON.stringify({
        linter: {
          rules: {
            suspicious: { noExplicitAny: "error", noConsole: "error" },
            style: { noNonNullAssertion: "error", useDefaultSwitchClause: "error" },
            complexity: { noExcessiveCognitiveComplexity: { level: "error" } },
            nursery: { noFloatingPromises: "error" },
          },
        },
      }),
    );
    expect(await runDoctor(dir, "1.5.0", { strict: true })).toBe(0);
  });

  test("X-05 (C-06): trustedDependencies allowlist, nested .bun/ license check & multi-ecosystem SBOM", async () => {
    const dir = await makeTempProject("dh-x05-");
    await runInstall(dir, "1.5.0", { level: "full", ides: [] });
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        trustedDependencies: ["@ast-grep/cli", "esbuild"],
      }),
    );
    expect(await checkPackageScriptsSafety(dir)).toEqual([]);

    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        name: "demo",
        version: "1.0.0",
        trustedDependencies: ["@ast-grep/cli", "evil-native-bin"],
      }),
    );
    expect((await checkPackageScriptsSafety(dir))[0]).toContain("unlisted trustedDependencies");
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["package.json"],
        diffText: '+"trustedDependencies": ["evil-native-bin"]',
      }),
    ).toBe(1);

    await mkdir(join(dir, "node_modules/.bun/gpl-pkg@1.0.0/node_modules/gpl-pkg"), {
      recursive: true,
    });
    await Bun.write(
      join(dir, "node_modules/.bun/gpl-pkg@1.0.0/node_modules/gpl-pkg/package.json"),
      JSON.stringify({ name: "gpl-pkg", version: "1.0.0", license: "GPL-3.0" }),
    );
    await Bun.write(
      join(dir, "go.mod"),
      "module demo\ngo 1.25\nrequire github.com/jackc/pgx/v5 v5.7.2\n",
    );

    const lic = await checkTransitiveLicenses(dir);
    expect(lic.issues.some((i) => i.includes("gpl-pkg@1.0.0"))).toBe(true);

    expect(await runGenerateSbom(dir, { outPath: ".agents/sbom.cdx.json" })).toBe(0);
    const sbom = await Bun.file(join(dir, ".agents/sbom.cdx.json")).json();
    const purls = sbom.components.map((c: { purl: string }) => c.purl);
    expect(purls).toContain("pkg:golang/github.com/jackc/pgx/v5@v5.7.2");
  });

  test("L1-01..03: Astro frontmatter allows server imports, blocks client barrel & set:html XSS, scaffolds visual-audit", async () => {
    const dir = await makeTempProject("dh-l1-");
    await runInstall(dir, "1.5.0", { level: "l1", ides: [] });
    expect(await Bun.file(join(dir, ".harness/ecosystem.json")).exists()).toBe(true);
    expect(await runScaffoldGate2B(dir, { visualAuditOnly: true })).toBe(0);
    const visualScript = await Bun.file(join(dir, "scripts/visual-audit.ts")).text();
    expect(visualScript).toContain("@playwright/test");
    expect(visualScript).toContain("@axe-core/playwright");
    expect(visualScript).toContain("largest-contentful-paint");

    expect(hasUnsanitizedAstroHtml("<div set:html={sanitizeHtml(x)} />")).toBe(false);
    expect(hasUnsanitizedAstroHtml("<div set:html={rawHtml} />")).toBe(true);

    await mkdir(join(dir, "src/pages"), { recursive: true });
    await Bun.write(
      join(dir, "src/pages/server-ok.astro"),
      '---\nimport { getItems } from "$modules/catalog";\nconst items = getItems();\n---\n<h1>{items.length}</h1>\n',
    );
    const cleanArch = await checkArchitectureBoundaries(dir);
    expect(cleanArch.issues).toEqual([]);

    await Bun.write(
      join(dir, "src/pages/bad.astro"),
      '---\nconst raw = "<b>x</b>";\n---\n<div set:html={raw}></div>\n<script>\nimport { secret } from "$modules/catalog";\nvoid secret;\n</script>\n<style>.box { transition: all 0.2s; }</style>\n',
    );
    const badArch = await checkArchitectureBoundaries(dir);
    expect(badArch.issues.some((i) => i.includes("unsanitized set:html"))).toBe(true);
    expect(badArch.issues.some((i) => i.includes("not server barrel '$modules/catalog'"))).toBe(
      true,
    );
    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    expect(sg.issues.join("\n")).toContain("no-unsafe-astro-html");
    expect(sg.issues.join("\n")).toContain("no-layout-thrash-animation-svelte");
  });

  test("L2-01..04 & X-06: CREATE INDEX on new table passes, existing table fails; Gate 2B, CSP collision, compact service & oxlint-disable", async () => {
    const newTableSql =
      "CREATE TABLE schema_orders.orders (id uuid PRIMARY KEY, user_id uuid);\n" +
      "CREATE INDEX idx_orders_user ON schema_orders.orders (user_id);\n";
    expect(detectUnsafeSqlInText(newTableSql)).toEqual([]);

    const existingTableSql = "CREATE INDEX idx_legacy_user ON schema_orders.orders (user_id);\n";
    expect(detectUnsafeSqlInText(existingTableSql)[0]).toContain(
      "CREATE INDEX without CONCURRENTLY on existing table",
    );

    const dir = await makeTempProject("dh-l2-");
    await runInstall(dir, "1.5.0", { level: "full", ides: [] });
    expect(await runScaffoldGate2B(dir)).toBe(0);
    expect(await Bun.file(join(dir, "shared/observability/telemetry.ts")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "shared/http/security-headers.ts")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "src/routes/healthz/+server.ts")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "shared/errors/pg-error.ts")).text()).toContain(
      "unwrapPgError",
    );
    expect(
      await Bun.file(
        join(dir, "shared/database/migrations/0000_audit_logs_partitioned.sql"),
      ).text(),
    ).toContain("audit_logs_default");
    expect(await checkGate2BFoundations(dir)).toEqual([]);

    // Detect CSP collision + missing @opentelemetry/api on SvelteKit 3
    await Bun.write(join(dir, "vite.config.ts"), 'export default { csp: { mode: "auto" } };\n');
    await Bun.write(
      join(dir, "src/hooks.server.ts"),
      'export async function handle({ resolve, event }) { const r = await resolve(event); r.headers.set("Content-Security-Policy", "default-src \'self\'"); return r; }\n',
    );
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { "@sveltejs/kit": "^3.7.0" } }),
    );
    const gateWarns = await checkGate2BFoundations(dir);
    expect(gateWarns.some((w) => w.includes("CSP collision risk"))).toBe(true);
    expect(gateWarns.some((w) => w.includes("@opentelemetry/api"))).toBe(true);

    // Compact service.ts + oxlint-disable + AI SDK isolation
    await mkdir(join(dir, "modules/notes/domain"), { recursive: true });
    await Bun.write(
      join(dir, "modules/notes/service.ts"),
      `// oxlint-disable-next-line no-explicit-any
export async function list(db: { execute: (q: string) => Promise<unknown> }) {
  return db.execute("SELECT id FROM schema_notes.notes");
}\n`,
    );
    await Bun.write(
      join(dir, "modules/notes/domain/ai.ts"),
      'import { GoogleGenAI } from "@google/genai";\nexport const g = GoogleGenAI;\n',
    );
    const arch = await checkArchitectureBoundaries(dir, { multitenancy: true });
    const joined = arch.issues.join("\n");
    expect(joined).toContain("unjustified oxlint/eslint-disable");
    expect(joined).toContain("tenant_id");
    expect(joined).toContain("forbidden LLM SDK import");
  });

  test("L3-01..04 & X-07: L3 Go multi-root frontend, Go Gate 2B, goroutine runCtx, //nolint & modern skill friction", async () => {
    const dir = await makeTempProject("dh-l3-");
    await runInstall(dir, "1.5.0", { level: "full", stackLevel: "L3", ides: [] });
    expect(await runScaffoldGate2B(dir, { level: "go" })).toBe(0);
    expect(await checkGoGate2BFoundations(dir)).toEqual([]);
    expect(await Bun.file(join(dir, ".github/dependabot.yml")).text()).toContain(
      'package-ecosystem: "gomod"',
    );
    expect(await Bun.file(join(dir, ".golangci.yml")).text()).toContain("gocognit");

    // Multi-root frontend/ Astro + SA3_DESIGN + map
    await mkdir(join(dir, "frontend/src/pages"), { recursive: true });
    await Bun.write(join(dir, "frontend/package.json"), JSON.stringify({ name: "fe" }));
    await Bun.write(join(dir, "frontend/src/pages/index.astro"), "---\n---\n<h1>Hi</h1>\n");
    await runMap(dir);
    expect(await Bun.file(join(dir, ".agents/repo_map.md")).text()).toContain(
      "frontend/src/pages/index.astro",
    );
    expect(
      await runVerifyDiff(dir, {
        agent: "SA3_DESIGN",
        files: ["frontend/src/pages/index.astro"],
        diffText: "",
      }),
    ).toBe(0);

    // Go goroutine with runCtx passes, bare //nolint & domain LLM SDK fail
    await mkdir(join(dir, "internal/workers"), { recursive: true });
    await mkdir(join(dir, "internal/modules/chat/domain"), { recursive: true });
    await Bun.write(
      join(dir, "internal/workers/sync.go"),
      'package workers\nimport "context"\nfunc Start(runCtx context.Context) {\n\tgo func(c context.Context) { <-c.Done() }(runCtx)\n}\n',
    );
    expect((await runAstGrepScan(dir, { strict: true })).status).toBe("pass");

    await Bun.write(
      join(dir, "internal/modules/chat/domain/bad.go"),
      'package domain\nimport "google.golang.org/genai"\n//nolint\nfunc Bad() { _ = genai.Client{} }\n',
    );
    const goArch = await checkArchitectureBoundaries(dir);
    expect(goArch.issues.some((i) => i.includes("forbidden Go LLM SDK import"))).toBe(true);
    expect(goArch.issues.some((i) => i.includes("unjustified //nolint"))).toBe(true);
    const goSg = await runAstGrepScan(dir, { strict: true });
    expect(goSg.issues.join("\n")).toContain("go-no-unjustified-nolint");

    // Modern 2026 skill friction detection
    await mkdir(join(dir, ".agents/skills/legacy-svelte"), { recursive: true });
    await Bun.write(
      join(dir, ".agents/skills/legacy-svelte/SKILL.md"),
      "# Legacy\nEdit `svelte.config.js`, use `use:enhance`, and validate with `z.string().email()`.\n",
    );
    const skillAudit = await auditInstalledSkills(dir);
    const warns = skillAudit.warnings.join("\n");
    expect(warns).toContain("{@attach}");
    expect(warns).toContain("Zod v3");
    expect(warns).toContain("svelte.config.js");
  });
});
