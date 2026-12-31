import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { parseAstGrepRuleSummaries } from "../bin/lib/harness-map-parse.ts";
import { runScaffoldCutover } from "../bin/lib/scaffold.ts";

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

describe("Audit Stage 1 — Quick Wins", () => {
  test("ID-04 & ID-15: template CI builds before bundle check, does not swallow golangci-lint, uses local doctor bin", async () => {
    const ci = await Bun.file(join(ROOT, "template/.github/workflows/ci.yml")).text();
    const buildIdx = ci.indexOf("Build production client bundle");
    const budgetIdx = ci.indexOf("Verify client bundle budget");
    expect(buildIdx).toBeGreaterThan(-1);
    expect(budgetIdx).toBeGreaterThan(buildIdx);
    expect(ci).not.toContain("golangci-lint run || go vet");
    expect(ci).toContain("if command -v golangci-lint >/dev/null 2>&1; then");
    expect(ci).toContain("node_modules/.bin/dev-harness doctor --strict");
    expect(ci).toContain("oasdiff not installed");

    const dir = await makeTempDir("dh-s1-zap-");
    await runInstall(dir, "1.5.2", { level: "full", codeowner: "@acme/ops", ides: [] });
    await runScaffoldCutover(dir, { provider: "aws" });
    const stagingWf = await Bun.file(join(dir, ".github/workflows/staging-verify.yml")).text();
    expect(stagingWf).not.toContain("zap-report.json || true");
    expect(stagingWf).toContain("ZAP_EXIT=$?");
    expect(stagingWf).toContain('if [ "$ZAP_EXIT" -eq 1 ] || [ "$ZAP_EXIT" -ge 3 ]; then');
  });

  test("ID-06: root CODEOWNERS protects bunfig/gitleaks/knip/AGENTS and release.yml adds env gate & Semgrep", async () => {
    const co = await Bun.file(join(ROOT, ".github/CODEOWNERS")).text();
    for (const entry of ["/bunfig.toml", "/.gitleaks.toml", "/knip.json", "/AGENTS.md"]) {
      expect(co).toContain(entry);
    }
    const rel = await Bun.file(join(ROOT, ".github/workflows/release.yml")).text();
    expect(rel).toContain("environment: release");
    expect(rel).toContain("semgrep/semgrep-action@");
    expect(rel).toContain("bun run check:governance");
  });

  test("ID-11: harness_map indexes all multi-doc ast-grep rules and stays <= 700 tokens", async () => {
    const multiDoc = [
      "id: first-rule",
      "language: typescript",
      "files:",
      "  - src/**/*.ts",
      "---",
      "id: second-rule",
      "language: html",
      "files:",
      "  - src/**/*.svelte",
    ].join("\n");
    const parsed = parseAstGrepRuleSummaries(multiDoc);
    expect(parsed.map((p) => p.id)).toEqual(["first-rule", "second-rule"]);

    const dir = await makeTempDir("dh-s1-hmap-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    const res = await generateHarnessMap(dir);
    expect(res.rules).toBeGreaterThanOrEqual(50);
    expect(res.tokens).toBeLessThanOrEqual(700);
  });

  test("ID-13: orphan deprecated files removed and governance docs aligned", async () => {
    expect(await Bun.file(join(ROOT, "template/docs/wiki/log.md")).exists()).toBe(false);
    expect(await Bun.file(join(ROOT, "template/.harness/memory/CURRENT_HANDOFF.md")).exists()).toBe(
      false,
    );
    const tplAgents = await Bun.file(join(ROOT, "template/AGENTS.md")).text();
    expect(tplAgents).toContain("DATABASE_BACKUP.md");
    const tplAgentMd = await Bun.file(join(ROOT, "template/.harness/AGENT.md")).text();
    expect(tplAgentMd).toContain("5-lane execution");
    expect(tplAgentMd).toContain("INCIDENT_PATH");
    expect(tplAgentMd).toContain("REFACTOR_PATH");
    const readme = await Bun.file(join(ROOT, "README.md")).text();
    expect(readme).toContain("`ci-watch`");
    expect(readme).toContain("--cutover");
    expect(readme).not.toContain("6 SSOT contracts");
  });

  test("ID-05 & ID-14: root AGENTS.md exists and package.json exposes unified harness:check scripts", async () => {
    const rootAgents = await Bun.file(join(ROOT, "AGENTS.md")).text();
    expect(rootAgents.split("\n").length).toBeLessThanOrEqual(60);
    expect(rootAgents).toContain("harness:check");
    const pkg = await Bun.file(join(ROOT, "package.json")).json();
    expect(typeof pkg.scripts["harness:check:fast"]).toBe("string");
    expect(typeof pkg.scripts["harness:check"]).toBe("string");
    expect(typeof pkg.scripts["check:governance"]).toBe("string");
    expect(typeof pkg.scripts["hooks:install"]).toBe("string");
  });
});
