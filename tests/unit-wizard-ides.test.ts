import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheck } from "../bin/lib/check.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runIdes } from "../bin/lib/ides.ts";
import { readLockfile } from "../bin/lib/lifecycle.ts";
import {
  parseIdeChoice,
  parseLevelChoice,
  parseYesNoChoice,
  promptIdeWizard,
  promptInstallWizard,
} from "../bin/lib/wizard.ts";

const CLI_PATH = join(import.meta.dir, "../bin/cli.ts");
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runCli(args: string[], cwd: string) {
  const proc = Bun.spawn(["bun", CLI_PATH, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("Interactive wizard parsers & flows", () => {
  test("parses level, IDE, and yes/no choices cleanly", () => {
    expect(parseLevelChoice("1")).toEqual({ installLevel: "l1", stackLevel: "L1" });
    expect(parseLevelChoice("")).toEqual({ installLevel: "full", stackLevel: "L2" });
    expect(parseLevelChoice("3")).toEqual({ installLevel: "full", stackLevel: "L3" });

    expect(parseIdeChoice("")).toEqual([]);
    expect(parseIdeChoice("none")).toEqual([]);
    expect(parseIdeChoice("1, 4")).toEqual(["claude", "cursor"]);
    expect(parseIdeChoice("all")).toEqual(["claude", "gemini", "cursor", "copilot", "windsurf"]);
    expect(() => parseIdeChoice("unknown-ide")).toThrow("Unknown IDE target");

    expect(parseYesNoChoice("", false)).toBe(false);
    expect(parseYesNoChoice("y", false)).toBe(true);
    expect(parseYesNoChoice("no", true)).toBe(false);
  });

  test("promptInstallWizard handles L1 (no scaffold prompt) and L3 (with Go scaffold)", async () => {
    const l1Answers = ["1", ""];
    const l1 = await promptInstallWizard({ askFn: async () => l1Answers.shift() ?? "" });
    expect(l1).toEqual({ installLevel: "l1", stackLevel: "L1", ides: [], runScaffold: false });

    const l3Answers = ["3", "1,4", "y"];
    const l3 = await promptInstallWizard({ askFn: async () => l3Answers.shift() ?? "" });
    expect(l3).toEqual({
      installLevel: "full",
      stackLevel: "L3",
      ides: ["claude", "cursor"],
      runScaffold: true,
    });
  });

  test("promptIdeWizard returns selected IDEs", async () => {
    const picked = await promptIdeWizard(["claude"], { askFn: async () => "2,5" });
    expect(picked).toEqual(["gemini", "windsurf"]);
  });
});

describe("Post-install `ides` command & 1-step `init` CLI flow", () => {
  test("runIdes adds/removes shims, updates manifest.lock.json & preserves SHA-256 check", async () => {
    const dir = await makeTempDir("dh-ides-");
    expect(await runIdes(dir, { selection: "claude" })).toBe(1);

    await runInstall(dir, "1.3.0", { level: "full", ides: ["claude", "gemini"] });
    expect(await Bun.file(join(dir, "CLAUDE.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "GEMINI.md")).exists()).toBe(true);

    expect(await runIdes(dir, { askFn: async () => "4,5" })).toBe(0);
    expect(await Bun.file(join(dir, "CLAUDE.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, "GEMINI.md")).exists()).toBe(false);
    expect(await Bun.file(join(dir, ".cursor/rules/dev-harness.mdc")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".windsurfrules")).exists()).toBe(true);

    const lock = await readLockfile(dir);
    expect(lock?.ides).toEqual(["cursor", "windsurf"]);
    expect(await runCheck(dir, "1.3.0", { arch: false })).toBe(0);

    expect(await runIdes(dir, { selection: "none" })).toBe(0);
    expect(await Bun.file(join(dir, ".cursor/rules/dev-harness.mdc")).exists()).toBe(false);
    expect(await runCheck(dir, "1.3.0", { arch: false })).toBe(0);
  });

  test("CLI `init --level l3 --ides none --yes --scaffold` completes 1-step setup + `ides` updates post-install", async () => {
    const dir = await makeTempDir("dh-init-cli-");
    const initRes = await runCli(
      ["init", "--level", "l3", "--ides", "none", "--yes", "--scaffold"],
      dir,
    );
    expect(initRes.exitCode).toBe(0);
    expect(initRes.stdout).toContain("Generated .agents/repo_map.md");
    expect(initRes.stdout).toContain("Doctor Result:");

    const state = await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text();
    expect(state).toContain('stack_level: "L3"');
    expect(await Bun.file(join(dir, "internal/shared/http/server.go")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".agents/harness_map.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "CLAUDE.md")).exists()).toBe(false);

    const idesRes = await runCli(["ides", "claude,cursor"], dir);
    expect(idesRes.exitCode).toBe(0);
    expect(await Bun.file(join(dir, "CLAUDE.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".cursor/rules/dev-harness.mdc")).exists()).toBe(true);

    const checkRes = await runCli(["check", "--arch", "--strict"], dir);
    expect(checkRes.exitCode).toBe(0);
  });
});
