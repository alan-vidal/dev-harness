import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCheck } from "../bin/lib/check.ts";
import { checkTokenBudgets } from "../bin/lib/check-integrity.ts";
import { runInstall, runUpdate } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { KICKOFF_REL_PATH, renderKickoffPrompt, runKickoff } from "../bin/lib/kickoff.ts";

const CLI_PATH = resolve(import.meta.dir, "../bin/cli.ts");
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

describe("Level-specific kickoff prompts (`dev-harness kickoff` + `.harness/kickoff/KICKOFF.md`)", () => {
  test("renderKickoffPrompt produces specialized L1, L2, and L3 prompts with Mermaid gate, future horizon & brownfield branch", () => {
    const l1 = renderKickoffPrompt("L1");
    expect(l1).toContain("Level 1 — Static / Landing");
    expect(l1).toContain("bunx astro check");
    expect(l1).toContain("Does NOT Alter `STACK.md`");
    expect(l1).toContain("Mermaid Information Flow Diagram");
    expect(l1).toContain("Product Horizon & Future Features");
    expect(l1).toContain("docs/IMPLEMENTATION_PLAN.md");

    const l2 = renderKickoffPrompt("L2");
    expect(l2).toContain("Level 2 — SaaS / Web App");
    expect(l2).toContain("schema_<domain>");
    expect(l2).toContain("stroke-dasharray: 5 5");
    expect(l2).toContain("dev-harness check --arch --snapshot-debt");

    const l3 = renderKickoffPrompt("L3");
    expect(l3).toContain("Level 3 — High Concurrency / AI");
    expect(l3).toContain("internal/workers/");
    expect(l3).toContain("internal/modules/ai/");
  });

  test("init deploys editable KICKOFF.md preserved on update without breaking SHA-256 check or token budgets", async () => {
    const l1Dir = await makeTempDir("dh-kickoff-l1-");
    await runInstall(l1Dir, "1.5.0", { level: "l1", ides: [] });
    const l1Kickoff = await Bun.file(join(l1Dir, KICKOFF_REL_PATH)).text();
    expect(l1Kickoff).toContain("Level 1 — Static / Landing");
    expect((await checkTokenBudgets(l1Dir)).coldStartTokens).toBeLessThanOrEqual(1000);

    const l2Dir = await makeTempDir("dh-kickoff-l2-");
    await runInstall(l2Dir, "1.5.0", { level: "full", stackLevel: "L2", ides: [] });
    const kickoffAbs = join(l2Dir, KICKOFF_REL_PATH);
    expect(await Bun.file(kickoffAbs).text()).toContain("Level 2 — SaaS / Web App");

    // User fills in brief directly in KICKOFF.md -> check --strict PASSES and update preserves it!
    const customBrief = "# Custom Filled Brief\n- Problem: Time-off & future Expenses\n";
    await Bun.write(kickoffAbs, customBrief);
    expect(await runCheck(l2Dir, "1.5.0", { arch: true, strict: true })).toBe(0);
    await runUpdate(l2Dir, "1.5.0", "https://example.invalid/r.git", { forceLocal: true });
    expect(await Bun.file(kickoffAbs).text()).toBe(customBrief);

    // Zero overhead on harness_map.md (<= 700 tokens)
    const hMap = await generateHarnessMap(l2Dir);
    expect(hMap.tokens).toBeLessThanOrEqual(700);
    expect(hMap.subagents).toBe(7);

    // CLI kickoff --write skips existing, --force --level l3 regenerates cleanly
    expect(await runKickoff(l2Dir, { write: true })).toBe(0);
    expect(await Bun.file(kickoffAbs).text()).toBe(customBrief);
    expect(await runKickoff(l2Dir, { level: "L3", write: true, force: true })).toBe(0);
    expect(await Bun.file(kickoffAbs).text()).toContain("Level 3 — High Concurrency / AI");

    // CLI stdout mode prints prompt for requested level
    const proc = Bun.spawn(["bun", CLI_PATH, "kickoff", l2Dir, "--level", "l1"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    expect(stdout).toContain("Level 1 — Static / Landing");
  });
});
