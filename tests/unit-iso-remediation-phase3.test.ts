import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck } from "../bin/lib/check.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runScaffoldBackup, runScaffoldCutover, runScaffoldGate2B } from "../bin/lib/scaffold.ts";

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

describe("ISO Remediation Phase 3 — Operational resilience (Layer 3)", () => {
  test("H-13: scaffold --cutover generates staging-verify.yml with pinned SHAs, k6, visual-audit & ZAP", async () => {
    const dir = await makeTempDir("dh-iso-p3-staging-");
    await runInstall(dir, "1.5.2", { level: "full", codeowner: "@acme/ops", ides: [] });
    await runScaffoldCutover(dir, { provider: "aws" });

    const wf = await Bun.file(join(dir, ".github/workflows/staging-verify.yml")).text();
    expect(wf).toContain("STAGING_URL");
    expect(wf).toContain("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
    expect(wf).toContain("oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6");
    expect(wf).toContain("smoke.k6.js");
    expect(wf).toContain("visual-audit.ts");
    expect(wf).toContain("zap-baseline.py");
    expect(wf).toContain("staging-verify-evidence.json");

    const runbook = await Bun.file(join(dir, "docs/PRODUCTION_CUTOVER.md")).text();
    expect(runbook).toContain("staging-verify.yml");
    expect(runbook).toContain("STAGING_URL");
  });

  test("H-08 & H-09: DR drill seeds multi-tenant rows, verifies RLS & tests down rollback; template CI tests rollback", async () => {
    const dir = await makeTempDir("dh-iso-p3-drill-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await runScaffoldBackup(dir);

    const drill = await Bun.file(join(dir, ".github/workflows/db-restore-drill.yml")).text();
    expect(drill).toContain("drill-tenant-a");
    expect(drill).toContain("drill-tenant-b");
    expect(drill).toContain("app_backup");
    expect(drill).toContain("app_rw");
    expect(drill).toContain("RLS isolation failed");
    expect(drill).toContain("*.down.sql");
    expect(drill).toContain("internal/shared/database/migrations/*.sql");

    const tplCi = await Bun.file(join(ROOT, "template/.github/workflows/ci.yml")).text();
    expect(tplCi).toContain("*.down.sql");
    expect(tplCi).toContain("sort -r");
  });

  test("H-13: scaffolded authz-negative.test.ts includes live RLS & HTTP probes and runs cleanly without DB", async () => {
    const dir = await makeTempDir("dh-iso-p3-authz-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const testContent = await Bun.file(
      join(dir, "tests/integration/authz-negative.test.ts"),
    ).text();
    expect(testContent).toContain("test.skipIf(!process.env.DATABASE_URL)");
    expect(testContent).toContain("SET LOCAL app.tenant_id");
    expect(testContent).toContain("test.skipIf(!process.env.APP_BASE_URL)");
    expect(testContent).toContain("AbortSignal.timeout");

    const proc = Bun.spawnSync(["bun", "test", "tests/integration/authz-negative.test.ts"], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(0);
  });
});
