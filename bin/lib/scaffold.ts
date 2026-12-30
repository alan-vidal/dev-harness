import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type DatabaseEngine, readAgentStateMeta } from "./frontmatter.ts";
import { buildBackupScaffoldFiles } from "./scaffold-backup.ts";
import {
  buildCutoverScaffoldFiles,
  type CloudProvider,
  detectLlmSdksInRepo,
} from "./scaffold-cutover.ts";
import { GATE_2B_GO_FILES } from "./scaffold-go.ts";
import { GATE_2B_OPS_FILES } from "./scaffold-ops.ts";
import { GATE_2B_FILES, ROLES_LEAST_PRIVILEGE_SQL } from "./scaffold-templates.ts";

export interface ScaffoldOptions {
  force?: boolean;
  level?: "ts" | "go" | "l1";
  visualAuditOnly?: boolean;
}

const MYSQL_AUDIT_MIGRATION_SQL = `-- Append-only audit log table for MySQL (Gate 2B).
-- Schedule archival/partitioning per retention TTL (e.g. 12-24 months).
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT NOT NULL AUTO_INCREMENT,
  tenant_id VARCHAR(128) NOT NULL,
  actor_id VARCHAR(128) NOT NULL,
  action VARCHAR(128) NOT NULL,
  entity_type VARCHAR(128) NOT NULL,
  entity_id VARCHAR(128) NOT NULL,
  metadata JSON NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (id),
  INDEX idx_audit_logs_tenant_created (tenant_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TRIGGER trg_audit_logs_no_update
  BEFORE UPDATE ON audit_logs
  FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only (UPDATE forbidden)';

CREATE TRIGGER trg_audit_logs_no_delete
  BEFORE DELETE ON audit_logs
  FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only (DELETE forbidden)';
`;

const SQLITE_AUDIT_MIGRATION_SQL = `-- Append-only audit log table for SQLite (Gate 2B).
-- Enable PRAGMA journal_mode = WAL and use online backup / Litestream for PITR.
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created
  ON audit_logs (tenant_id, created_at);

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
  BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only (UPDATE forbidden)');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
  BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only (DELETE forbidden)');
END;
`;

function buildEngineMigrationFiles(
  engine: DatabaseEngine,
  stack: "ts" | "go" = "ts",
): Record<string, string> {
  const migDir =
    stack === "go" ? "internal/shared/database/migrations" : "shared/database/migrations";
  switch (engine) {
    case "postgresql": {
      const pgSql =
        GATE_2B_FILES["shared/database/migrations/0000_audit_logs_partitioned.sql"] ?? "";
      return {
        [`${migDir}/0000_audit_logs_partitioned.sql`]: pgSql,
        [`${migDir}/0000_roles_least_privilege.sql`]: ROLES_LEAST_PRIVILEGE_SQL,
      };
    }
    case "mysql":
      return { [`${migDir}/0000_audit_logs.sql`]: MYSQL_AUDIT_MIGRATION_SQL };
    case "sqlite":
      return { [`${migDir}/0000_audit_logs.sql`]: SQLITE_AUDIT_MIGRATION_SQL };
    default:
      return {};
  }
}

async function writeScaffoldFiles(
  targetRoot: string,
  allFiles: Readonly<Record<string, string>>,
  force: boolean,
): Promise<{ created: number; skipped: number }> {
  let created = 0;
  let skipped = 0;
  for (const [relPath, content] of Object.entries(allFiles)) {
    const dest = join(targetRoot, relPath);
    const exists = await Bun.file(dest).exists();
    if (exists && !force) {
      skipped += 1;
      console.log(`  [=] ${relPath} (skipped: already exists)`);
      continue;
    }
    await mkdir(dirname(dest), { recursive: true });
    await Bun.write(dest, content);
    created += 1;
    console.log(`  [${exists ? "~" : "+"}] ${relPath}`);
  }
  return { created, skipped };
}

export async function runScaffoldGate2B(
  targetRoot: string,
  options: ScaffoldOptions = {},
): Promise<number> {
  const stack = options.level ?? "ts";
  const meta = await readAgentStateMeta(targetRoot);
  const engine = meta.databaseEngine;
  const label = options.visualAuditOnly ? "visual-audit" : `${stack}, db=${engine}`;
  console.log(`Scaffolding Gate 2B Day-0 Foundations (${label}) in ${targetRoot}\n`);

  let allFiles: Record<string, string>;
  if (options.visualAuditOnly || stack === "l1") {
    const visualScript = GATE_2B_OPS_FILES["scripts/visual-audit.ts"];
    allFiles = visualScript ? { "scripts/visual-audit.ts": visualScript } : {};
  } else {
    const migrationFiles = buildEngineMigrationFiles(engine, stack === "go" ? "go" : "ts");
    const baseTsFiles = Object.fromEntries(
      Object.entries(GATE_2B_FILES).filter(([rel]) => !rel.endsWith(".sql")),
    );
    allFiles =
      stack === "go"
        ? { ...GATE_2B_GO_FILES, ...migrationFiles }
        : { ...baseTsFiles, ...GATE_2B_OPS_FILES, ...migrationFiles };
  }

  const { created, skipped } = await writeScaffoldFiles(
    targetRoot,
    allFiles,
    Boolean(options.force),
  );
  console.log(`\nDone: ${created} file(s) created/updated, ${skipped} skipped.`);
  return 0;
}

export async function runScaffoldBackup(
  targetRoot: string,
  options: { force?: boolean } = {},
): Promise<number> {
  const meta = await readAgentStateMeta(targetRoot);
  const engine = meta.databaseEngine;
  console.log(
    `Scaffolding database backup verification & DR drill (db=${engine}) in ${targetRoot}\n`,
  );
  const files = buildBackupScaffoldFiles(engine);
  if (Object.keys(files).length === 0) {
    console.log("  [=] database_engine is 'none' (no backup files scaffolded).");
    return 0;
  }
  const { created, skipped } = await writeScaffoldFiles(targetRoot, files, Boolean(options.force));
  console.log(`\nDone: ${created} file(s) created/updated, ${skipped} skipped.`);
  return 0;
}

export async function runScaffoldCutover(
  targetRoot: string,
  options: { force?: boolean; provider?: CloudProvider } = {},
): Promise<number> {
  const meta = await readAgentStateMeta(targetRoot);
  const provider: CloudProvider = options.provider ?? "generic";
  const detectedLlmSdks = await detectLlmSdksInRepo(targetRoot);
  const coFile = Bun.file(join(targetRoot, ".github/CODEOWNERS"));
  const hasCodeownerPlaceholder =
    !(await coFile.exists()) || (await coFile.text()).includes("@project-maintainers");

  console.log(
    `Scaffolding semi-automatic cutover co-pilot (stack=${meta.stackLevel}, db=${meta.databaseEngine}, provider=${provider}) in ${targetRoot}\n`,
  );
  const files = buildCutoverScaffoldFiles({
    engine: meta.databaseEngine,
    stackLevel: meta.stackLevel,
    provider,
    detectedLlmSdks,
    hasCodeownerPlaceholder,
  });
  const { created, skipped } = await writeScaffoldFiles(targetRoot, files, Boolean(options.force));
  console.log(`\nDone: ${created} file(s) created/updated, ${skipped} skipped.`);
  console.log("  [NEXT] Review docs/PRODUCTION_CUTOVER.md and complete each human checkpoint.");
  return 0;
}
