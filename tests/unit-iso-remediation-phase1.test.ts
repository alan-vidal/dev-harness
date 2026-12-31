import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runDoctor } from "../bin/lib/doctor.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runScaffoldBackup, runScaffoldCutover, runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { runVerifyDiff } from "../bin/lib/verify-diff.ts";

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

describe("ISO Remediation Phase 1 — Critical blockers & quick wins", () => {
  test("H-01: cloud-verify --dry-run --write-attestation never marks checks verified", async () => {
    const dir = await makeTempDir("dh-iso-p1-h01-");
    await runInstall(dir, "1.5.2", { level: "full", codeowner: "@acme/ops", ides: [] });
    await runScaffoldBackup(dir);
    await runScaffoldCutover(dir, { provider: "aws" });

    const res = Bun.spawnSync(
      [
        "bun",
        join(dir, "scripts/cloud-verify.ts"),
        "--provider",
        "aws",
        "--dry-run",
        "--write-attestation",
      ],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
    expect(res.exitCode).toBe(0);
    expect(new TextDecoder().decode(res.stdout)).toContain("Skipping prod-readiness.json");

    const ledger = await Bun.file(join(dir, ".harness/memory/prod-readiness.json")).json();
    expect(ledger.checks.wormObjectLock.status).toBe("pending");
    expect(ledger.checks.pitrContinuousArchiving.status).toBe("pending");
    expect(await runCheck(dir, "1.5.2", { arch: false, dbPolicy: true, prod: true })).toBe(1);
  });

  test("H-02 & H-06: Go middleware hardens RateLimit/MaxBodyBytes and TS hooks reject oversized bodies with 413", async () => {
    const goDir = await makeTempDir("dh-iso-p1-go-");
    await runInstall(goDir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(goDir, { level: "go" });

    const secGo = await Bun.file(join(goDir, "internal/transport/middleware/security.go")).text();
    expect(secGo).toContain("net.SplitHostPort");
    expect(secGo).toContain("maxBuckets = 10_000");
    expect(secGo).toContain("func MaxBodyBytes");
    expect(secGo).toContain("http.MaxBytesReader");

    const tsDir = await makeTempDir("dh-iso-p1-ts-");
    await runInstall(tsDir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(tsDir, { level: "ts" });

    const bodyCheck = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        process.env.DATABASE_URL = "postgres://app_rw:pw@localhost:5432/app";
        process.env.SESSION_SECRET = "s".repeat(40);
        const { handle } = await import("${join(tsDir, "src/hooks.server.ts")}");
        const bigReq = new Request("http://localhost:5173/api/items", {
          method: "POST",
          headers: { "content-length": "2000000", "origin": "http://localhost:5173" },
          body: "x",
        });
        const res = await handle({
          event: { locals: {}, request: bigReq },
          resolve: async () => new Response("ok", { status: 200 }),
        });
        if (res.status !== 413) throw new Error("Expected 413, got " + res.status);
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(bodyCheck.exitCode).toBe(0);
  });

  test("H-03 & H-07: verify-diff --pr-gate blocks sensitive/migration/dep diffs with --base and Go writes L3 migration path", async () => {
    const dir = await makeTempDir("dh-iso-p1-prgate-");
    await runInstall(dir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(dir, { level: "go" });

    expect(
      await Bun.file(
        join(dir, "internal/shared/database/migrations/0000_audit_logs_partitioned.sql"),
      ).exists(),
    ).toBe(true);
    expect(
      await Bun.file(
        join(dir, "shared/database/migrations/0000_audit_logs_partitioned.sql"),
      ).exists(),
    ).toBe(false);

    const git = (...args: string[]) => {
      const r = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      if (r.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(r.stderr)}`);
      }
    };
    git("init", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test User");
    git("add", ".");
    git("commit", "-m", "chore: initial");
    const baseSha = new TextDecoder()
      .decode(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout)
      .trim();

    git("checkout", "-b", "feat/docs");
    await Bun.write(join(dir, "README.md"), "# Safe change\n");
    git("add", "README.md");
    git("commit", "-m", "docs: add readme");
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(0);

    await mkdir(join(dir, "shared/database/migrations"), { recursive: true });
    await Bun.write(join(dir, "shared/database/migrations/0001_test.sql"), "SELECT 1;\n");
    git("add", "shared/database/migrations/0001_test.sql");
    git("commit", "-m", "feat(db): touch migration");
    expect(await runVerifyDiff(dir, { prGate: true, baseRef: baseSha })).toBe(1);

    const prevCi = process.env.CI;
    const prevTicket = process.env.HARNESS_HUMAN_APPROVED_TICKET;
    try {
      process.env.CI = "true";
      process.env.HARNESS_HUMAN_APPROVED_TICKET = "SEC-77";
      expect(
        await runVerifyDiff(dir, {
          prGate: true,
          baseRef: baseSha,
          approvedEscalation: "SEC-77",
          reason: "human approved migration",
        }),
      ).toBe(0);
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      if (prevTicket === undefined) delete process.env.HARNESS_HUMAN_APPROVED_TICKET;
      else process.env.HARNESS_HUMAN_APPROVED_TICKET = prevTicket;
    }

    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["package.json"],
        diffText: '+"dependencies": {\n+  "new-dep": "^1.0.0"\n+}',
      }),
    ).toBe(1);
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["shared/auth/context.ts"],
        diffText: "+export const x = 1;",
      }),
    ).toBe(1);
    expect(
      await runVerifyDiff(dir, {
        prGate: true,
        files: ["tests/e2e/app.spec.ts"],
        diffText: "+// safe e2e test",
      }),
    ).toBe(0);
  });

  test("H-05: doctor --strict requires noFloatingPromises in biome.json", async () => {
    const dir = await makeTempDir("dh-iso-p1-biome-");
    await runInstall(dir, "1.5.2", { level: "l1", ides: [] });
    await Bun.write(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noUncheckedIndexedAccess: true,
          noImplicitOverride: true,
          noImplicitReturns: true,
          noFallthroughCasesInSwitch: true,
        },
      }),
    );
    await Bun.write(
      join(dir, "biome.json"),
      JSON.stringify({
        linter: {
          rules: {
            suspicious: { noExplicitAny: "error", noConsole: "error" },
            style: { noNonNullAssertion: "error", useDefaultSwitchClause: "error" },
            complexity: { noExcessiveCognitiveComplexity: { level: "error" } },
          },
        },
      }),
    );
    expect(await runDoctor(dir, "1.5.2", { strict: true })).toBe(1);
  });

  test("H-12: template lefthook avoids remote download by default and scopes vite-plus to staged files", async () => {
    const tplLh = await Bun.file(join(import.meta.dir, "../template/lefthook.yml")).text();
    expect(tplLh).toContain("HARNESS_ALLOW_REMOTE_PRECOMMIT");
    expect(tplLh).toContain("{staged_files}");
    expect(tplLh).toContain('"vp", "lint", ...staged');

    const rootLh = await Bun.file(join(import.meta.dir, "../lefthook.yml")).text();
    expect(rootLh).toContain("biome check --staged");
  });

  test("H-15: architecture scanner detects SELECT * in TS repo, Go repo, and sqlc SQL files", async () => {
    const dir = await makeTempDir("dh-iso-p1-selectstar-");
    await mkdir(join(dir, "modules/orders/infrastructure"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders/infrastructure"), { recursive: true });

    await Bun.write(
      join(dir, "modules/orders/infrastructure/repository.ts"),
      'export const q = (db: { execute: (s: string) => Promise<unknown> }) => db.execute("SELECT * FROM schema_orders.orders LIMIT 10");\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/infrastructure/repo.go"),
      'package infrastructure\nconst q = "SELECT * FROM orders LIMIT 10"\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/infrastructure/queries.sql"),
      "SELECT * FROM schema_orders.orders LIMIT 10;\n",
    );

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain("modules/orders/infrastructure/repository.ts:1: wildcard 'SELECT *'");
    expect(out).toContain("internal/modules/orders/infrastructure/repo.go:2: wildcard 'SELECT *'");
    expect(out).toContain(
      "internal/modules/orders/infrastructure/queries.sql:1: wildcard 'SELECT *'",
    );
  });
});
