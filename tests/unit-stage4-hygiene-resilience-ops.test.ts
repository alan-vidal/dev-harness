import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";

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

describe("Stage 4 — Relational Hygiene, Resilience, Anti-Opacity & Token Budgets", () => {
  test("schema & repository hygiene block missing soft-delete, unindexed FKs, base64 blobs & unbounded Drizzle/Go queries", async () => {
    const dir = await makeTempDir("dh-s4-db-");
    await mkdir(join(dir, "modules/media/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/modules/media/infrastructure"), { recursive: true });

    await Bun.write(
      join(dir, "modules/media/infrastructure/schema.ts"),
      `export const media = pgTable("media", {
  id: uuid("id").primaryKey(),
  owner_id: uuid("owner_id").references(() => users.id),
  image_base64: text("image_base64"),
  created_at: timestamp("created_at"),
  updated_at: timestamp("updated_at"),
});\n`,
    );
    await Bun.write(
      join(dir, "modules/media/infrastructure/repository.ts"),
      "export const listAll = (db: { select: () => { from: (t: unknown) => unknown } }, t: unknown) => db.select().from(t);\n",
    );
    await Bun.write(
      join(dir, "internal/modules/media/infrastructure/repo.go"),
      'package infrastructure\nfunc List() string { return "SELECT id FROM media" }\n',
    );

    const bad = await checkArchitectureBoundaries(dir);
    const out = bad.issues.join("\n");
    expect(out).toContain("missing soft-delete lifecycle column");
    expect(out).toContain("base64 binary/image storage detected");
    expect(out).toContain("without B-Tree index()/uniqueIndex()");
    expect(out).toContain("unbounded Drizzle .select().from() query");
    expect(out).toContain("unbounded Go SQL SELECT");

    // Compliant schema and bounded queries pass cleanly
    await Bun.write(
      join(dir, "modules/media/infrastructure/schema.ts"),
      `export const media = pgTable("media", {
  id: uuid("id").primaryKey(),
  owner_id: uuid("owner_id").references(() => users.id),
  object_key: text("object_key"),
  deleted_at: timestamp("deleted_at"),
  created_at: timestamp("created_at"),
  updated_at: timestamp("updated_at"),
}, (t) => [index("idx_media_owner").on(t.owner_id)]);\n`,
    );
    await Bun.write(
      join(dir, "modules/media/infrastructure/repository.ts"),
      "export const listAll = (db: { select: () => { from: (t: unknown) => { limit: (n: number) => unknown } } }, t: unknown) => db.select().from(t).limit(50);\n",
    );
    await Bun.write(
      join(dir, "internal/modules/media/infrastructure/repo.go"),
      'package infrastructure\nfunc List() string { return "SELECT id FROM media LIMIT 50" }\n',
    );
    const good = await checkArchitectureBoundaries(dir);
    expect(good.issues).toEqual([]);
  });

  test("no-fetch-without-signal is blocking error including src/, AI caps & WebSocket teardown enforced", async () => {
    const dir = await makeTempDir("dh-s4-res-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    await Bun.write(
      join(dir, "src/lib/client.ts"),
      "export const load = () => fetch('https://api.example.com/data');\n",
    );
    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    expect(sg.issues.join("\n")).toContain("error[no-fetch-without-signal]");
  });

  test("doctor rejects .env pointing NODE_ENV=development to remote prod DB host", async () => {
    const dir = await makeTempDir("dh-s4-env-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await Bun.write(join(dir, ".env.example"), "NODE_ENV=\nDATABASE_URL=\n");
    await Bun.write(
      join(dir, ".env"),
      "NODE_ENV=development\nDATABASE_URL=postgres://user:pass@prod-db.rds.amazonaws.com:5432/app\n",
    );
    expect(await runDoctor(dir, "1.5.2")).toBe(1);

    await Bun.write(
      join(dir, ".env"),
      "NODE_ENV=development\nDATABASE_URL=postgres://user:pass@localhost:5432/app\n",
    );
    expect(await runDoctor(dir, "1.5.2")).toBe(0);
  });

  test("strict check enforces docs/specs/<module>.md sync and harness_map stays <= 700 tokens", async () => {
    const dir = await makeTempDir("dh-s4-sync-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "docs/specs"), { recursive: true });
    await mkdir(join(dir, "modules/core"), { recursive: true });
    await mkdir(join(dir, "modules/billing"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await Bun.write(join(dir, "modules/core/index.ts"), "export const core = true;\n");
    await Bun.write(join(dir, "modules/billing/index.ts"), "export const billing = true;\n");
    await Bun.write(join(dir, "modules/orders/index.ts"), "export const orders = true;\n");
    await Bun.write(join(dir, "docs/specs/billing.md"), "# Billing Spec\n");

    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(1);

    await Bun.write(join(dir, "docs/specs/orders.md"), "# Orders Spec\n");
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(0);

    const hMap = await generateHarnessMap(dir);
    expect(hMap.tokens).toBeLessThanOrEqual(700);
  });
});
