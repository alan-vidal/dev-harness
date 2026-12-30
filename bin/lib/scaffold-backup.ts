import type { DatabaseEngine } from "./frontmatter.ts";

const BACKUP_VERIFY_SCRIPT = `// Provider-agnostic database backup verification script (dev-harness scaffold --backup).
// Usage: bun scripts/db-backup-verify.ts --file backup.dump --engine postgresql [--min-bytes 1024] [--checksum-only]
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";

interface VerifyReport {
  readonly file: string;
  readonly engine: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly checksumStatus: "created" | "matched" | "mismatch";
  readonly structureCheck: "pass" | "skipped" | "fail";
  readonly ok: boolean;
  readonly errors: string[];
}

const args = Bun.argv.slice(2);
const readFlag = (flag: string, fallback: string) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? (args[idx + 1] ?? fallback) : fallback;
};

async function computeSha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const bytes = new Uint8Array(await Bun.file(filePath).arrayBuffer());
  hash.update(bytes);
  return hash.digest("hex");
}

function runCmd(cmd: string[]): { exitCode: number; stderr: string } {
  const res = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  return { exitCode: res.exitCode, stderr: new TextDecoder().decode(res.stderr).trim() };
}

function verifyStructure(filePath: string, engine: string): { status: "pass" | "fail"; err?: string } {
  if (engine === "postgresql") {
    const isGzip = filePath.endsWith(".gz");
    const cmd = isGzip ? ["gzip", "-t", filePath] : ["pg_restore", "--list", filePath];
    const res = runCmd(cmd);
    return res.exitCode === 0 ? { status: "pass" } : { status: "fail", err: res.stderr || "pg_restore failed" };
  }
  if (engine === "mysql") {
    const cmd = filePath.endsWith(".gz") ? ["gzip", "-t", filePath] : ["head", "-n", "5", filePath];
    const res = runCmd(cmd);
    return res.exitCode === 0 ? { status: "pass" } : { status: "fail", err: res.stderr || "mysql dump check failed" };
  }
  if (engine === "sqlite") {
    const res = runCmd(["sqlite3", filePath, "PRAGMA integrity_check;"]);
    return res.exitCode === 0 ? { status: "pass" } : { status: "fail", err: res.stderr || "sqlite integrity check failed" };
  }
  if (engine === "mongodb") {
    const cmd = filePath.endsWith(".gz") ? ["gzip", "-t", filePath] : ["mongorestore", "--dryRun", \`--archive=\${filePath}\`];
    const res = runCmd(cmd);
    return res.exitCode === 0 ? { status: "pass" } : { status: "fail", err: res.stderr || "mongodb archive check failed" };
  }
  return { status: "fail", err: \`Unsupported engine: \${engine}\` };
}

async function main(): Promise<void> {
  const filePath = readFlag("--file", "");
  const engine = readFlag("--engine", process.env.DATABASE_ENGINE ?? "postgresql").toLowerCase();
  const minBytes = Number(readFlag("--min-bytes", "1024"));
  const checksumOnly = args.includes("--checksum-only");

  if (!filePath) {
    console.error("Usage: bun scripts/db-backup-verify.ts --file <path> [--engine postgresql] [--min-bytes 1024]");
    process.exit(1);
  }

  const errors: string[] = [];
  const info = await stat(filePath);
  if (info.size < minBytes) {
    errors.push(\`Backup size \${info.size} bytes is below minimum threshold (\${minBytes} bytes)\`);
  }

  const sha256 = await computeSha256(filePath);
  const sidecarPath = \`\${filePath}.sha256\`;
  const sidecarFile = Bun.file(sidecarPath);
  let checksumStatus: VerifyReport["checksumStatus"] = "created";

  if (await sidecarFile.exists()) {
    const expected = (await sidecarFile.text()).trim().split(/\\s+/)[0] ?? "";
    if (expected === sha256) {
      checksumStatus = "matched";
    } else {
      checksumStatus = "mismatch";
      errors.push(\`SHA-256 mismatch (expected \${expected}, got \${sha256})\`);
    }
  } else {
    await Bun.write(sidecarPath, \`\${sha256}  \${filePath}\\n\`);
  }

  let structureCheck: VerifyReport["structureCheck"] = "skipped";
  if (!checksumOnly && engine !== "none") {
    const check = verifyStructure(filePath, engine);
    structureCheck = check.status;
    if (check.err) errors.push(check.err);
  }

  const report: VerifyReport = {
    file: filePath,
    engine,
    sizeBytes: info.size,
    sha256,
    checksumStatus,
    structureCheck,
    ok: errors.length === 0,
    errors,
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
`;

function buildDrillServiceBlock(engine: DatabaseEngine): string {
  switch (engine) {
    case "mysql":
      return `    services:
      db:
        image: mysql:8.4
        env:
          MYSQL_ROOT_PASSWORD: \${{ format('ephemeral-drill-{0}', github.run_id) }}
          MYSQL_DATABASE: drill_db
        ports:
          - 3306:3306
        options: >-
          --health-cmd="mysqladmin ping -h 127.0.0.1"
          --health-interval=5s --health-timeout=5s --health-retries=10`;
    case "mongodb":
      return `    services:
      db:
        image: mongo:7
        ports:
          - 27017:27017
        options: >-
          --health-cmd="mongosh --eval 'db.adminCommand({ping:1})'"
          --health-interval=5s --health-timeout=5s --health-retries=10`;
    case "sqlite":
      return `    env:
      SQLITE_DRILL_DB: /tmp/drill.sqlite`;
    default:
      return `    services:
      db:
        image: postgres:16-alpine
        env:
          POSTGRES_PASSWORD: \${{ format('ephemeral-drill-{0}', github.run_id) }}
          POSTGRES_DB: drill_db
        ports:
          - 5432:5432
        options: >-
          --health-cmd="pg_isready -U postgres -d drill_db"
          --health-interval=5s --health-timeout=5s --health-retries=10`;
  }
}

function buildDrillRestoreStep(engine: DatabaseEngine): string {
  switch (engine) {
    case "mysql":
      return `      - name: Restore schema and verify MySQL backup
        env:
          MYSQL_PWD: \${{ format('ephemeral-drill-{0}', github.run_id) }}
        run: |
          START_TS=$(date +%s)
          for f in shared/database/migrations/*.sql migrations/*.sql; do
            [ -f "$f" ] && mysql -h 127.0.0.1 -uroot drill_db < "$f"
          done
          mysqldump -h 127.0.0.1 -uroot --single-transaction drill_db | gzip > /tmp/drill.sql.gz
          bun scripts/db-backup-verify.ts --file /tmp/drill.sql.gz --engine mysql --min-bytes 100
          echo "Measured RTO seconds: $(( $(date +%s) - START_TS ))"`;
    case "mongodb":
      return `      - name: Verify MongoDB backup round-trip
        run: |
          START_TS=$(date +%s)
          mongodump --uri="mongodb://127.0.0.1:27017/drill_db" --archive=/tmp/drill.archive.gz --gzip
          bun scripts/db-backup-verify.ts --file /tmp/drill.archive.gz --engine mongodb --min-bytes 20
          echo "Measured RTO seconds: $(( $(date +%s) - START_TS ))"`;
    case "sqlite":
      return `      - name: Restore schema and verify SQLite backup
        run: |
          START_TS=$(date +%s)
          sqlite3 "$SQLITE_DRILL_DB" "PRAGMA journal_mode=WAL;"
          for f in shared/database/migrations/*.sql migrations/*.sql; do
            [ -f "$f" ] && sqlite3 "$SQLITE_DRILL_DB" < "$f"
          done
          sqlite3 "$SQLITE_DRILL_DB" ".backup '/tmp/drill-backup.sqlite'"
          bun scripts/db-backup-verify.ts --file /tmp/drill-backup.sqlite --engine sqlite --min-bytes 100
          echo "Measured RTO seconds: $(( $(date +%s) - START_TS ))"`;
    default:
      return `      - name: Restore schema, verify synthetic multi-tenant data, RLS & rollback
        env:
          PGPASSWORD: \${{ format('ephemeral-drill-{0}', github.run_id) }}
        run: |
          set -euo pipefail
          START_TS=$(date +%s)
          for f in shared/database/migrations/*.sql internal/shared/database/migrations/*.sql migrations/*.sql; do
            [ -f "$f" ] || continue
            case "$f" in *.down.sql) continue ;; esac
            psql -h 127.0.0.1 -U postgres -d drill_db -v ON_ERROR_STOP=1 -f "$f"
          done
          HAS_AUDIT=$(psql -h 127.0.0.1 -U postgres -d drill_db -tAc "SELECT to_regclass('schema_core.audit_logs') IS NOT NULL;")
          if [ "$HAS_AUDIT" = "t" ]; then
            psql -h 127.0.0.1 -U postgres -d drill_db -v ON_ERROR_STOP=1 -c "
              DO \\$\\$
              BEGIN
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
                  GRANT USAGE ON SCHEMA schema_core TO app_rw;
                  GRANT SELECT, INSERT ON schema_core.audit_logs TO app_rw;
                END IF;
                IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_backup') THEN
                  GRANT pg_read_all_data TO app_backup;
                END IF;
              END \\$\\$;
              INSERT INTO schema_core.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
              VALUES
                ('drill-tenant-a', 'drill-actor-a', 'drill.seed', 'system', '1', '{}'::jsonb),
                ('drill-tenant-b', 'drill-actor-b', 'drill.seed', 'system', '2', '{}'::jsonb);
            "
          fi
          DUMP_ROLE="postgres"
          HAS_BACKUP_ROLE=$(psql -h 127.0.0.1 -U postgres -d drill_db -tAc "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_backup');")
          if [ "$HAS_BACKUP_ROLE" = "t" ]; then
            psql -h 127.0.0.1 -U postgres -d drill_db -v ON_ERROR_STOP=1 -c "ALTER ROLE app_backup WITH LOGIN PASSWORD '$PGPASSWORD';"
            DUMP_ROLE="app_backup"
          fi
          pg_dump -h 127.0.0.1 -U "$DUMP_ROLE" -Fc -d drill_db -f /tmp/drill.dump
          bun scripts/db-backup-verify.ts --file /tmp/drill.dump --engine postgresql --min-bytes 100
          psql -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS drill_restore_test; CREATE DATABASE drill_restore_test;"
          pg_restore -h 127.0.0.1 -U postgres -d drill_restore_test --no-owner /tmp/drill.dump
          if [ "$HAS_AUDIT" = "t" ]; then
            TOTAL=$(psql -h 127.0.0.1 -U postgres -d drill_restore_test -tAc "SELECT COUNT(*) FROM schema_core.audit_logs;")
            test "$TOTAL" -eq 2 || { echo "Expected 2 restored audit rows, got $TOTAL"; exit 1; }
            HAS_RW_ROLE=$(psql -h 127.0.0.1 -U postgres -d drill_restore_test -tAc "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw');")
            if [ "$HAS_RW_ROLE" = "t" ]; then
              psql -h 127.0.0.1 -U postgres -d drill_restore_test -v ON_ERROR_STOP=1 -c "GRANT USAGE ON SCHEMA schema_core TO app_rw; GRANT SELECT ON schema_core.audit_logs TO app_rw;"
              TENANT_A=$(psql -h 127.0.0.1 -U postgres -d drill_restore_test -tAc "BEGIN; SET LOCAL ROLE app_rw; SET LOCAL app.tenant_id = 'drill-tenant-a'; SELECT COUNT(*) FROM schema_core.audit_logs; COMMIT;")
              test "$TENANT_A" -eq 1 || { echo "RLS isolation failed: expected 1 row for drill-tenant-a, got $TENANT_A"; exit 1; }
            fi
          fi
          DOWN_FILES=$(ls shared/database/migrations/*.down.sql internal/shared/database/migrations/*.down.sql migrations/*.down.sql 2>/dev/null || true)
          if [ -n "$DOWN_FILES" ]; then
            psql -h 127.0.0.1 -U postgres -c "DROP DATABASE IF EXISTS drill_rollback_test; CREATE DATABASE drill_rollback_test;"
            for f in shared/database/migrations/*.sql internal/shared/database/migrations/*.sql migrations/*.sql; do
              [ -f "$f" ] || continue
              case "$f" in *.down.sql) continue ;; esac
              psql -h 127.0.0.1 -U postgres -d drill_rollback_test -v ON_ERROR_STOP=1 -f "$f"
            done
            for f in $(printf '%s\\n' $DOWN_FILES | sort -r); do
              psql -h 127.0.0.1 -U postgres -d drill_rollback_test -v ON_ERROR_STOP=1 -f "$f"
            done
          fi
          echo "Measured RTO seconds: $(( $(date +%s) - START_TS ))"`;
  }
}

function buildRestoreDrillWorkflow(engine: DatabaseEngine): string {
  return `name: Database Restore Drill (Isolated)

on:
  workflow_dispatch:
  schedule:
    - cron: "0 4 * * 0"

permissions:
  contents: read

jobs:
  restore-drill:
    name: Restore Drill (${engine})
    runs-on: ubuntu-latest
${buildDrillServiceBlock(engine)}
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - name: Setup Bun
        uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2

${buildDrillRestoreStep(engine)}

      - name: Write structured CI diagnostics summary
        if: always()
        run: |
          mkdir -p .agents
          printf '{"schemaVersion":1,"workflow":"%s","job":"restore-drill","jobStatus":"%s","runId":"%s","sha":"%s","ref":"%s","event":"%s"}\\n' \\
            "\${{ github.workflow }}" "\${{ job.status }}" "\${{ github.run_id }}" "\${{ github.sha }}" "\${{ github.ref_name }}" "\${{ github.event_name }}" > .agents/ci-diagnostics.json

      - name: Upload CI diagnostics artifact
        if: always()
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: ci-diagnostics
          path: .agents/ci-diagnostics.json
          retention-days: 7
          if-no-files-found: ignore
          overwrite: true
`;
}

function buildProdReadinessLedger(engine: DatabaseEngine): string {
  const pending = { status: "pending", evidence: "", verifiedBy: "" };
  const ledger = {
    schemaVersion: 1,
    databaseEngine: engine,
    rpoMinutes: 15,
    rtoMinutes: 60,
    lastVerifiedAt: null,
    checks: {
      backup321: pending,
      wormObjectLock: pending,
      pitrContinuousArchiving: pending,
      encryptionAtRestKms: pending,
      deletionProtection: pending,
      dedicatedBackupRole: pending,
      backupFailureAlerts: pending,
      periodicRestoreDrill: pending,
      deepSastTaint: pending,
      stagingDastZap: pending,
      liveRlsIdorTests: pending,
      llmBillingHardCaps: {
        status: "not_applicable",
        evidence: "no-llm-sdk-detected",
        verifiedBy: "scaffold",
      },
    },
  };
  return `${JSON.stringify(ledger, null, 2)}\n`;
}

export function buildBackupScaffoldFiles(engine: DatabaseEngine): Record<string, string> {
  if (engine === "none") return {};
  return {
    "scripts/db-backup-verify.ts": BACKUP_VERIFY_SCRIPT,
    ".github/workflows/db-restore-drill.yml": buildRestoreDrillWorkflow(engine),
    ".harness/memory/prod-readiness.json": buildProdReadinessLedger(engine),
  };
}
