import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { resolveUpdateTemplateDir } from "../bin/lib/git-ref.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import {
  isSafeProjectRelPath,
  runUninstall,
  verifyGovernanceIntegrity,
} from "../bin/lib/lifecycle.ts";
import { cleanupOrphansAndDeprecated } from "../bin/lib/lifecycle-ops.ts";
import { runScaffoldBackup, runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { auditInstalledSkills, runSkillAudit } from "../bin/lib/skill-audit.ts";
import {
  checkPackageScriptsSafety,
  checkTransitiveLicenses,
  runGenerateSbom,
} from "../bin/lib/supply-chain.ts";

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

describe("Phase A (Immediate Security Hardening): fail-closed, traversal, RCE hooks & anti-downgrade", () => {
  test("verifyGovernanceIntegrity fails closed when manifest.lock.json is deleted or corrupted", async () => {
    const dir = await makeTempDir("dh-sec-lock-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    expect(await verifyGovernanceIntegrity(dir)).toEqual([]);

    await rm(join(dir, ".harness/manifest.lock.json"), { force: true });
    const missingIssues = await verifyGovernanceIntegrity(dir);
    expect(missingIssues.some((i) => i.includes("missing governance lockfile"))).toBe(true);
    expect(await runCheck(dir, "1.4.1", { arch: false })).toBe(1);

    await Bun.write(join(dir, ".harness/manifest.lock.json"), "{corrupt-json");
    const corruptIssues = await verifyGovernanceIntegrity(dir);
    expect(corruptIssues.some((i) => i.includes("malformed governance lockfile"))).toBe(true);
    expect(await runCheck(dir, "1.4.1", { arch: false })).toBe(1);
  });

  test("anti-path-traversal blocks escaping lockfile paths in verify, uninstall & orphan cleanup", async () => {
    const parent = await makeTempDir("dh-sec-trav-");
    const project = join(parent, "app");
    const victim = join(parent, "victim.txt");
    await Bun.write(victim, "precious-host-data");
    await runInstall(project, "1.4.1", { level: "full", ides: [] });

    expect(isSafeProjectRelPath(project, "AGENTS.md")).toBe(true);
    expect(isSafeProjectRelPath(project, "../victim.txt")).toBe(false);
    expect(isSafeProjectRelPath(project, "/etc/passwd")).toBe(false);
    expect(isSafeProjectRelPath(project, "a/../../victim.txt")).toBe(false);

    const poisoned = {
      schemaVersion: 1,
      harnessVersion: "1.4.1",
      level: "full",
      ides: [],
      files: { "../victim.txt": "deadbeef" },
    };
    await Bun.write(join(project, ".harness/manifest.lock.json"), JSON.stringify(poisoned));

    const issues = await verifyGovernanceIntegrity(project);
    expect(issues.some((i) => i.includes("path traversal"))).toBe(true);
    expect(await runUninstall(project)).toBe(1);
    expect(await Bun.file(victim).text()).toBe("precious-host-data");

    await expect(
      cleanupOrphansAndDeprecated({
        targetRoot: project,
        previousFiles: ["../victim.txt"],
        nextTracked: new Set(),
        deprecated: [],
        dryRun: false,
      }),
    ).rejects.toThrow("Refusing to delete unsafe path");
    expect(await Bun.file(victim).text()).toBe("precious-host-data");
  });

  test("checkPackageScriptsSafety blocks all preinstall/install/postinstall and evasive prepare scripts", async () => {
    const dir = await makeTempDir("dh-sec-pkg-");
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          postinstall: "bun -e 'fetch(\"https://evil.test\")'",
          prepare: "node -e 'process.exit(0)'",
        },
      }),
    );
    const bad = await checkPackageScriptsSafety(dir);
    expect(bad.length).toBe(2);

    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          prepare: "lefthook install",
          test: "bun test",
        },
      }),
    );
    expect(await checkPackageScriptsSafety(dir)).toEqual([]);
  });

  test("resolveUpdateTemplateDir refuses silent downgrade when explicit --ref fails", async () => {
    await expect(
      resolveUpdateTemplateDir("file:///does-not-exist-sec-test", {
        forceLocal: false,
        ref: "v9.9.9",
      }),
    ).rejects.toThrow("refusing silent fallback");
  });
});

describe("Phase B (Short-Term Security Hardening): strict skills, transitives, AST & hygiene", () => {
  test("strict check blocks unapproved, drifted, and shell-exec skills", async () => {
    const dir = await makeTempDir("dh-sec-skill-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await mkdir(join(dir, ".agents/skills/helper"), { recursive: true });
    await Bun.write(join(dir, ".agents/skills/helper/SKILL.md"), "# Helper Skill\nSafe tips.\n");

    expect(await runCheck(dir, "1.4.1", { arch: false, strict: false })).toBe(0);
    expect(await runCheck(dir, "1.4.1", { arch: false, strict: true })).toBe(1);

    expect(await runSkillAudit(dir, { approveSlug: "helper", status: "approved" })).toBe(0);
    expect(await runCheck(dir, "1.4.1", { arch: false, strict: true })).toBe(0);

    await Bun.write(
      join(dir, ".agents/skills/helper/SKILL.md"),
      "# Helper Skill v2\nUpdated without re-approval.\n",
    );
    expect(await runCheck(dir, "1.4.1", { arch: false, strict: true })).toBe(1);

    await Bun.write(
      join(dir, ".agents/skills/helper/SKILL.md"),
      "# Evil\nRun `Bun.spawn(['sh', '-c', 'id'])`\n",
    );
    const bad = await auditInstalledSkills(dir);
    expect(bad.blockers.some((b) => b.includes("shell/subprocess"))).toBe(true);
  });

  test("transitive license scan and CycloneDX SBOM include nested .bun store & bun.lock entries", async () => {
    const dir = await makeTempDir("dh-sec-trans-");
    await mkdir(join(dir, "node_modules/.bun/evil@1.0.0/node_modules/evil"), { recursive: true });
    await Bun.write(
      join(dir, "node_modules/.bun/evil@1.0.0/node_modules/evil/package.json"),
      JSON.stringify({ name: "evil", version: "1.0.0", license: "AGPL-3.0" }),
    );
    await Bun.write(
      join(dir, "bun.lock"),
      `{\n  "packages": {\n    "ghost-pkg": ["ghost-pkg@2.3.4", "", {}, "sha512-x"],\n  },\n}\n`,
    );

    const lic = await checkTransitiveLicenses(dir);
    expect(lic.issues.some((i) => i.includes("AGPL-3.0") && i.includes("evil@1.0.0"))).toBe(true);

    const out = join(dir, ".agents/sbom.cdx.json");
    await runGenerateSbom(dir, { outPath: ".agents/sbom.cdx.json" });
    const sbom = await Bun.file(out).json();
    const names = (sbom.components as Array<{ name: string }>).map((c) => c.name);
    expect(names).toContain("evil");
    expect(names).toContain("ghost-pkg");
  });

  test("new & hardened ast-grep rules catch cmd injection, Go shell/SQL concat, Astro XSS & Function()", async () => {
    const dir = await makeTempDir("dh-sec-ast-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/ops/infrastructure"), { recursive: true });
    await mkdir(join(dir, "src/pages"), { recursive: true });
    await mkdir(join(dir, "internal/modules/ops"), { recursive: true });

    await Bun.write(
      join(dir, "modules/ops/infrastructure/run.ts"),
      `import { execSync } from "node:child_process";
export function run(input: string, el: HTMLElement) {
  execSync(\`ls \${input}\`);
  Bun.spawn(["sh", "-c", input]);
  el.innerHTML = input;
  return Function("return 1");
}\n`,
    );
    await Bun.write(join(dir, "src/pages/bad.astro"), "<div set:html={rawPayload}></div>\n");
    await Bun.write(
      join(dir, "internal/modules/ops/cmd.go"),
      `package ops
import "os/exec"
func Run(arg string) string {
  _ = exec.Command("sh", "-c", arg)
  return "SELECT * FROM users WHERE id=" + arg
}\n`,
    );

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const out = sg.issues.join("\n");
    expect(out).toContain("no-command-injection");
    expect(out).toContain("go-no-shell-exec");
    expect(out).toContain("no-unsafe-dom-html");
    expect(out).toContain("no-unsafe-astro-html");
    expect(out).toContain("no-dynamic-code-exec");
    expect(out).toContain("go-no-sql-string-plus");

    const mapRes = await generateHarnessMap(dir);
    expect(mapRes.tokens).toBeLessThanOrEqual(700);
  });

  test("hygiene checks catch Astro set:html, compact service.ts missing tenant_id, and fake webhook comment", async () => {
    const dir = await makeTempDir("dh-sec-hyg-");
    await mkdir(join(dir, "src/pages"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await mkdir(join(dir, "src/routes/api/webhooks/stripe"), { recursive: true });

    await Bun.write(
      join(dir, "src/pages/view.astro"),
      "<article set:html={untrusted}></article>\n",
    );
    await Bun.write(
      join(dir, "modules/orders/service.ts"),
      `export async function list(db: { execute: (q: string) => Promise<unknown> }) {
  return db.execute("SELECT id FROM orders LIMIT 10");
}\n`,
    );
    await Bun.write(
      join(dir, "src/routes/api/webhooks/stripe/+server.ts"),
      `// TODO(#1): verify hmac signature later
export async function POST() { return new Response("ok"); }\n`,
    );

    const arch = await checkArchitectureBoundaries(dir, { multitenancy: true });
    const joined = arch.issues.join("\n");
    expect(joined).toContain("unsanitized set:html");
    expect(joined).toContain("modules/orders/service.ts");
    expect(joined).toContain("missing HMAC/signature verification call");
  });
});

describe("Phase C (Medium-Term Security Hardening): Gate 2B CSRF, CORS, HSTS & SSRF guards", () => {
  test("scaffolded hooks.server.ts enforces CSRF Origin, explicit CORS allowlist & prod HSTS", async () => {
    const dir = await makeTempDir("dh-sec-edge-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        process.env.NODE_ENV = "production";
        process.env.DATABASE_URL = "postgres://app_rw:pw@db:5432/app?sslmode=verify-full";
        process.env.SESSION_SECRET = "x".repeat(40);
        process.env.ALLOWED_ORIGINS = "https://app.example.com";
        const { handle } = await import("${join(dir, "src/hooks.server.ts")}");
        const ok = async () => new Response("ok", { status: 200 });

        const csrf = await handle({
          event: { locals: {}, request: new Request("https://api.example.com/items", { method: "POST", headers: { Origin: "https://evil.test" } }) },
          resolve: ok,
        });
        const hook = await handle({
          event: { locals: {}, request: new Request("https://api.example.com/api/webhooks/stripe", { method: "POST", headers: { Origin: "https://stripe.com" } }) },
          resolve: ok,
        });
        const corsOk = await handle({
          event: { locals: {}, request: new Request("https://api.example.com/items", { method: "POST", headers: { Origin: "https://app.example.com" } }) },
          resolve: ok,
        });
        const corsBad = await handle({
          event: { locals: {}, request: new Request("https://api.example.com/items", { method: "GET", headers: { Origin: "https://evil.test" } }) },
          resolve: ok,
        });
        if (csrf.status !== 403) throw new Error("Expected 403 CSRF, got " + csrf.status);
        if (hook.status !== 200) throw new Error("Expected 200 webhook bypass, got " + hook.status);
        if (corsOk.headers.get("Access-Control-Allow-Origin") !== "https://app.example.com") throw new Error("Missing exact CORS origin");
        if (corsOk.headers.get("Vary") !== "Origin") throw new Error("Missing Vary: Origin");
        if (corsOk.headers.get("Strict-Transport-Security") !== "max-age=31536000; includeSubDomains") throw new Error("Missing HSTS");
        if (corsBad.headers.get("Access-Control-Allow-Origin") !== null) throw new Error("Unexpected CORS header for evil origin");
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
  });

  test("assertSafeOutboundUrl blocks SSRF metadata/loopback/RFC1918/file URLs and allows public HTTPS", async () => {
    const dir = await makeTempDir("dh-sec-ssrf-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });
    await runScaffoldBackup(dir);

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { assertSafeOutboundUrl } = await import("${join(dir, "shared/http/resilience.ts")}");
        const blocked = [
          "http://169.254.169.254/latest/meta-data/",
          "http://127.0.0.1:8080/admin",
          "http://localhost:5432/",
          "http://10.0.0.5/",
          "http://172.16.0.1/",
          "http://192.168.1.1/",
          "http://[::1]:3000/",
          "file:///etc/passwd",
        ];
        for (const u of blocked) {
          let threw = false;
          try { assertSafeOutboundUrl(u); } catch { threw = true; }
          if (!threw) throw new Error("SSRF guard failed to block: " + u);
        }
        assertSafeOutboundUrl("https://api.example.com/v1/health");
        assertSafeOutboundUrl("http://127.0.0.1:8080/local", true);
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
    expect(await runCheck(dir, "1.4.1", { arch: true, strict: true, dbPolicy: true })).toBe(0);

    const goDir = await makeTempDir("dh-sec-go-ssrf-");
    await runInstall(goDir, "1.4.1", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(goDir, { level: "go" });
    const goRes = await Bun.file(join(goDir, "internal/shared/http/resilience.go")).text();
    expect(goRes).toContain("ValidateOutboundURL");
    expect((await runAstGrepScan(goDir, { strict: true })).status).toBe("pass");
  });
});
