import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { checkStrictEdgeSecurity } from "../bin/lib/scan-sql-secrets.ts";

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

describe("Stage 2 — Day-0 Runtime Foundations (TS + Go Parity)", () => {
  test("env.ts supports staging, removes bypass flags & isolates dev/test from remote prod DBs", async () => {
    const dir = await makeTempDir("dh-s2-env-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        process.env.NODE_ENV = "staging";
        process.env.DATABASE_URL = "postgres://app_rw:pw@staging-db.internal:5432/app?sslmode=verify-full";
        process.env.SESSION_SECRET = "s".repeat(40);
        const mod = await import("${join(dir, "shared/config/env.ts")}");
        if (mod.env.NODE_ENV !== "staging") throw new Error("Expected staging env");

        // Staging must enforce TLS & non-superuser
        let blocked = 0;
        for (const [envName, dsn] of [
          ["staging", "postgres://app_rw:pw@staging-db.internal:5432/app"],
          ["production", "postgres://postgres:pw@prod.db:5432/app?sslmode=verify-full"],
          ["development", "postgres://app_rw:pw@prod-db.rds.amazonaws.com:5432/app"],
          ["test", "postgres://app_rw:pw@remote.neon.tech:5432/app"],
        ]) {
          try { mod.validateProductionDatabaseUrl(dsn, "postgresql", envName); } catch { blocked++; }
        }
        if (blocked !== 4) throw new Error("Expected 4 blocked DSNs, got " + blocked);

        // Localhost and db-test allowed in dev/test
        mod.validateProductionDatabaseUrl("postgres://app_rw:pw@localhost:5432/app", "postgresql", "development");
        mod.validateProductionDatabaseUrl("postgres://app_rw:pw@db-test:5432/app", "postgresql", "test");
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);
  });

  test("logger scrubs Bearer, JWT, API keys, DB URIs & CRLF log injection in msg and meta", async () => {
    const dir = await makeTempDir("dh-s2-log-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { logger } = await import("${join(dir, "shared/logger/index.ts")}");
        const fakeJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "abcdefghijklmnop"].join(".");
        const fakeKey = "sk-" + "1234567890abcdefghijklmnop";
        logger.info("line1\\r\\nFAKE_ENTRY Bearer mysecrettoken123 " + fakeJwt, {
          nested: {
            err: new Error("failed with " + fakeKey + " postgres://u:topsecret@db/app"),
          },
        });
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const out = new TextDecoder().decode(proc.stdout);
    expect(proc.exitCode).toBe(0);
    expect(out.trim().split("\n").length).toBe(1);
    expect(out).not.toContain("mysecrettoken123");
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(out).not.toContain("topsecret");
    expect(out).toContain("Bearer [REDACTED]");
    expect(out).toContain("[REDACTED_JWT]");
    expect(out).toContain("[REDACTED_KEY]");
  });

  test("rate-limit, hooks CSRF/429/handleError, session & strict validator work end-to-end", async () => {
    const dir = await makeTempDir("dh-s2-rt-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const proc = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        process.env.NODE_ENV = "production";
        process.env.DATABASE_URL = "postgres://app_rw:pw@db:5432/app?sslmode=verify-full";
        process.env.SESSION_SECRET = "s".repeat(40);
        const { handle, handleError } = await import("${join(dir, "src/hooks.server.ts")}");
        const { parseStrictObject } = await import("${join(dir, "shared/validation/strict.ts")}");
        const sess = await import("${join(dir, "modules/core/infrastructure/session.ts")}");

        // Rate limit auth route (max 10/min)
        let saw429 = false;
        for (let i = 0; i < 12; i++) {
          const r = await handle({
            event: { locals: {}, request: new Request("https://api.example.com/api/auth/login", { method: "POST" }), getClientAddress: () => "1.2.3.4" },
            resolve: async () => new Response("ok"),
          });
          if (r.status === 429 && r.headers.get("Retry-After")) saw429 = true;
        }
        if (!saw429) throw new Error("Expected 429 rate-limit response");

        // Sec-Fetch-Site cross-site blocked even without Origin
        const cross = await handle({
          event: { locals: {}, request: new Request("https://api.example.com/orders", { method: "POST", headers: { "Sec-Fetch-Site": "cross-site" } }) },
          resolve: async () => new Response("ok"),
        });
        if (cross.status !== 403) throw new Error("Expected 403 cross-site CSRF block");

        // handleError hides stack traces
        const errOut = handleError({ error: new Error("secret sql stack"), event: { locals: { requestId: "r-1" } } });
        if (JSON.stringify(errOut).includes("secret sql stack")) throw new Error("handleError leaked internal error");

        // parseStrictObject blocks mass assignment
        let massBlocked = false;
        try { parseStrictObject({ name: "a", role: "admin" }, ["name"]); } catch { massBlocked = true; }
        if (!massBlocked) throw new Error("parseStrictObject failed to block unexpected property");

        // Session hashing, TTL, rotation, cookie flags
        const pwHash = await sess.hashPassword("CorrectHorseBatteryStaple!");
        if (!(await sess.verifyPassword("CorrectHorseBatteryStaple!", pwHash))) throw new Error("argon2id verify failed");
        const created = sess.createSessionRecord({ actorId: "u1", tenantId: "t1", nowMs: 1000 });
        if (!sess.isSessionActive(created.session, 2000)) throw new Error("Expected active session");
        if (sess.isSessionActive(created.session, created.session.absoluteExpiresAtMs + 1)) throw new Error("Expected expired session");
        const rotated = sess.rotateSessionToken(created.session, 2000);
        if (rotated.rawToken === created.rawToken || rotated.session.tokenHash === created.session.tokenHash) {
          throw new Error("Expected rotated session token");
        }
        const cookie = sess.buildSessionCookie(rotated.rawToken, { isProd: true });
        for (const flag of ["__Host-session=", "HttpOnly", "Secure", "SameSite=Lax"]) {
          if (!cookie.includes(flag)) throw new Error("Missing cookie flag: " + flag);
        }
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proc.exitCode).toBe(0);

    // Verify scaffolded negative authz test suite executes and passes!
    const authzTest = Bun.spawnSync(
      ["bun", "test", join(dir, "tests/integration/authz-negative.test.ts")],
      { cwd: dir, stdout: "pipe", stderr: "pipe" },
    );
    expect(authzTest.exitCode).toBe(0);
  });

  test("Go L3 scaffolds include staging, logger redaction, HSTS/CORS/CSRF/RateLimit/Recover & session cookies", async () => {
    const dir = await makeTempDir("dh-s2-go-");
    await runInstall(dir, "1.5.2", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(dir, { level: "go" });

    const envGo = await Bun.file(join(dir, "internal/shared/config/env.go")).text();
    expect(envGo).toContain('"staging"');
    expect(envGo).toContain("validateNonProdDSN");
    expect(envGo).not.toContain("ALLOW_DB_SUPERUSER");
    expect(envGo).not.toContain("ALLOW_INSECURE_DB_TLS");

    const loggerGo = await Bun.file(join(dir, "internal/shared/logger/logger.go")).text();
    expect(loggerGo).toContain("ReplaceAttr");
    expect(loggerGo).toContain("scrubString");
    expect(loggerGo).toContain("database_url");

    const secGo = await Bun.file(join(dir, "internal/transport/middleware/security.go")).text();
    expect(secGo).toContain("Strict-Transport-Security");
    expect(secGo).toContain("Access-Control-Allow-Origin");
    expect(secGo).toContain("Sec-Fetch-Site");
    expect(secGo).toContain("RecoverAndMapErrors");
    expect(secGo).toContain("RateLimit");

    const sessGo = await Bun.file(join(dir, "internal/modules/core/session.go")).text();
    expect(sessGo).toContain("HttpOnly: true");
    expect(sessGo).toContain("__Host-session");
    expect(sessGo).toContain("sha256.Sum256");

    const errGo = await Bun.file(join(dir, "internal/shared/errors/errors.go")).text();
    expect(errGo).toContain("PublicPayload");

    expect((await runAstGrepScan(dir, { strict: true })).status).toBe("pass");
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(0);
  });

  test("checkStrictEdgeSecurity blocks unsafe CSP, wildcard CORS+credentials & missing headers", async () => {
    const dir = await makeTempDir("dh-s2-edge-");
    await mkdir(join(dir, "src"), { recursive: true });
    await Bun.write(
      join(dir, "src/hooks.server.ts"),
      `export const csp = "script-src 'unsafe-inline'";
export const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Credentials": "true" };
`,
    );
    const issues = await checkStrictEdgeSecurity(dir);
    expect(issues.some((i) => i.includes("unsafe-inline"))).toBe(true);
    expect(issues.some((i) => i.includes("wildcard CORS"))).toBe(true);
    expect(issues.some((i) => i.includes("Strict-Transport-Security"))).toBe(true);
    expect(issues.some((i) => i.includes("rate-limiting"))).toBe(true);
  });
});
