import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkArchitectureBoundaries, detectModuleCycles } from "../bin/lib/arch-scan.ts";
import { resolveAstGrepBinary, runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runProcess } from "../bin/lib/exec.ts";
import { extractFrontmatterReferences, extractPromptWriteLists } from "../bin/lib/frontmatter.ts";
import {
  ensureMandatoryGitignoreEntries,
  evaluateGitignoreDirectoryStatus,
  pathExists,
  runInstall,
  runUpdate,
} from "../bin/lib/fs-ops.ts";
import {
  isValidPinnedRef,
  pickHighestSemverTag,
  resolveUpdateTemplateDir,
} from "../bin/lib/git-ref.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import {
  extractMarkdownSectionRanges,
  parseAstGrepRuleSummary,
} from "../bin/lib/harness-map-parse.ts";
import { PACKAGE_ROOT, readManifest } from "../bin/lib/manifest.ts";
import { extractGoImports } from "../bin/lib/scan-go.ts";
import { extractTsImports } from "../bin/lib/scan-ts.ts";
import { hasUnsanitizedSvelteHtml } from "../bin/lib/scan-ts-hygiene.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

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

describe("dev-harness core runtime, AST rules & security unit tests", () => {
  test("Q-01: runProcess executes commands and terminates hanging processes on timeout", async () => {
    const ok = await runProcess(["bun", "--version"]);
    expect(ok.exitCode).toBe(0);
    expect(ok.timedOut).toBe(false);

    const slow = await runProcess(["bun", "-e", "await Bun.sleep(5000)"], { timeoutMs: 80 });
    expect(slow.timedOut).toBe(true);
    expect(slow.exitCode).toBe(124);
    expect(slow.stderr).toContain("timed out");
  });

  test("Q-01: pathExists returns false on ENOENT and rethrows non-ENOENT errors", async () => {
    const dir = await createTempDir("path-exists");
    expect(await pathExists(join(dir, "missing.txt"))).toBe(false);

    const regularFile = join(dir, "file.txt");
    await Bun.write(regularFile, "hello");
    expect(await pathExists(regularFile)).toBe(true);
    await expect(pathExists(join(regularFile, "impossible-child"))).rejects.toThrow();
  });

  test("EC-01: pinned ref validation rejects floating branches and picks highest SemVer", async () => {
    expect(isValidPinnedRef("v1.2.3")).toBe(true);
    expect(isValidPinnedRef("v0.2.0-beta.1")).toBe(true);
    expect(isValidPinnedRef("11d5960a326750d5838078e36cf38b85af677262")).toBe(true);
    expect(isValidPinnedRef("main")).toBe(false);
    expect(pickHighestSemverTag(["v0.1.0", "v1.0.0-rc.1", "v1.0.0", "v0.9.5"])).toBe("v1.0.0");
    expect(pickHighestSemverTag(["v1.0.0-alpha.1", "v1.0.0-beta.1"])).toBe("v1.0.0-beta.1");
    expect(pickHighestSemverTag([])).toBeNull();

    const dir = await createTempDir("pinned-ref");
    await runInstall(dir, "0.4.0");
    await expect(
      runUpdate(dir, "0.4.0", "https://example.invalid/repo.git", {
        forceLocal: false,
        ref: "main",
      }),
    ).rejects.toThrow("never a floating branch");
  });

  test("git-ref: resolveUpdateTemplateDir resolves local pinned tag & SHA and falls back on error", async () => {
    const repo = await createTempDir("git-remote");
    await mkdir(join(repo, "template"), { recursive: true });
    await Bun.write(join(repo, "template/AGENTS.md"), "# Remote Template\n");
    await runProcess(["git", "init", "--quiet"], { cwd: repo });
    await runProcess(["git", "config", "user.email", "ci@example.com"], { cwd: repo });
    await runProcess(["git", "config", "user.name", "CI"], { cwd: repo });
    await runProcess(["git", "config", "commit.gpgsign", "false"], { cwd: repo });
    await runProcess(["git", "add", "."], { cwd: repo });
    const committed = await runProcess(["git", "commit", "-m", "init", "--quiet"], { cwd: repo });
    expect(committed.exitCode).toBe(0);
    await runProcess(["git", "tag", "v0.4.0"], { cwd: repo });
    const sha = (await runProcess(["git", "rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    const repoUrl = pathToFileURL(repo).href;

    const byTag = await resolveUpdateTemplateDir(repoUrl, { forceLocal: false });
    expect(byTag.sourceLabel).toContain("v0.4.0");
    await byTag.cleanup();

    const bySha = await resolveUpdateTemplateDir(repoUrl, { forceLocal: false, ref: sha });
    expect(bySha.sourceLabel).toContain(sha);
    await bySha.cleanup();

    await expect(
      resolveUpdateTemplateDir("file:///nonexistent-repo-for-test", {
        forceLocal: false,
        ref: "v0.4.0",
      }),
    ).rejects.toThrow("refusing silent fallback");

    const fallback = await resolveUpdateTemplateDir("file:///nonexistent-repo-for-test", {
      forceLocal: false,
    });
    expect(fallback.sourceLabel).toContain("no remote SemVer tag available");
    await fallback.cleanup();
  });

  test("EC-02: real ast-grep resolves cleanly and catches TS, Svelte & v0.4.0 quality rules", async () => {
    const dir = await createTempDir("ast-grep-real");
    await runInstall(dir, "0.4.0");
    expect(await resolveAstGrepBinary(dir)).not.toBeNull();

    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "modules/users/application"), { recursive: true });
    await Bun.write(
      join(dir, "src/routes/Page.svelte"),
      `<script lang="ts">\nimport { getUser } from "$modules/users";\n</script>\n<div>{@html raw}</div>\n`,
    );
    await Bun.write(
      join(dir, "modules/users/application/service.ts"),
      [
        "export const k = Bun.env.SECRET;",
        "export const cast = (x: string) => x as unknown as number;",
        "export const req = () => fetch('https://example.com');",
        "export const tx = (db: { transaction: (fn: () => Promise<void>) => Promise<void> }) =>",
        "  db.transaction(async () => { await fetch('https://example.com', { signal: AbortSignal.timeout(1000) }); });",
        "try { console.log(k); } catch {}",
      ].join("\n"),
    );

    const res = await runAstGrepScan(dir, { strict: true });
    expect(res.status).toBe("fail");
    const out = res.issues.join("\n");
    expect(out).toContain("no-unsafe-html");
    expect(out).toContain("no-svelte-server-barrel-markup");
    expect(out).toContain("no-unsafe-double-cast");
    expect(out).toContain("no-fetch-without-signal");
    expect(out).toContain("no-io-in-db-transaction");
    expect(out).toContain("no-empty-catch");
  });

  test("ast-grep: skips when sgconfig missing and passes when changedFiles has no existing paths", async () => {
    const emptyDir = await createTempDir("ast-grep-empty");
    const skipped = await runAstGrepScan(emptyDir, { strict: false });
    expect(skipped.status).toBe("skipped");

    const installed = await createTempDir("ast-grep-changed");
    await runInstall(installed, "0.4.0");
    const res = await runAstGrepScan(installed, {
      strict: true,
      changedFiles: ["nonexistent-deleted-file.ts"],
    });
    expect(res.status).toBe("pass");
  });

  test("EC-03: blocks adversarial TS imports, Bun.env fallback, {@html}, secrets & hardcoded roles", async () => {
    const dir = await createTempDir("adversarial");
    await runInstall(dir, "0.4.0");
    await rm(join(dir, ".gitignore"));
    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "modules/auth/domain"), { recursive: true });
    await mkdir(join(dir, "modules/users/infrastructure"), { recursive: true });
    await mkdir(join(dir, "fixtures"), { recursive: true });

    await Bun.write(
      join(dir, "src/routes/+server.ts"),
      `const orm = await import("drizzle-orm");\nconst deep = await import("$modules/users/infrastructure/repo");\n`,
    );
    await Bun.write(
      join(dir, "modules/auth/domain/token.ts"),
      `export const s = Bun.env.JWT_SECRET || "hardcoded-fallback";\n`,
    );
    await Bun.write(join(dir, "src/routes/+page.svelte"), `<div>{@html attackerPayload}</div>\n`);
    const syntheticApiKey = `${"sk"}-1234567890abcdefghijklmnop`;
    const syntheticPgUri = `${"postgres"}://admin:supersecret@prod.db:5432/app`;
    await Bun.write(
      join(dir, "modules/users/infrastructure/repo.test.ts"),
      `const k = "${syntheticApiKey}";\n`,
    );
    await Bun.write(join(dir, "fixtures/creds.ts"), `export const db = "${syntheticPgUri}";\n`);
    await Bun.write(
      join(dir, "modules/users/infrastructure/repo.ts"),
      `export const c = (role: string, q: string) => role === "admin" ? db.execute("SELECT * FROM u WHERE id=" + q) : null;\n`,
    );

    const joined = (await checkArchitectureBoundaries(dir)).issues.join("\n");
    expect(joined).toContain("forbidden ORM import in src/");
    expect(joined).toContain("forbidden deep import into module 'users/infrastructure'");
    expect(joined).toContain("hardcoded secret fallback detected");
    expect(joined).toContain("unsanitized {@html} detected");
    expect(joined).toContain("potential literal OpenAI/API key detected");
    expect(joined).toContain("potential literal Postgres credential URI detected");
    expect(joined).toContain("hardcoded role check detected");
    expect(await runCheck(dir, "0.4.0", { arch: true, strict: true })).toBe(1);
  });

  test("EC-05: install merges .gitignore, deploys shift-left files & update preserves custom hooks", async () => {
    const dir = await createTempDir("shift-left-install");
    await Bun.write(join(dir, ".gitignore"), "custom-output/\n");
    await runInstall(dir, "0.4.0");

    const gi = await Bun.file(join(dir, ".gitignore")).text();
    expect(gi).toContain("custom-output/");
    expect(evaluateGitignoreDirectoryStatus(gi, ".agents")).toBe(true);
    expect(evaluateGitignoreDirectoryStatus(gi, "docs/raw/private")).toBe(true);
    expect(evaluateGitignoreDirectoryStatus(gi, ".env")).toBe(true);
    expect(await ensureMandatoryGitignoreEntries(dir)).toBe(false);

    await Bun.write(join(dir, "lefthook.yml"), "# custom project hooks\n");
    await runUpdate(dir, "0.4.0", "https://example.invalid/repo.git", { forceLocal: true });
    expect(await Bun.file(join(dir, "lefthook.yml")).text()).toBe("# custom project hooks\n");
    expect(await runCheck(dir, "0.4.0", { arch: true, strict: true })).toBe(0);
  });

  test("EC-06: verify-diff enforces agent scope and blocks destructive SQL & auth edits", async () => {
    const dir = await createTempDir("verify-diff");
    await runInstall(dir, "0.4.0");

    expect(await runVerifyDiff(dir, { agent: "UNKNOWN_AGENT" })).toBe(1);
    expect(await runVerifyDiff(dir, { agent: "SA_BUILDER" })).toBe(1);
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
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["modules/orders/infrastructure/migration.sql"],
        diffText: "+DROP TABLE schema_orders.orders;",
      }),
    ).toBe(1);
  });

  test("EC-06: verify-diff requires --approved-escalation for sensitive auth foundations", async () => {
    const dir = await createTempDir("verify-diff-escalation");
    await runInstall(dir, "0.4.0");
    const prevCi = process.env.CI;
    delete process.env.CI;
    try {
      expect(
        await runVerifyDiff(dir, {
          agent: "SA_BUILDER",
          files: ["shared/auth/context.ts"],
          diffText: "+export const x = 1;",
        }),
      ).toBe(1);
      expect(
        await runVerifyDiff(dir, {
          agent: "SA_BUILDER",
          files: ["shared/auth/context.ts"],
          diffText: "+export const x = 1;",
          approvedEscalation: "INC-101",
          reason: "Emergency session token hotfix",
        }),
      ).toBe(0);
      expect(await Bun.file(join(dir, ".harness/memory/escalations/INC-101.json")).exists()).toBe(
        true,
      );
      expect(
        await runVerifyDiff(dir, {
          agent: "SA_BUILDER",
          files: ["shared/auth/context.ts"],
          diffText: "+export const x = 1;",
          approvedEscalation: "not-a-ticket",
        }),
      ).toBe(1);
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
    }
  });

  test("Q-01: verify-diff handles unborn HEAD git repository cleanly", async () => {
    const dir = await createTempDir("unborn-head");
    await runInstall(dir, "0.4.0");
    await runProcess(["git", "init", "--quiet"], { cwd: dir });
    await mkdir(join(dir, "src/routes"), { recursive: true });
    await Bun.write(join(dir, "src/routes/+page.svelte"), "<p>Hi</p>\n");

    expect(
      await runVerifyDiff(dir, {
        agent: "SA3_DESIGN",
      }),
    ).toBe(1);
  });

  test("parsers: manifest, TS/Go imports, cycle detection & unified frontmatter helpers", async () => {
    const manifest = await readManifest();
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);

    expect(
      extractTsImports('import a from "x";\nimport "y";\nconst z = await import("z");'),
    ).toEqual(["x", "y", "z"]);
    expect(extractGoImports('import "fmt"\nimport (\n  "os"\n)')).toEqual(["fmt", "os"]);
    expect(hasUnsanitizedSvelteHtml("{@html sanitizeHtml(a)}")).toBe(false);
    expect(hasUnsanitizedSvelteHtml("{@html unsanitized}")).toBe(true);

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
  });

  test("harness-map: extracts real Markdown section ranges (ignoring fences) & AST rule metadata", async () => {
    const sample = [
      "# Top",
      "## 1. Real Section",
      "```md",
      "## Fake Heading Inside Fence",
      "```",
      "### 1.1 Subtopic",
      "body",
      "## 2. Second",
      "end",
    ].join("\n");
    const ranges = extractMarkdownSectionRanges(sample);
    expect(ranges.map((r) => [r.startLine, r.endLine])).toEqual([
      [2, 7],
      [6, 7],
      [8, 9],
    ]);
    for (const r of ranges) expect(r.startLine).toBeLessThanOrEqual(r.endLine);

    const rule = parseAstGrepRuleSummary(
      "id: no-demo\nlanguage: typescript\nfiles:\n  - src/**/*.ts\nrule:\n  kind: call\n",
    );
    expect(rule).toEqual({ id: "no-demo", language: "ts", files: ["src/**/*.ts"] });
  });

  test("harness-map: generates compact <=700-token map with verified line ranges & --self graph", async () => {
    const dir = await createTempDir("harness-map");
    await runInstall(dir, "1.0.0");

    const res = await generateHarnessMap(dir, { now: new Date("2026-12-23T00:00:00Z") });
    expect(res.tokens).toBeLessThanOrEqual(700);
    expect(res.subagents).toBe(7);
    expect(res.rules).toBeGreaterThanOrEqual(20);

    const mapText = await Bun.file(res.outputPath).text();
    expect(mapText).toContain("L3 on-demand");
    expect(mapText).toContain("SA_BUILDER");
    const archLines = (await Bun.file(join(dir, ".harness/contracts/ARCHITECTURE.md")).text())
      .replace(/\r\n/g, "\n")
      .split("\n");
    const archRow = mapText.split("\n").find((l) => l.startsWith("|c/ARCHITECTURE.md|")) ?? "";
    for (const match of archRow.matchAll(/:(\d+)-(\d+)/g)) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      expect(start).toBeLessThanOrEqual(end);
      expect(archLines[start - 1]).toMatch(/^#{2,3}\s+/);
    }

    const selfDir = await createTempDir("harness-map-self");
    await mkdir(join(selfDir, "bin/lib"), { recursive: true });
    await Bun.write(
      join(selfDir, "bin/lib/manifest.ts"),
      'export const p = ".harness/AGENT.md";\n',
    );
    await runInstall(join(selfDir, "template"), "1.0.0");
    const selfRes = await generateHarnessMap(selfDir, {
      now: new Date("2026-12-23T00:00:00Z"),
      selfMode: true,
    });
    expect(selfRes.selfMode).toBe(true);
    expect(await Bun.file(selfRes.outputPath).text()).toContain("Meta-Repo CLI Graph");
    expect(PACKAGE_ROOT.length).toBeGreaterThan(0);
  });
});
