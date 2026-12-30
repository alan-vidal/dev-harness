import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDbPolicyScan } from "../bin/lib/db-policy.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";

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

describe("ISO Remediation Phase 2 — CI consolidation & structural hardening", () => {
  test("H-04, H-16, H-17, H-20: root dogfooding, coverage threshold, version parity & <= 500 LOC ceiling", async () => {
    expect(await Bun.file(join(ROOT, ".github/CODEOWNERS")).exists()).toBe(true);
    const bunfig = await Bun.file(join(ROOT, "bunfig.toml")).text();
    expect(bunfig).toContain("coverageThreshold");

    const rootCi = await Bun.file(join(ROOT, ".github/workflows/ci.yml")).text();
    expect(rootCi).toContain("Verify Conventional Commits on PR");
    expect(rootCi).toContain("osv-scanner-action@");
    expect(rootCi).toContain("semgrep-action@");
    expect(rootCi).toContain("Enforce CLI file LOC ceiling");

    const relCi = await Bun.file(join(ROOT, ".github/workflows/release.yml")).text();
    expect(relCi).toContain("osv-scanner-action@");

    const pkg = await Bun.file(join(ROOT, "package.json")).json();
    const manifest = await Bun.file(join(ROOT, "template/manifest.json")).json();
    const ecosystem = await Bun.file(join(ROOT, "template/.harness/ecosystem.json")).json();
    expect(manifest.harnessVersion).toBe(pkg.version);
    expect(ecosystem.harnessVersion).toBe(pkg.version);

    const files = [
      "bin/cli.ts",
      ...(await Array.fromAsync(new Bun.Glob("bin/lib/*.ts").scan({ cwd: ROOT }))),
    ].sort();
    const over: string[] = [];
    for (const rel of files) {
      const loc = (await Bun.file(join(ROOT, rel)).text())
        .replace(/\r\n/g, "\n")
        .split("\n").length;
      if (loc > 500) over.push(`${rel}: ${loc}`);
    }
    expect(over).toEqual([]);
  });

  test("H-08: TS createHealthzHandler checks readiness with timeout and Go NewHealthzHandler supports 503", async () => {
    const tsDir = await makeTempDir("dh-iso-p2-hz-ts-");
    await runInstall(tsDir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(tsDir, { level: "ts" });

    const check = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { createHealthzHandler } = await import("${join(tsDir, "src/routes/healthz/+server.ts")}");
        const okRes = await createHealthzHandler(async () => true)();
        const failRes = await createHealthzHandler(async () => false)();
        const slowRes = await createHealthzHandler(async () => {
          await Bun.sleep(200);
          return true;
        }, 20)();
        if (okRes.status !== 200) throw new Error("Expected 200, got " + okRes.status);
        if (failRes.status !== 503) throw new Error("Expected 503 on false, got " + failRes.status);
        if (slowRes.status !== 503) throw new Error("Expected 503 on timeout, got " + slowRes.status);
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(check.exitCode).toBe(0);

    const goDir = await makeTempDir("dh-iso-p2-hz-go-");
    await runInstall(goDir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(goDir, { level: "go" });
    const goTel = await Bun.file(join(goDir, "internal/shared/observability/telemetry.go")).text();
    expect(goTel).toContain("func NewHealthzHandler");
    expect(goTel).toContain("StatusServiceUnavailable");
    expect(goTel).toContain('"context"');
  });

  test("H-10 & H-19: guarded() fails closed without audit/readOnly and Go MapPgSQLState sanitizes constraints", async () => {
    const tsDir = await makeTempDir("dh-iso-p2-guarded-");
    await runInstall(tsDir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(tsDir, { level: "ts" });

    const check = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { guarded } = await import("${join(tsDir, "shared/errors/wrappers.ts")}");
        const actor = { actorId: "u1", tenantId: "t1", permissions: new Set(["items:write"]), requestId: "r1" };
        const missing = await guarded(actor, "items:write", async () => "bad");
        if (missing.ok || missing.code !== "AUDIT_REQUIRED") throw new Error("Expected AUDIT_REQUIRED, got " + JSON.stringify(missing));
        const ro = await guarded(actor, "items:write", async () => "ok", { readOnly: true });
        if (!ro.ok) throw new Error("Expected ok for readOnly");
        let audited = false;
        const withAudit = await guarded(actor, "items:write", async () => "ok", { audit: async () => { audited = true; } });
        if (!withAudit.ok || !audited) throw new Error("Expected ok and audit called");
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(check.exitCode).toBe(0);

    const goDir = await makeTempDir("dh-iso-p2-goerr-");
    await runInstall(goDir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(goDir, { level: "go" });
    const goErr = await Bun.file(join(goDir, "internal/shared/errors/errors.go")).text();
    expect(goErr).toContain("constraintMessages");
    expect(goErr).not.toContain("+constraint");
  });

  test("H-11 & H-18: template CI hardens contracts, removes floating bunx, checks bundle & SA_QA verifies destructive confirmations", async () => {
    const tplCi = await Bun.file(join(ROOT, "template/.github/workflows/ci.yml")).text();
    expect(tplCi).toContain("buf breaking");
    expect(tplCi).toContain("oasdiff breaking");
    expect(tplCi).toContain("verify-diff --pr-gate");
    expect(tplCi).toContain("Verify client bundle budget");
    expect(tplCi).not.toContain("|| bunx biome");
    expect(tplCi).not.toContain("|| bunx knip");
    expect(tplCi).not.toContain("|| bunx tsc");

    const saQa = await Bun.file(join(ROOT, "template/.harness/prompts/SA_QA.md")).text();
    expect(saQa).toContain("destructive actions");
    expect(saQa).toContain("hold to confirm");

    const dir = await makeTempDir("dh-iso-p2-hmap-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    const hMap = await generateHarnessMap(dir);
    expect(hMap.tokens).toBeLessThanOrEqual(700);
  });

  test("H-14: runDbPolicyScan audits Dockerfile and .dockerignore", async () => {
    const dir = await makeTempDir("dh-iso-p2-docker-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await Bun.write(join(dir, "Dockerfile"), 'FROM oven/bun:latest\nCMD ["bun", "start"]\n');
    await Bun.write(join(dir, ".dockerignore"), "node_modules/\n");

    const bad = await runDbPolicyScan(dir, "postgresql");
    expect(bad.scannedConfigs).toBe(2);
    expect(bad.issues.some((i) => i.includes(":latest"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("non-root USER"))).toBe(true);
    expect(bad.warnings.some((w) => w.includes("HEALTHCHECK"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("'.git'"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("'.env'"))).toBe(true);

    await Bun.write(
      join(dir, "Dockerfile"),
      "FROM oven/bun:1.4.5\nUSER bun\nHEALTHCHECK CMD bun -e 'fetch(\"http://127.0.0.1:3000/healthz\")'\n",
    );
    await Bun.write(join(dir, ".dockerignore"), ".git\n.env\n*.dump\n*.bak\n");
    const good = await runDbPolicyScan(dir, "postgresql");
    expect(good.issues).toEqual([]);
  });
});
