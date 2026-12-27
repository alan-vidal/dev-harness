import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDependencyFreshness,
  findPrereleaseDependencies,
  parseBunOutdatedOutput,
} from "../bin/lib/dep-freshness.ts";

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

describe("Dependency freshness & latest-stable checks (`doctor` + `bun outdated`)", () => {
  test("parseBunOutdatedOutput detects major and minor/patch upgrades across ASCII and Unicode tables", () => {
    const sample = `
| Package          | Current | Update | Latest |
|------------------|---------|--------|--------|
| vite (dev)       | 6.3.1   | 6.3.5  | 8.0.2  |
│ zod              │ 4.0.1   │ 4.1.0  │ 4.1.0  │
`;
    const parsed = parseBunOutdatedOutput(sample);
    expect(parsed).toEqual([
      { name: "vite", current: "6.3.1", update: "6.3.5", latest: "8.0.2", isMajor: true },
      { name: "zod", current: "4.0.1", update: "4.1.0", latest: "4.1.0", isMajor: false },
    ]);
  });

  test("findPrereleaseDependencies flags beta/alpha/rc/canary versions in package.json", async () => {
    const dir = await makeTempDir("dh-pre-");
    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({
        dependencies: { zod: "^4.0.0", astro: "^6.0.0-beta.2" },
        devDependencies: { vite: "^8.0.0", vitest: "next" },
      }),
    );
    expect(await findPrereleaseDependencies(dir)).toEqual(["astro@^6.0.0-beta.2", "vitest@next"]);
  });

  test("checkDependencyFreshness handles skipped, outdated major, ok, and offline gracefully", async () => {
    const dir = await makeTempDir("dh-fresh-");
    const skipped = await checkDependencyFreshness(dir);
    expect(skipped.status).toBe("skipped");

    await Bun.write(
      join(dir, "package.json"),
      JSON.stringify({ devDependencies: { vite: "^6.0.0" } }),
    );
    await Bun.write(join(dir, "bun.lock"), "{}\n");

    const outdated = await checkDependencyFreshness(dir, {
      runOutdated: async () => ({
        exitCode: 0,
        timedOut: false,
        stdout: "| vite (dev) | 6.3.1 | 6.3.5 | 8.0.2 |\n",
        stderr: "",
      }),
    });
    expect(outdated.status).toBe("outdated");
    expect(outdated.majorUpgrades.length).toBe(1);
    expect(outdated.majorUpgrades[0]?.name).toBe("vite");

    const ok = await checkDependencyFreshness(dir, {
      runOutdated: async () => ({ exitCode: 0, timedOut: false, stdout: "", stderr: "" }),
    });
    expect(ok.status).toBe("ok");

    const offline = await checkDependencyFreshness(dir, {
      runOutdated: async () => ({
        exitCode: 1,
        timedOut: false,
        stdout: "",
        stderr: "error: DNSResolveFailed downloading package manifest vite",
      }),
    });
    expect(offline.status).toBe("offline");
  });
});
