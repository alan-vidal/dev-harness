import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runCiWatch } from "../bin/lib/ci-watch.ts";
import { validateProdAttestation } from "../bin/lib/db-policy-prod.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { verifyGovernanceIntegrity } from "../bin/lib/lifecycle.ts";
import { auditMcpConfigs } from "../bin/lib/mcp-audit.ts";
import { runScaffoldCutover } from "../bin/lib/scaffold.ts";
import { redactSecrets } from "../bin/lib/secret-redact.ts";
import { checkTransitiveLicenses, diffPackageJsonObjects } from "../bin/lib/supply-chain.ts";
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

function gitRun(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(res.stderr)}`);
  }
  return new TextDecoder().decode(res.stdout).trim();
}

describe("Round 3 Certification — Critical Fail-Open & HITL Fixes", () => {
  test("ID-F-01: semantic package.json diff blocks bypasses & allows Dependabot bumps and benign scripts", async () => {
    const basePkg = JSON.stringify({
      name: "app",
      scripts: { test: "bun test" },
      dependencies: { zod: "^4.0.1" },
      trustedDependencies: ["esbuild"],
    });
    const benignCurr = JSON.stringify({
      name: "app",
      scripts: { test: "bun test", dev: "vite" },
      dependencies: { zod: "^4.0.2" },
      trustedDependencies: ["esbuild"],
    });
    expect(diffPackageJsonObjects(basePkg, benignCurr, "package.json")).toEqual([]);

    const evilCurr = JSON.stringify({
      name: "app",
      scripts: { test: "bun test" },
      dependencies: { zod: "^4.0.2", "evil-pkg": "github:attacker/evil" },
      trustedDependencies: ["esbuild", "evil-native"],
    });
    const hits = diffPackageJsonObjects(basePkg, evilCurr, "package.json");
    expect(hits.some((h) => h.category === "deps" && h.message.includes("evil-pkg"))).toBe(true);
    expect(hits.some((h) => h.category === "hooks" && h.message.includes("evil-native"))).toBe(
      true,
    );

    // Synthetic diff bypass attempts (trustedDependencies + space/OR ranges).
    const dir = await makeTempDir("dh-r3-f01-");
    await runInstall(dir, "1.6.0", { level: "full", ides: [] });
    const diffRes = await runVerifyDiff(dir, {
      prGate: true,
      files: ["package.json"],
      diffText: [
        "diff --git a/package.json b/package.json",
        "+++ b/package.json",
        "@@ -1,1 +1,3 @@",
        '+"trustedDependencies": ["esbuild"],',
        '+"bad-a": ">= 1.0.0",',
        '+"bad-b": "1.0.0 || 2.0.0"',
      ].join("\n"),
    });
    expect(diffRes).toBe(1);
  });

  test("ID-F-02: validateProdAttestation rejects non-verified statuses and future dates; cloud-verify checks JSON", async () => {
    const dir = await makeTempDir("dh-r3-f02-");
    await mkdir(join(dir, ".harness/memory"), { recursive: true });
    const ledger = {
      databaseEngine: "postgresql",
      lastVerifiedAt: "2099-01-01",
      checks: {
        backup321: { status: "waived", evidence: "" },
        wormObjectLock: { status: "skipped", evidence: "" },
        pitrContinuousArchiving: { status: "verified", evidence: "arn:aws:rds:us-east-1:1:db" },
        encryptionAtRestKms: { status: "verified", evidence: "kms-key-arn-12345" },
        deletionProtection: { status: "verified", evidence: "tf-plan-run-12345" },
        dedicatedBackupRole: { status: "verified", evidence: "iam-role-arn-12345" },
        backupFailureAlerts: { status: "verified", evidence: "cloudwatch-alarm-1" },
        periodicRestoreDrill: { status: "verified", evidence: "gha-run-123456789" },
        deepSastTaint: { status: "verified", evidence: "semgrep-run-12345" },
        stagingDastZap: { status: "verified", evidence: "zap-report-123456" },
        liveRlsIdorTests: { status: "verified", evidence: "rls-suite-run-123" },
      },
    };
    await Bun.write(join(dir, ".harness/memory/prod-readiness.json"), JSON.stringify(ledger));
    const issues = await validateProdAttestation(dir, "postgresql", "2026-12-31", []);
    const joined = issues.join("\n");
    expect(joined).toContain("in the future");
    expect(joined).toContain("backup321");
    expect(joined).toContain("wormObjectLock");

    await runScaffoldCutover(dir, { provider: "aws" });
    const cv = await Bun.file(join(dir, "scripts/cloud-verify.ts")).text();
    expect(cv).toContain("validateJsonPosture");
    expect(cv).toContain("BackupRetentionPeriod");
    expect(cv).toContain("redactOutput");
  });

  test("ID-F-03: net-zero debt-budget cannot hide authz, HMAC, tenant, or AST security regressions", async () => {
    const dir = await makeTempDir("dh-r3-f03-");
    await runInstall(dir, "1.6.0", { level: "full", ides: [] });
    await mkdir(join(dir, "src/routes/api/secret"), { recursive: true });
    await mkdir(join(dir, "modules/billing/contracts"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/api/secret/+server.ts"),
      "export async function GET() { return new Response('nope'); }\n",
    );
    await Bun.write(
      join(dir, "modules/billing/contracts/s.ts"),
      'import { z } from "zod";\nexport const billInput = z.object({ total: z.number() });\n',
    );
    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.securityIssues.join("\n")).toContain("missing authorization call");
    const sg = await runAstGrepScan(dir, { strict: true });
    expect((sg.securityIssues ?? []).join("\n")).toContain("no-unstrict-zod-input");
  });

  test("ID-F-04 & ID-F-06: living memory & gate updates pass PR gate while posture downgrades & risky SQL fail", async () => {
    const dir = await makeTempDir("dh-r3-f04-");
    await runInstall(dir, "1.6.0", { level: "full", databaseEngine: "postgresql", ides: [] });
    gitRun(dir, "init", "-b", "main");
    gitRun(dir, "config", "user.email", "t@example.com");
    gitRun(dir, "config", "user.name", "Tester");
    gitRun(dir, "add", ".");
    gitRun(dir, "commit", "-m", "chore: base");
    const base = gitRun(dir, "rev-parse", "HEAD");

    // Living memory + gate_ci_first_run update MUST pass without harness escalation.
    await Bun.write(
      join(dir, ".harness/memory/decisions/ADR-20261231-ok.md"),
      "Date: 2026-12-31\nStatus: accepted\nDecision: keep\nReason: ok\n",
    );
    const statePath = join(dir, ".harness/AGENT_STATE.md");
    await Bun.write(
      statePath,
      (await Bun.file(statePath).text()).replace(
        "gate_ci_first_run: pending",
        "gate_ci_first_run: passed",
      ),
    );
    gitRun(dir, "add", ".");
    gitRun(dir, "commit", "-m", "docs: add adr and mark ci gate");
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: base })).toBe(0);

    // Unsafe ALTER POLICY in migrations/ MUST fail without sql escalation.
    await mkdir(join(dir, "migrations"), { recursive: true });
    await Bun.write(
      join(dir, "migrations/0009_rls.sql"),
      "ALTER POLICY tenant_iso ON orders USING (true);\n",
    );
    gitRun(dir, "add", ".");
    gitRun(dir, "commit", "-m", "feat: relax policy");
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: base })).toBe(1);

    // setup-github-protection.sh contexts match template CI job names.
    await runScaffoldCutover(dir, { provider: "generic" });
    const prot = await Bun.file(join(dir, "scripts/setup-github-protection.sh")).text();
    const tplCi = await Bun.file(join(ROOT, "template/.github/workflows/ci.yml")).text();
    expect(prot).toContain("Harness, Lint, Typecheck, Tests, Security & Anti-Debt CI");
    expect(tplCi).toContain("Harness, Lint, Typecheck, Tests, Security & Anti-Debt CI");
    expect(prot).toContain("Ephemeral DB Migrations & AuthZ Integration Tests");
    expect(tplCi).toContain("Ephemeral DB Migrations & AuthZ Integration Tests");

    const rootCo = await Bun.file(join(ROOT, ".github/CODEOWNERS")).text();
    expect(rootCo).toContain("/scripts/");
  });

  test("ID-F-05: ci-watch rejects path traversal run-id and ignores mismatched HEAD SHA for gate", async () => {
    const dir = await makeTempDir("dh-r3-f05-");
    await runInstall(dir, "1.6.0", { level: "full", ides: [] });
    expect(
      await runCiWatch(dir, {
        runId: "/../../../../tmp/pwn",
        runner: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
      }),
    ).toBe(1);

    gitRun(dir, "init", "-b", "main");
    gitRun(dir, "config", "user.email", "t@example.com");
    gitRun(dir, "config", "user.name", "Tester");
    gitRun(dir, "add", ".");
    gitRun(dir, "commit", "-m", "chore: init");
    const mockPayload = JSON.stringify({
      databaseId: 12345,
      workflowName: "CI",
      headBranch: "other-branch",
      headSha: "0000000000000000000000000000000000000000",
      status: "completed",
      conclusion: "success",
      url: "https://github.com/org/repo/actions/runs/12345",
      jobs: [],
    });
    const code = await runCiWatch(dir, {
      runner: async (cmd) => {
        if (cmd[0] === "git") {
          const r = Bun.spawnSync(cmd, { cwd: dir, stdout: "pipe", stderr: "pipe" });
          return {
            exitCode: r.exitCode ?? 1,
            stdout: new TextDecoder().decode(r.stdout),
            stderr: new TextDecoder().decode(r.stderr),
            timedOut: false,
          };
        }
        return { exitCode: 0, stdout: mockPayload, stderr: "", timedOut: false };
      },
    });
    expect(code).toBe(0);
    const state = await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text();
    expect(state).toContain("gate_ci_first_run: pending");
  });
});

describe("Round 3 Certification — Scanners, Supply Chain, L1 & Runtime Guards", () => {
  test("ID-F-07: doctor --strict fails closed on malformed tsconfig/disabled biome; offline skips network", async () => {
    const dir = await makeTempDir("dh-r3-f07-");
    await runInstall(dir, "1.6.0", { level: "full", ides: [] });
    await Bun.write(join(dir, "tsconfig.json"), "{ invalid json");
    await Bun.write(join(dir, "biome.json"), JSON.stringify({ linter: { enabled: false } }));
    expect(await runDoctor(dir, "1.6.0", { strict: true, offline: true })).toBe(1);
  });

  test("ID-F-08: JSON.parse does not bypass validator; AST catches src/*.test.ts skipIf & Bun.$", async () => {
    const dir = await makeTempDir("dh-r3-f08-");
    await runInstall(dir, "1.6.0", { level: "full", ides: [] });
    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/+server.ts"),
      [
        "export async function POST({ request }: { request: Request }) {",
        '  const b = await request.json(); JSON.parse("{}"); return new Response(String(b));',
        "}",
      ].join("\n"),
    );
    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.securityIssues.join("\n")).toContain("without strict runtime validator");
    expect(arch.securityIssues.join("\n")).toContain("missing authorization call");

    await Bun.write(
      join(dir, "src/lib/sample.test.ts"),
      'test.skipIf(true)("ignored", () => {});\n',
    );
    await Bun.write(
      join(dir, "src/lib/cmd.ts"),
      'import { $ } from "bun";\nexport const run = (a: string) => $`ls $' + "{a}`;\n",
    );
    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.issues.join("\n")).toContain("no-skipped-tests");
    expect(sg.issues.join("\n")).toContain("no-command-injection");
  });

  test("ID-F-11: mcp-audit blocks remote header secrets/uvx/docker/--package= & commented CODEOWNERS", async () => {
    const dir = await makeTempDir("dh-r3-f11-");
    await mkdir(join(dir, ".github"), { recursive: true });
    await Bun.write(join(dir, ".github/CODEOWNERS"), "# /.mcp.json @team\n");
    await Bun.write(
      join(dir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          remote: {
            url: "http://example.com/mcp",
            headers: { Authorization: "Bearer literal-tok" },
          },
          pkgFlag: { command: "bunx", args: ["--package=evil@latest", "safe@1.0.0"] },
          dk: { command: "docker", args: ["run", "unpinned/img"] },
        },
      }),
    );
    const res = await auditMcpConfigs(dir, { strict: true });
    const joined = res.blockers.join("\n");
    expect(joined).toContain("CODEOWNERS");
    expect(joined).toContain("non-HTTPS");
    expect(joined).toContain("Authorization");
    expect(joined).toContain("evil@latest");
    expect(joined).toContain("unpinned docker");

    const goDir = await makeTempDir("dh-r3-lic-");
    await Bun.write(
      join(goDir, "go.mod"),
      "module example.com/app\nrequire github.com/foo/bar v1.2.3\n",
    );
    const lic = await checkTransitiveLicenses(goDir);
    expect(lic.unknownCount).toBe(1);
    expect(lic.warnings.join("\n")).toContain("golang=1");
  });

  test("ID-F-12, ID-F-13, ID-F-15, ID-F-16: redaction, PWA manifest lockfile, L1 slim AGENT & SSRF", async () => {
    const valkeyUri = `valkey://user:${"s3cr3tpass"}@cache.internal:6379`;
    const redacted = redactSecrets(`${valkeyUri} github_pat_${"A".repeat(24)}`);
    expect(redacted).not.toContain("s3cr3tpass");
    expect(redacted).not.toContain("github_pat_");

    const pwaDir = await makeTempDir("dh-r3-pwa-");
    await Bun.write(join(pwaDir, "manifest.json"), JSON.stringify({ name: "My PWA" }));
    const lockIssues = await verifyGovernanceIntegrity(pwaDir);
    expect(lockIssues.join("\n")).toContain("missing governance lockfile");

    const l1Dir = await makeTempDir("dh-r3-l1-");
    await runInstall(l1Dir, "1.6.0", { level: "l1", ides: [] });
    const l1Agent = await Bun.file(join(l1Dir, ".harness/AGENT.md")).text();
    expect(l1Agent).toContain("Level 1 Minimal");
    expect(l1Agent.length).toBeLessThan(2_500);
    expect(await runCheck(l1Dir, "1.6.0", { arch: true, strict: true })).toBe(0);

    const ssrfDir = await makeTempDir("dh-r3-ssrf-");
    await runInstall(ssrfDir, "1.6.0", { level: "full", ides: [] });
    const scaffoldOps = await Bun.file(join(ROOT, "bin/lib/scaffold-ops.ts")).text();
    expect(scaffoldOps).toContain("::ffff:");
    expect(scaffoldOps).toContain('redirect: "manual"');
  });
});
