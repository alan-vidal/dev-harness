import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck } from "../bin/lib/check.ts";
import { runDbPolicyScan } from "../bin/lib/db-policy.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { runScaffoldBackup, runScaffoldCutover, runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { parseCodeownerChoice, promptInstallWizard } from "../bin/lib/wizard.ts";

const CLI_PATH = join(import.meta.dir, "../bin/cli.ts");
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

describe("Stage 5 — Semi-Automatic Operator Co-Pilot", () => {
  test("parseCodeownerChoice, wizard optional prompt & init --codeowner replace CODEOWNERS placeholder", async () => {
    expect(parseCodeownerChoice("")).toBeUndefined();
    expect(parseCodeownerChoice("@acme/platform")).toBe("@acme/platform");
    expect(parseCodeownerChoice("acme/sec")).toBe("@acme/sec");
    expect(() => parseCodeownerChoice("bad owner!")).toThrow("Invalid --codeowner");

    const answers = ["2", "none", "n", "@acme/security"];
    const wiz = await promptInstallWizard({ askFn: async () => answers.shift() ?? "" });
    expect(wiz.codeowner).toBe("@acme/security");

    const dir = await makeTempDir("dh-s5-co-");
    const proc = Bun.spawnSync(
      [
        "bun",
        CLI_PATH,
        "init",
        dir,
        "--level",
        "l2",
        "--ides",
        "none",
        "--codeowner",
        "@acme/security",
        "--yes",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
    const co = await Bun.file(join(dir, ".github/CODEOWNERS")).text();
    expect(co).toContain("@acme/security");
    expect(co).not.toContain("@project-maintainers");
  });

  test("scaffold --cutover generates artifacts tailored to LLM SDKs & cloud-verify --dry-run never falsifies attestation", async () => {
    const dir = await makeTempDir("dh-s5-cut-");
    await runInstall(dir, "1.5.2", { level: "full", codeowner: "@acme/ops", ides: [] });
    await runScaffoldBackup(dir);
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ name: "ai-app", dependencies: { "@google/genai": "^1.0.0" } }),
    );

    expect(await runScaffoldCutover(dir, { provider: "aws" })).toBe(0);
    for (const rel of [
      "scripts/setup-github-protection.sh",
      ".github/workflows/escalation-approval.yml",
      ".github/workflows/staging-verify.yml",
      "scripts/cloud-verify.ts",
      "docs/PRODUCTION_CUTOVER.md",
    ]) {
      expect(await Bun.file(join(dir, rel)).exists()).toBe(true);
    }

    const runbook = await Bun.file(join(dir, "docs/PRODUCTION_CUTOVER.md")).text();
    expect(runbook).toContain("@google/genai");
    expect(runbook).toContain("--provider aws");
    expect(runbook).toContain("[x] **`.github/CODEOWNERS`**");

    const verifyProc = Bun.spawnSync(
      [
        "bun",
        join(dir, "scripts/cloud-verify.ts"),
        "--provider",
        "generic",
        "--dry-run",
        "--write-attestation",
      ],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
    expect(verifyProc.exitCode).toBe(0);
    const reportPath = join(dir, ".agents/cloud-verify-report.json");
    expect(await Bun.file(reportPath).exists()).toBe(true);
    const report = await Bun.file(reportPath).json();
    expect(report.dryRun).toBe(true);
    expect(report.results[0].status).toBe("dry_run");
    const ledger = await Bun.file(join(dir, ".harness/memory/prod-readiness.json")).json();
    expect(ledger.checks.wormObjectLock.status).toBe("pending");
    expect(await runCheck(dir, "1.5.2", { arch: false, dbPolicy: true, prod: true })).toBe(1);
  });

  test("db-policy detects multi-replica rate-limit gap, LLM billing hard cap requirement & emits nextActions", async () => {
    const dir = await makeTempDir("dh-s5-pol-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await runScaffoldBackup(dir);
    await mkdir(join(dir, "modules/ai"), { recursive: true });
    await Bun.write(
      join(dir, "docker-compose.prod.yml"),
      "services:\n  app:\n    deploy:\n      replicas: 3\n",
    );

    const res = await runDbPolicyScan(dir, "postgresql", { prod: true });
    expect(res.warnings.some((w) => w.includes("Multi-replica deployment"))).toBe(true);
    expect(res.prodAttestationIssues.some((i) => i.includes("llmBillingHardCaps"))).toBe(true);
    expect(res.nextActions.some((a) => a.includes("scaffold --cutover"))).toBe(true);
    expect(res.nextActions.some((a) => a.includes("createDistributedRateLimiter"))).toBe(true);
    expect(res.nextActions.some((a) => a.includes("llmBillingHardCaps"))).toBe(true);
  });

  test("createDistributedRateLimiter works with custom async RateLimitStore & budgets hold", async () => {
    const dir = await makeTempDir("dh-s5-rl-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { createDistributedRateLimiter } = await import("${join(dir, "shared/http/rate-limit.ts")}");
        const mem = new Map();
        const store = {
          async get(k) { return mem.get(k) ?? []; },
          async set(k, v) { mem.set(k, v); },
        };
        const limiter = createDistributedRateLimiter(store, { maxRequests: 2, windowMs: 10_000 });
        const r1 = await limiter.check("ip:1", 1000);
        const r2 = await limiter.check("ip:1", 2000);
        const r3 = await limiter.check("ip:1", 3000);
        if (!r1.allowed || !r2.allowed || r3.allowed) throw new Error("Unexpected limiter sequence");
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true, dbPolicy: true })).toBe(0);
    const hMap = await generateHarnessMap(dir);
    expect(hMap.tokens).toBeLessThanOrEqual(700);
  });
});
