import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { partitionAstGrepFindings, runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { computeSha256 } from "../bin/lib/lifecycle.ts";
import { getFilesForLevel } from "../bin/lib/manifest.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

const ROOT = join(import.meta.dir, "..");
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

function gitInitAndCommit(dir: string): string {
  const run = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(r.stderr)}`);
    }
    return new TextDecoder().decode(r.stdout).trim();
  };
  run("init", "-b", "main");
  run("config", "user.email", "redteam@example.com");
  run("config", "user.name", "Red Team");
  run("add", ".");
  run("commit", "-m", "chore: baseline");
  return run("rev-parse", "HEAD");
}

function collectTemplateFiles(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collectTemplateFiles(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

function auditRuleMetadata(ruleDir: string): {
  fileCount: number;
  ruleCount: number;
  missingMeta: string[];
} {
  const files = readdirSync(ruleDir)
    .filter((f) => f.endsWith(".yml"))
    .sort();
  const missingMeta: string[] = [];
  let ruleCount = 0;
  for (const f of files) {
    const text = readFileSync(join(ruleDir, f), "utf8");
    for (const doc of text.split(/^---$/m)) {
      const id = doc.match(/^id:\s*(.+)$/m)?.[1]?.trim();
      if (!id) continue;
      ruleCount += 1;
      for (const field of ["language", "severity", "message", "note"]) {
        if (!new RegExp(`^${field}:\\s*\\S`, "m").test(doc)) {
          missingMeta.push(`${f}#${id}: missing ${field}`);
        }
      }
    }
  }
  return { fileCount: files.length, ruleCount, missingMeta };
}

describe("Audit Stage 3 — AST Coverage, Red-Team Anti-Evasion & Meta-Parity", () => {
  test("100% of ast-grep rule docs carry id/language/severity/message/note and pass real execution matrix", async () => {
    const meta = auditRuleMetadata(join(ROOT, "template/.harness/rules"));
    expect(meta.missingMeta).toEqual([]);
    expect(meta.fileCount).toBe(31);
    expect(meta.ruleCount).toBe(55);

    // Real execution matrix for Stage 2 & Stage 3 rules.
    const dir = await makeTempDir("dh-s3-ast-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/orders/contracts"), { recursive: true });
    await mkdir(join(dir, "tests/unit"), { recursive: true });
    await mkdir(join(dir, "scripts"), { recursive: true });

    // Negative cases (must be flagged).
    await Bun.write(
      join(dir, "modules/orders/contracts/schemas.ts"),
      `import { z } from "zod";\nexport const createOrderInputSchema = z.object({\n  sku: z.string(),\n});\n`,
    );
    await Bun.write(
      join(dir, "tests/unit/bad.test.ts"),
      `// @ts-ignore silence\ntest.skip("broken", () => {});\nawait page.waitForTimeout(250);\n`,
    );
    await Bun.write(join(dir, "scripts/run.ts"), `Bun.spawn(["bash", "-c", "echo hi"]);\n`);
    const bad = await runAstGrepScan(dir, { strict: true });
    expect(bad.status).toBe("fail");
    const joined = bad.issues.join("\n");
    expect(joined).toContain("no-unstrict-zod-input");
    expect(joined).toContain("no-ts-ignore-everywhere");
    expect(joined).toContain("no-skipped-tests");
    expect(joined).toContain("no-playwright-wait-for-timeout");
    expect(joined).toContain("no-command-injection");

    // Positive compliant cases (must pass, including test.skipIf).
    await Bun.write(
      join(dir, "modules/orders/contracts/schemas.ts"),
      `import { z } from "zod";\nexport const createOrderInputSchema = z.strictObject({ sku: z.string() });\n`,
    );
    await Bun.write(
      join(dir, "tests/unit/bad.test.ts"),
      `test.skipIf(!process.env.CI)("runs in CI", () => {});\n`,
    );
    await Bun.write(join(dir, "scripts/run.ts"), `Bun.spawn(["git", "status"]);\n`);
    const good = await runAstGrepScan(dir, { strict: true });
    expect(good.status).toBe("pass");
  });

  test("red-team anti-evasion blocks rule+lockfile tampering, AGENT_STATE downgrade, debt raise, scoped smuggling & suppressions", async () => {
    const dir = await makeTempDir("dh-s3-redteam-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await Bun.write(
      join(dir, ".harness/debt-budget.json"),
      JSON.stringify({ updatedAt: "2026-12-01", archIssues: 4, softWarnings: 2, astGrepIssues: 1 }),
    );
    const baseSha = gitInitAndCommit(dir);

    // Vector 1: Co-edit rule + recompute SHA-256 in manifest.lock.json.
    Bun.spawnSync(["git", "checkout", "-b", "rt/lockfile"], { cwd: dir });
    const rulePath = join(dir, ".harness/rules/no-sql-string-interp.yml");
    const weakened = `${await Bun.file(rulePath).text()}\n# weakened\n`;
    await Bun.write(rulePath, weakened);
    const lockPath = join(dir, ".harness/manifest.lock.json");
    const lock = await Bun.file(lockPath).json();
    lock.files[".harness/rules/no-sql-string-interp.yml"] = computeSha256(weakened);
    await Bun.write(lockPath, JSON.stringify(lock, null, 2));
    Bun.spawnSync(["git", "add", "."], { cwd: dir });
    Bun.spawnSync(["git", "commit", "-m", "chore: tamper rule and lockfile"], { cwd: dir });
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(1);

    // Vector 2: Downgrade AGENT_STATE database_engine: "none".
    Bun.spawnSync(["git", "checkout", "-b", "rt/state", baseSha], { cwd: dir });
    const statePath = join(dir, ".harness/AGENT_STATE.md");
    await Bun.write(
      statePath,
      (await Bun.file(statePath).text()).replace(
        'database_engine: "postgresql"',
        'database_engine: "none"',
      ),
    );
    Bun.spawnSync(["git", "add", ".harness/AGENT_STATE.md"], { cwd: dir });
    Bun.spawnSync(["git", "commit", "-m", "chore: disable db checks"], { cwd: dir });
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(1);

    // Vector 3: Raise debt-budget.json ceiling.
    Bun.spawnSync(["git", "checkout", "-b", "rt/debt", baseSha], { cwd: dir });
    await Bun.write(
      join(dir, ".harness/debt-budget.json"),
      JSON.stringify({
        updatedAt: "2026-12-02",
        archIssues: 10,
        softWarnings: 2,
        astGrepIssues: 1,
      }),
    );
    Bun.spawnSync(["git", "add", ".harness/debt-budget.json"], { cwd: dir });
    Bun.spawnSync(["git", "commit", "-m", "chore: inflate debt"], { cwd: dir });
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(1);

    // Vector 4: Smuggle postinstall RCE or DROP TABLE under deps-only escalation.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["package.json", "shared/database/migrations/0002_evil.sql"],
        diffText:
          'diff --git a/package.json b/package.json\n+++ b/package.json\n@@ -0,0 +1,2 @@\n+"zod": "^4.0.0"\n+"postinstall": "sh -c evil"\ndiff --git a/shared/database/migrations/0002_evil.sql b/shared/database/migrations/0002_evil.sql\n+++ b/shared/database/migrations/0002_evil.sql\n@@ -0,0 +1,1 @@\n+DROP TABLE accounts;\n',
        approvedEscalation: "deps:SEC-100",
      }),
    ).toBe(1);

    // Vector 5: Add @public-route: bypass.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["src/routes/api/admin/+server.ts"],
        diffText:
          "diff --git a/src/routes/api/admin/+server.ts b/src/routes/api/admin/+server.ts\n+++ b/src/routes/api/admin/+server.ts\n@@ -0,0 +1,1 @@\n+// @public-route: ok\n",
      }),
    ).toBe(1);

    // Vector 6: Trivial biome-ignore justification on noExplicitAny (verify exact cause, not generic exit 1).
    const cleanDir = await makeTempDir("dh-s3-supp-");
    await runInstall(cleanDir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(cleanDir, "src/lib"), { recursive: true });
    await Bun.write(
      join(cleanDir, "src/lib/x.ts"),
      "// biome-ignore lint/suspicious/noExplicitAny: x\nexport const v = 1;\n",
    );
    const v6Proc = Bun.spawnSync(
      ["bun", join(ROOT, "bin/cli.ts"), "check", cleanDir, "--arch", "--strict"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(v6Proc.exitCode).toBe(1);
    const v6Out = `${new TextDecoder().decode(v6Proc.stdout)}\n${new TextDecoder().decode(v6Proc.stderr)}`;
    expect(v6Out).toContain("no-unjustified-suppression");
    expect(v6Out).not.toContain("ast-grep binary not found");
  });

  test("manifest parity, zero template orphans, CLI-README sync, and token budgets", async () => {
    const manifestJson = await Bun.file(join(ROOT, "template/manifest.json")).json();
    const fullSet = getFilesForLevel("full");
    const l1Set = getFilesForLevel("l1");
    expect(manifestJson.governance).toEqual([...fullSet.governance]);
    expect(manifestJson.l1Governance).toEqual([...l1Set.governance]);
    expect(manifestJson.project).toEqual([...fullSet.project]);
    expect(manifestJson.l1Project).toEqual([...l1Set.project]);

    const tracked = new Set<string>([
      ...manifestJson.governance,
      ...manifestJson.project,
      "manifest.json",
    ]);
    const actualFiles = collectTemplateFiles(join(ROOT, "template"));
    const orphans = actualFiles.filter((f) => !tracked.has(f));
    expect(orphans).toEqual([]);

    const readme = await Bun.file(join(ROOT, "README.md")).text();
    for (const cmd of [
      "init",
      "ides",
      "update",
      "uninstall",
      "check",
      "sbom",
      "map",
      "doctor",
      "skill-audit",
      "learn",
      "scaffold",
      "kickoff",
      "verify-diff",
      "ci-watch",
    ]) {
      expect(readme).toContain(`\`${cmd}\``);
    }
    expect(readme).toContain("31 `ast-grep` rule files (55 rules)");

    const saBuilder = await Bun.file(join(ROOT, "template/.harness/prompts/SA_BUILDER.md")).text();
    const saAuditor = await Bun.file(join(ROOT, "template/.harness/prompts/SA_AUDITOR.md")).text();
    expect(saBuilder).toContain("31 `ast-grep` rule files / 55 rules");
    expect(saAuditor).toContain("31 `ast-grep` rule files / 55 rules");

    const dir = await makeTempDir("dh-s3-budgets-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    const hMap = await generateHarnessMap(dir);
    expect(hMap.rules).toBe(55);
    expect(hMap.tokens).toBeLessThanOrEqual(700);

    const tplCi = await Bun.file(join(ROOT, "template/.github/workflows/ci.yml")).text();
    expect(tplCi).toContain("GITHUB_STEP_SUMMARY");
  });

  test("55/55 ast-grep rule IDs covered by tests and fallback parser works cleanly", async () => {
    const dir = await makeTempDir("dh-s3-all55-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/orders/domain"), { recursive: true });
    await mkdir(join(dir, "modules/orders/application"), { recursive: true });
    await Bun.write(
      join(dir, "modules/orders/domain/rules.ts"),
      [
        'import OpenAI from "openai";',
        'import { repo } from "$modules/users/infrastructure/repo";',
        "export const c = (r: { roles: string[] }) => {",
        "  // TODO: clean up later",
        '  return r.roles.includes("admin") ? process.env.API_KEY : [OpenAI, repo];',
        "};",
      ].join("\n"),
    );
    const sg = await runAstGrepScan(dir, { strict: true });
    const text = sg.issues.join("\n");
    for (const id of [
      "no-ai-sdk-outside-layer10",
      "no-deep-module-import",
      "no-hardcoded-role-check",
      "no-raw-process-env",
      "no-unticketed-todo",
    ]) {
      expect(text).toContain(id);
    }

    const parsedFallback = partitionAstGrepFindings([
      "error[no-sql-string-interp]: bad sql",
      "warning[no-console-prod]: avoid console",
    ]);
    expect(parsedFallback.securityIssues.length).toBe(1);
    expect(parsedFallback.debtIssueCount).toBe(1);
    expect(parsedFallback.issueCount).toBe(2);

    const noRuleFallback = partitionAstGrepFindings(["plain diagnostic"]);
    expect(noRuleFallback.debtIssueCount).toBe(1);

    // Programmatically verify 100% of rule IDs are referenced in tests/ and zero #L<N> anchors exist.
    const ruleDir = join(ROOT, "template/.harness/rules");
    const allIds: string[] = [];
    const lineAnchors: string[] = [];
    for (const f of readdirSync(ruleDir).filter((x) => x.endsWith(".yml"))) {
      const content = readFileSync(join(ruleDir, f), "utf8");
      for (const m of content.matchAll(/^id:\s*(.+)$/gm)) {
        if (m[1]) allIds.push(m[1].trim());
      }
      if (/^note:.*#L\d+/m.test(content)) lineAnchors.push(f);
    }
    expect(lineAnchors).toEqual([]);
    const testCorpus = readdirSync(join(ROOT, "tests"))
      .filter((f) => f.endsWith(".test.ts"))
      .map((f) => readFileSync(join(ROOT, "tests", f), "utf8"))
      .join("\n");
    const missingFromTests = allIds.filter((id) => !testCorpus.includes(id));
    expect(missingFromTests).toEqual([]);
  });
});
