import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { checkGitignorePolicy } from "../bin/lib/check-integrity.ts";
import { runDbPolicyScan } from "../bin/lib/db-policy.ts";
import { readAgentStateMeta } from "../bin/lib/frontmatter.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { generateHarnessMap } from "../bin/lib/harness-map.ts";
import { runScaffoldBackup, runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { buildBackupScaffoldFiles } from "../bin/lib/scaffold-backup.ts";
import { scanSqlMigrations } from "../bin/lib/scan-sql-secrets.ts";
import { detectUnsafeSqlInText, runVerifyDiff } from "../bin/lib/verify-diff.ts";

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

describe("Phase 1 (Priority High): DB backup SSOT, multi-engine & control gaps", () => {
  test("install deploys DATABASE_BACKUP.md for full, omits for L1, and sets database_engine", async () => {
    const fullDir = await makeTempDir("dh-p1-full-");
    await runInstall(fullDir, "1.4.1", { level: "full", databaseEngine: "mysql", ides: [] });
    expect(await Bun.file(join(fullDir, ".harness/contracts/DATABASE_BACKUP.md")).exists()).toBe(
      true,
    );
    const fullMeta = await readAgentStateMeta(fullDir);
    expect(fullMeta.databaseEngine).toBe("mysql");

    const codeowners = await Bun.file(join(fullDir, ".github/CODEOWNERS")).text();
    expect(codeowners).toContain("/shared/auth/");
    expect(codeowners).toContain("/shared/database/migrations/");
    expect(codeowners).toContain("/migrations/");

    const mapRes = await generateHarnessMap(fullDir);
    expect(mapRes.tokens).toBeLessThanOrEqual(700);

    const l1Dir = await makeTempDir("dh-p1-l1-");
    await runInstall(l1Dir, "1.4.1", { level: "l1", ides: [] });
    expect(await Bun.file(join(l1Dir, ".harness/contracts/DATABASE_BACKUP.md")).exists()).toBe(
      false,
    );
    expect((await readAgentStateMeta(l1Dir)).databaseEngine).toBe("none");
  });

  test("securityIssues (secrets & unsafe SQL) are NEVER masked by debt-budget.json", async () => {
    const dir = await makeTempDir("dh-p1-ratchet-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/legacy/application"), { recursive: true });
    await Bun.write(
      join(dir, "modules/legacy/application/service.ts"),
      "export function a() { console.log('debt1'); }\nexport function b() { console.log('debt2'); }\n",
    );

    expect(await runCheck(dir, "1.4.1", { arch: true, snapshotDebt: true })).toBe(0);

    // Fix 1 arch issue while introducing 1 critical DB secret URI in docker-compose.prod.yml
    await Bun.write(
      join(dir, "modules/legacy/application/service.ts"),
      "export function a() { console.log('debt1'); }\n",
    );
    const syntheticPgUri = `${"postgres"}://admin:supersecret@prod.db:5432/app`;
    await Bun.write(
      join(dir, "docker-compose.prod.yml"),
      `services:\n  app:\n    environment:\n      DATABASE_URL: "${syntheticPgUri}"\n`,
    );

    const arch = await checkArchitectureBoundaries(dir);
    expect(arch.securityIssues.some((i) => i.includes("Postgres credential URI"))).toBe(true);
    expect(await runCheck(dir, "1.4.1", { arch: true })).toBe(1);
  });

  test("detectUnsafeSqlInText expands PG checks and adapts to mysql, mongodb, and none", () => {
    expect(detectUnsafeSqlInText("DROP SCHEMA schema_core CASCADE;")).toEqual(
      expect.arrayContaining([expect.stringContaining("DROP SCHEMA")]),
    );
    expect(detectUnsafeSqlInText("ALTER TABLE items DISABLE ROW LEVEL SECURITY;")).toEqual(
      expect.arrayContaining([expect.stringContaining("DISABLE ROW LEVEL SECURITY")]),
    );
    expect(detectUnsafeSqlInText("DROP TRIGGER trg_audit ON audit_logs;")).toEqual(
      expect.arrayContaining([expect.stringContaining("DROP TRIGGER")]),
    );
    expect(
      detectUnsafeSqlInText(
        "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END; $$;",
      ),
    ).toEqual(expect.arrayContaining([expect.stringContaining("SECURITY DEFINER")]));
    expect(
      detectUnsafeSqlInText(
        "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$ BEGIN RETURN NEW; END; $$;",
      ),
    ).toEqual([]);
    expect(detectUnsafeSqlInText("GRANT ALL PRIVILEGES ON *.* TO 'app'@'%';", "mysql")).toEqual(
      expect.arrayContaining([expect.stringContaining("GRANT ALL PRIVILEGES")]),
    );
    expect(detectUnsafeSqlInText("db.dropDatabase();", "mongodb")).toEqual(
      expect.arrayContaining([expect.stringContaining("dropDatabase")]),
    );
    expect(detectUnsafeSqlInText("DROP TABLE users;", "none")).toEqual([]);
  });

  test("scanSqlMigrations covers L3 Go paths and adapts to none/mongodb", async () => {
    const dir = await makeTempDir("dh-p1-go-sql-");
    await mkdir(join(dir, "migrations"), { recursive: true });
    await Bun.write(join(dir, "migrations/0001_bad.sql"), "DROP SCHEMA app;\n");
    const issues: string[] = [];
    const scanned = await scanSqlMigrations({ targetRoot: dir, issues });
    expect(scanned).toBe(1);
    expect(issues.some((i) => i.includes("DROP SCHEMA"))).toBe(true);

    const skippedIssues: string[] = [];
    expect(
      await scanSqlMigrations({ targetRoot: dir, issues: skippedIssues, databaseEngine: "none" }),
    ).toBe(0);
    expect(skippedIssues).toEqual([]);
  });

  test("checkGitignorePolicy checks backup patterns only when databaseEngine != none", async () => {
    const dir = await makeTempDir("dh-p1-gi-");
    await Bun.write(join(dir, ".gitignore"), ".agents/\ndocs/raw/private/\n.env\n");
    expect((await checkGitignorePolicy(dir, "postgresql")).length).toBeGreaterThan(0);
    expect(await checkGitignorePolicy(dir, "none")).toEqual([]);
  });

  test("scaffold --gate2b fixes PG 0000 migration and adapts to Go/MySQL/SQLite/MongoDB", async () => {
    const pgGoDir = await makeTempDir("dh-p1-scaf-go-");
    await runInstall(pgGoDir, "1.4.1", {
      level: "full",
      stackLevel: "L3",
      databaseEngine: "postgresql",
      ides: [],
    });
    await runScaffoldGate2B(pgGoDir, { level: "go" });
    const pgSql = await Bun.file(
      join(pgGoDir, "internal/shared/database/migrations/0000_audit_logs_partitioned.sql"),
    ).text();
    expect(pgSql).toContain("SET search_path = ''");
    expect(pgSql).toContain("audit_logs_default");
    expect(detectUnsafeSqlInText(pgSql, "postgresql")).toEqual([]);

    const mysqlDir = await makeTempDir("dh-p1-scaf-mysql-");
    await runInstall(mysqlDir, "1.4.1", { level: "full", databaseEngine: "mysql", ides: [] });
    await runScaffoldGate2B(mysqlDir, { level: "ts" });
    expect(
      await Bun.file(join(mysqlDir, "shared/database/migrations/0000_audit_logs.sql")).exists(),
    ).toBe(true);

    const mongoDir = await makeTempDir("dh-p1-scaf-mongo-");
    await runInstall(mongoDir, "1.4.1", { level: "full", databaseEngine: "mongodb", ides: [] });
    await runScaffoldGate2B(mongoDir, { level: "ts" });
    expect(
      await Bun.file(join(mongoDir, "shared/database/migrations/0000_audit_logs.sql")).exists(),
    ).toBe(false);
    expect(
      await Bun.file(
        join(mongoDir, "shared/database/migrations/0000_audit_logs_partitioned.sql"),
      ).exists(),
    ).toBe(false);
  });
});

describe("Phase 2 (Priority Medium): Runtime safeguards, logger, verify-diff & backup scaffold", () => {
  test("scaffolded env.ts validates production DSNs and logger redacts nested credentials", async () => {
    const dir = await makeTempDir("dh-p2-rt-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const envText = await Bun.file(join(dir, "shared/config/env.ts")).text();
    expect(envText).toContain("validateProductionDatabaseUrl");
    expect(envText).toContain("validateNonProdDatabaseIsolation");
    expect(envText).toContain("sslmode=(?:verify-full|verify-ca|require)");
    expect(envText).not.toContain("ALLOW_DB_SUPERUSER");
    expect(envText).not.toContain("ALLOW_INSECURE_DB_TLS");

    const loggerText = await Bun.file(join(dir, "shared/logger/index.ts")).text();
    expect(loggerText).toContain("database_url");
    expect(loggerText).toContain("pgpassword");
    expect(loggerText).toContain("sanitizeValue");

    const wrappersText = await Bun.file(join(dir, "shared/errors/wrappers.ts")).text();
    expect(wrappersText).toContain("GuardedOptions");
    expect(wrappersText).toContain("options?.audit");

    const scriptCheck = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        process.env.DATABASE_URL = "postgres://app_rw:pw@db:5432/app?sslmode=verify-full";
        process.env.SESSION_SECRET = "s".repeat(40);
        const mod = await import("${join(dir, "shared/config/env.ts")}");
        let blocked = 0;
        for (const [eng, dsn] of [
          ["postgresql", "postgres://app_rw:pw@db:5432/app"],
          ["postgresql", "postgres://postgres:pw@db:5432/app?sslmode=verify-full"],
          ["mysql", "mysql://app_rw:pw@db:3306/app"],
          ["mongodb", "mongodb://app_rw:pw@db:27017/app"],
          ["sqlite", "file:/tmp/dev.sqlite"],
        ]) {
          try { mod.validateProductionDatabaseUrl(dsn, eng, "production"); } catch { blocked++; }
        }
        mod.validateProductionDatabaseUrl("postgres://app_rw:pw@db:5432/app?sslmode=verify-full", "postgresql", "production");
        mod.validateProductionDatabaseUrl("mongodb+srv://app_rw:pw@cluster.example/app", "mongodb", "production");
        if (blocked !== 5) throw new Error("Expected 5 blocked prod DSNs, got " + blocked);
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(scriptCheck.exitCode).toBe(0);

    const logCheck = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
        const { logger } = await import("${join(dir, "shared/logger/index.ts")}");
        logger.info("db event", { nested: { database_url: "secret-val", msg: "conn postgres://alice:topsecret@host/db" } });
        `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const out = new TextDecoder().decode(logCheck.stdout);
    expect(out).toContain("[REDACTED]");
    expect(out).not.toContain("topsecret");
    expect(out).not.toContain("secret-val");
  });

  test("Go env.go passes ast-grep rules and SA_BUILDER escalation allows sensitive infra files", async () => {
    const dir = await makeTempDir("dh-p2-go-");
    await runInstall(dir, "1.4.1", { level: "full", stackLevel: "L3", ides: [] });
    await runScaffoldGate2B(dir, { level: "go" });
    expect(await Bun.file(join(dir, "internal/shared/config/env.go")).exists()).toBe(true);
    expect((await runAstGrepScan(dir, { strict: true })).status).toBe("pass");

    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: ["Dockerfile", "docker-compose.prod.yml", "postgresql.conf"],
        diffText: "",
      }),
    ).toBe(1);

    const prevCi = process.env.CI;
    delete process.env.CI;
    try {
      expect(
        await runVerifyDiff(dir, {
          agent: "SA_BUILDER",
          files: ["Dockerfile", "docker-compose.prod.yml", "postgresql.conf"],
          diffText: "",
          approvedEscalation: "INC-404",
          reason: "Enable PostgreSQL TLS and archive_mode",
        }),
      ).toBe(0);
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
    }

    // Forbidden governance files remain blocked even with escalation
    expect(
      await runVerifyDiff(dir, {
        agent: "SA_BUILDER",
        files: [".harness/contracts/DATABASE_BACKUP.md"],
        diffText: "",
        approvedEscalation: "INC-405",
        reason: "Should remain blocked",
      }),
    ).toBe(1);
  });

  test("scaffold --backup generates verifier, DR drill workflow & ledger, and verifies checksum", async () => {
    const dir = await makeTempDir("dh-p2-bak-");
    await runInstall(dir, "1.4.1", { level: "full", databaseEngine: "postgresql", ides: [] });
    expect(await runScaffoldBackup(dir)).toBe(0);
    expect(await Bun.file(join(dir, "scripts/db-backup-verify.ts")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".github/workflows/db-restore-drill.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/memory/prod-readiness.json")).exists()).toBe(true);

    const dummyDump = join(dir, "test.dump");
    await Bun.write(dummyDump, "x".repeat(2048));
    const okRun = Bun.spawnSync(
      [
        "bun",
        join(dir, "scripts/db-backup-verify.ts"),
        "--file",
        dummyDump,
        "--engine",
        "postgresql",
        "--checksum-only",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(okRun.exitCode).toBe(0);
    expect(await Bun.file(`${dummyDump}.sha256`).exists()).toBe(true);

    // Tampering with dump triggers SHA-256 mismatch failure
    await Bun.write(dummyDump, "y".repeat(2048));
    const badRun = Bun.spawnSync(
      [
        "bun",
        join(dir, "scripts/db-backup-verify.ts"),
        "--file",
        dummyDump,
        "--engine",
        "postgresql",
        "--checksum-only",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(badRun.exitCode).toBe(1);
    expect(new TextDecoder().decode(badRun.stdout)).toContain("mismatch");

    const noneDir = await makeTempDir("dh-p2-bak-none-");
    await runInstall(noneDir, "1.4.1", { level: "l1", ides: [] });
    expect(await runScaffoldBackup(noneDir)).toBe(0);
    expect(await Bun.file(join(noneDir, "scripts/db-backup-verify.ts")).exists()).toBe(false);

    expect(buildBackupScaffoldFiles("mysql")[".github/workflows/db-restore-drill.yml"]).toContain(
      "mysql:8.4",
    );
    expect(buildBackupScaffoldFiles("mongodb")[".github/workflows/db-restore-drill.yml"]).toContain(
      "mongo:7",
    );
    expect(buildBackupScaffoldFiles("sqlite")[".github/workflows/db-restore-drill.yml"]).toContain(
      "SQLITE_DRILL_DB",
    );
  });
});

describe("Phase 3 (Priority Low): Static --db-policy scanner & --prod attestation gate", () => {
  test("runDbPolicyScan audits postgresql configs, Terraform IaC & separates [PROD-ONLY]", async () => {
    const dir = await makeTempDir("dh-p3-pg-");
    await runInstall(dir, "1.4.1", { level: "full", databaseEngine: "postgresql", ides: [] });
    await Bun.write(join(dir, "postgresql.conf"), "log_statement = 'all'\n");
    await Bun.write(join(dir, "pg_hba.conf"), "host all all 0.0.0.0/0 md5\n");
    await Bun.write(
      join(dir, "docker-compose.prod.yml"),
      "services:\n  db:\n    environment:\n      POSTGRES_USER: postgres\n      POSTGRES_PASSWORD: hardcoded\n    ports:\n      - '5432:5432'\n",
    );
    await Bun.write(
      join(dir, "main.tf"),
      'resource "aws_db_instance" "db" {\n  deletion_protection = false\n  storage_encrypted = false\n  backup_retention_period = 0\n}\nresource "aws_s3_bucket" "db_backups" {}\n',
    );

    const bad = await runDbPolicyScan(dir, "postgresql");
    expect(bad.scannedConfigs).toBe(4);
    expect(bad.issues.some((i) => i.includes("ssl = on"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("archive_mode = on"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("hostssl"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("trust/md5"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("POSTGRES_USER"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("literal database password"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("deletion_protection"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("storage_encrypted"))).toBe(true);
    expect(bad.issues.some((i) => i.includes("backup_retention_period"))).toBe(true);
    expect(bad.warnings.some((w) => w.includes("log_statement"))).toBe(true);
    expect(bad.warnings.some((w) => w.includes("object_lock"))).toBe(true);
    expect(bad.prodOnlyNotices.some((n) => n.includes("[PROD-ONLY]"))).toBe(true);

    // Replace with compliant configs
    await Bun.write(
      join(dir, "postgresql.conf"),
      "ssl = on\narchive_mode = on\nwal_level = replica\nlog_statement = 'ddl'\n",
    );
    await Bun.write(join(dir, "pg_hba.conf"), "hostssl all app_rw 10.0.0.0/8 scram-sha-256\n");
    await Bun.write(
      join(dir, "docker-compose.prod.yml"),
      `services:\n  db:\n    environment:\n      POSTGRES_USER: app_rw\n      POSTGRES_PASSWORD: ${"$"}{DB_PASSWORD}\n`,
    );
    await Bun.write(
      join(dir, "main.tf"),
      'resource "aws_db_instance" "db" {\n  deletion_protection = true\n  storage_encrypted = true\n  backup_retention_period = 30\n}\n',
    );
    const good = await runDbPolicyScan(dir, "postgresql");
    expect(good.issues).toEqual([]);
  });

  test("runDbPolicyScan adapts to mysql, sqlite, mongodb, and skips cleanly on none", async () => {
    const dir = await makeTempDir("dh-p3-multi-");
    await runInstall(dir, "1.4.1", { level: "full", ides: [] });
    await Bun.write(join(dir, "my.cnf"), "[mysqld]\n");
    await Bun.write(join(dir, "mongod.conf"), "net:\n  port: 27017\n");
    await Bun.write(
      join(dir, "docker-compose.prod.yml"),
      "services:\n  db:\n    environment:\n      MYSQL_ALLOW_EMPTY_PASSWORD: yes\n    volumes:\n      - /tmp/app.sqlite:/data/app.sqlite\n",
    );

    const mysqlRes = await runDbPolicyScan(dir, "mysql");
    expect(mysqlRes.issues.some((i) => i.includes("require_secure_transport"))).toBe(true);
    expect(mysqlRes.issues.some((i) => i.includes("MYSQL_ALLOW_EMPTY_PASSWORD"))).toBe(true);

    const sqliteRes = await runDbPolicyScan(dir, "sqlite");
    expect(sqliteRes.issues.some((i) => i.includes("ephemeral /tmp/"))).toBe(true);

    const mongoRes = await runDbPolicyScan(dir, "mongodb");
    expect(mongoRes.issues.some((i) => i.includes("authorization"))).toBe(true);
    expect(mongoRes.issues.some((i) => i.includes("requireTLS"))).toBe(true);

    const noneRes = await runDbPolicyScan(dir, "none");
    expect(noneRes.skipped).toBe(true);
  });

  test("runCheck --db-policy --prod validates prod-readiness.json freshness & completeness", async () => {
    const dir = await makeTempDir("dh-p3-prod-");
    await runInstall(dir, "1.4.1", { level: "full", databaseEngine: "postgresql", ides: [] });
    await runScaffoldBackup(dir);

    // Default scaffolded ledger has pending checks -> fails --prod
    expect(await runCheck(dir, "1.4.1", { arch: false, dbPolicy: true, prod: true })).toBe(1);

    const verifiedCheck = { status: "verified", evidence: "arn:aws:s3:::bak", verifiedBy: "sre" };
    const staleLedger = {
      schemaVersion: 1,
      databaseEngine: "postgresql",
      rpoMinutes: 15,
      rtoMinutes: 60,
      lastVerifiedAt: "2020-01-01",
      checks: {
        backup321: verifiedCheck,
        wormObjectLock: verifiedCheck,
        pitrContinuousArchiving: verifiedCheck,
        encryptionAtRestKms: verifiedCheck,
        deletionProtection: verifiedCheck,
        dedicatedBackupRole: verifiedCheck,
        backupFailureAlerts: verifiedCheck,
        periodicRestoreDrill: verifiedCheck,
        deepSastTaint: verifiedCheck,
        stagingDastZap: verifiedCheck,
        liveRlsIdorTests: verifiedCheck,
      },
    };
    await Bun.write(join(dir, ".harness/memory/prod-readiness.json"), JSON.stringify(staleLedger));
    const staleRes = await runDbPolicyScan(dir, "postgresql", {
      prod: true,
      todayIso: "2026-12-29",
    });
    expect(staleRes.prodAttestationIssues.some((i) => i.includes("stale"))).toBe(true);
    expect(staleRes.prodOnlyNotices.some((n) => n.includes("CodeQL/Semgrep"))).toBe(true);
    expect(staleRes.prodOnlyNotices.some((n) => n.includes("OWASP ZAP"))).toBe(true);
    expect(staleRes.prodOnlyNotices.some((n) => n.includes("RLS/IDOR"))).toBe(true);

    // Marking a deployed security directive as verified without evidence fails --prod
    staleLedger.lastVerifiedAt = new Date().toISOString().slice(0, 10);
    const noEvidence = {
      ...staleLedger,
      checks: {
        ...staleLedger.checks,
        stagingDastZap: { status: "verified", evidence: "", verifiedBy: "sec" },
      },
    };
    await Bun.write(join(dir, ".harness/memory/prod-readiness.json"), JSON.stringify(noEvidence));
    expect(await runCheck(dir, "1.4.1", { arch: false, dbPolicy: true, prod: true })).toBe(1);

    // Pending deployed directive fails --prod
    const pendingDirective = {
      ...staleLedger,
      checks: {
        ...staleLedger.checks,
        deepSastTaint: { status: "pending", evidence: "", verifiedBy: "" },
      },
    };
    await Bun.write(
      join(dir, ".harness/memory/prod-readiness.json"),
      JSON.stringify(pendingDirective),
    );
    expect(await runCheck(dir, "1.4.1", { arch: false, dbPolicy: true, prod: true })).toBe(1);

    await Bun.write(join(dir, ".harness/memory/prod-readiness.json"), JSON.stringify(staleLedger));
    // Placeholder @project-maintainers in CODEOWNERS blocks --prod until real reviewers are set
    expect(await runCheck(dir, "1.4.1", { arch: false, dbPolicy: true, prod: true })).toBe(1);
    const coPath = join(dir, ".github/CODEOWNERS");
    await Bun.write(
      coPath,
      (await Bun.file(coPath).text()).replaceAll("@project-maintainers", "@acme/platform"),
    );
    expect(await runCheck(dir, "1.4.1", { arch: false, dbPolicy: true, prod: true })).toBe(0);
  });

  test("runVerifyDiff adapts unsafe schema checks to database_engine and scaffolds pass check --arch --strict --db-policy", async () => {
    const mongoDir = await makeTempDir("dh-p3-vdiff-mongo-");
    await runInstall(mongoDir, "1.4.1", { level: "full", databaseEngine: "mongodb", ides: [] });
    expect(
      await runVerifyDiff(mongoDir, {
        agent: "SA_BUILDER",
        files: ["shared/database/migrations/0001.ts"],
        diffText: "+await db.dropDatabase();\n",
      }),
    ).toBe(1);

    const mysqlDir = await makeTempDir("dh-p3-vdiff-mysql-");
    await runInstall(mysqlDir, "1.4.1", { level: "full", databaseEngine: "mysql", ides: [] });
    expect(
      await runVerifyDiff(mysqlDir, {
        agent: "SA_BUILDER",
        files: ["shared/database/0001.sql"],
        diffText: "+CREATE INDEX idx_users_email ON users(email);\n",
      }),
    ).toBe(0);

    const noneDir = await makeTempDir("dh-p3-vdiff-none-");
    await runInstall(noneDir, "1.4.1", { level: "full", databaseEngine: "none", ides: [] });
    expect(
      await runVerifyDiff(noneDir, {
        agent: "SA_BUILDER",
        files: ["shared/database/0001.sql"],
        diffText: "+DROP TABLE users;\n",
      }),
    ).toBe(0);

    const pgCleanDir = await makeTempDir("dh-p3-clean-combo-");
    await runInstall(pgCleanDir, "1.4.1", {
      level: "full",
      databaseEngine: "postgresql",
      ides: [],
    });
    await runScaffoldGate2B(pgCleanDir, { level: "ts" });
    await runScaffoldBackup(pgCleanDir);
    const drillYaml = await Bun.file(
      join(pgCleanDir, ".github/workflows/db-restore-drill.yml"),
    ).text();
    expect(drillYaml).not.toContain("drill_password_ephemeral");
    expect(drillYaml).toContain("github.run_id");
    expect(await runCheck(pgCleanDir, "1.4.1", { arch: true, strict: true, dbPolicy: true })).toBe(
      0,
    );
  });
});
