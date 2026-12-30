import { join } from "node:path";
import { detectAiUsage, scanContainerFiles, validateProdAttestation } from "./db-policy-prod.ts";
import type { DatabaseEngine } from "./frontmatter.ts";
import { pathExists } from "./fs-ops.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

export interface DbPolicyResult {
  readonly engine: DatabaseEngine;
  readonly skipped: boolean;
  readonly scannedConfigs: number;
  readonly issues: string[];
  readonly warnings: string[];
  readonly prodOnlyNotices: string[];
  readonly prodAttestationIssues: string[];
  readonly nextActions: string[];
}

export interface DbPolicyOptions {
  readonly prod?: boolean;
  readonly todayIso?: string;
}

const LIVE_VERIFY_COMMANDS: Readonly<Record<Exclude<DatabaseEngine, "none">, string>> = {
  postgresql:
    'psql -c "SHOW ssl; SHOW archive_mode; SHOW wal_level; SHOW log_statement; SELECT * FROM pg_stat_archiver; \\du+"',
  mysql:
    "mysql -e \"SHOW VARIABLES LIKE 'require_secure_transport'; SHOW VARIABLES LIKE 'log_bin'; SHOW BINARY LOGS;\"",
  sqlite: 'sqlite3 <prod.db> "PRAGMA journal_mode; PRAGMA integrity_check;"',
  mongodb: 'mongosh --eval "rs.status(); db.runCommand({connectionStatus: 1});"',
};

function scanPostgresConf(text: string, issues: string[], warnings: string[]): void {
  if (!/^\s*ssl\s*=\s*(?:on|true)\b/im.test(text)) {
    issues.push("postgresql.conf: missing 'ssl = on' (TLS required for DB connections)");
  }
  if (!/^\s*archive_mode\s*=\s*(?:on|always)\b/im.test(text)) {
    issues.push("postgresql.conf: missing 'archive_mode = on' (required for continuous WAL/PITR)");
  }
  if (!/^\s*wal_level\s*=\s*(?:replica|logical)\b/im.test(text)) {
    warnings.push("postgresql.conf: set 'wal_level = replica' (or 'logical') to support PITR");
  }
  if (/^\s*log_statement\s*=\s*['"]?all['"]?\b/im.test(text)) {
    warnings.push(
      "postgresql.conf: 'log_statement = all' risks logging PII/credentials (use 'ddl')",
    );
  }
}

function scanPgHbaConf(text: string, issues: string[]): void {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^host(?:nossl)?\s+/i.test(line)) {
      issues.push(`pg_hba.conf: non-TLS rule detected ('${line.slice(0, 60)}') - use 'hostssl'`);
    }
    if (/^host\S*\s+/.test(line) && /\b(?:trust|md5)\s*$/i.test(line)) {
      issues.push("pg_hba.conf: weak auth method (trust/md5) detected - use 'scram-sha-256'");
    }
  }
}

const COMPOSE_ENGINE_CHECKS: ReadonlyArray<{
  engine: Exclude<DatabaseEngine, "none">;
  regex: RegExp;
  kind: "issue" | "warning";
  message: string;
}> = [
  {
    engine: "postgresql",
    regex: /^\s*POSTGRES_USER\s*[:=]\s*["']?postgres["']?\s*$/im,
    kind: "issue",
    message: "docker-compose.prod.yml: POSTGRES_USER must not default to superuser 'postgres'",
  },
  {
    engine: "postgresql",
    regex: /["']?5432:5432["']?/,
    kind: "warning",
    message: "docker-compose.prod.yml: port 5432 exposed publicly (bind 127.0.0.1 or private net)",
  },
  {
    engine: "mysql",
    regex: /MYSQL_ALLOW_EMPTY_PASSWORD\s*[:=]\s*["']?(?:yes|true|1)["']?/i,
    kind: "issue",
    message: "docker-compose.prod.yml: MYSQL_ALLOW_EMPTY_PASSWORD must not be enabled",
  },
  {
    engine: "mysql",
    regex: /["']?3306:3306["']?/,
    kind: "warning",
    message: "docker-compose.prod.yml: port 3306 exposed publicly (bind 127.0.0.1 or private net)",
  },
  {
    engine: "mongodb",
    regex: /["']?27017:27017["']?/,
    kind: "warning",
    message: "docker-compose.prod.yml: port 27017 exposed publicly (bind 127.0.0.1 or private net)",
  },
  {
    engine: "sqlite",
    regex: /\/tmp\/[^\s"']+\.(?:db|sqlite)/i,
    kind: "issue",
    message: "docker-compose.prod.yml: SQLite database must not be mounted under ephemeral /tmp/",
  },
];

function scanComposeProd(
  text: string,
  engine: Exclude<DatabaseEngine, "none">,
  issues: string[],
  warnings: string[],
): void {
  for (const check of COMPOSE_ENGINE_CHECKS) {
    if (check.engine !== engine || !check.regex.test(text)) continue;
    (check.kind === "issue" ? issues : warnings).push(check.message);
  }
  const literalPwd =
    /(?:POSTGRES_PASSWORD|MYSQL_ROOT_PASSWORD|MYSQL_PASSWORD|MONGO_INITDB_ROOT_PASSWORD)\s*[:=]\s*["']?(?!\$)[^\s"']{3,}/i;
  if (literalPwd.test(text)) {
    issues.push(
      "docker-compose.prod.yml: literal database password detected (use runtime env/secret ref)",
    );
  }
}

function scanMysqlConf(text: string, issues: string[], warnings: string[]): void {
  if (!/^\s*require_secure_transport\s*=\s*(?:ON|1)\b/im.test(text)) {
    issues.push("my.cnf: missing 'require_secure_transport = ON' (TLS required)");
  }
  if (!/^\s*log_bin\b/im.test(text)) {
    warnings.push("my.cnf: 'log_bin' not declared (required for binlog PITR)");
  }
}

function scanMongoConf(text: string, issues: string[]): void {
  if (!/authorization\s*:\s*["']?enabled["']?/i.test(text)) {
    issues.push("mongod.conf: missing 'security.authorization: enabled'");
  }
  if (!/mode\s*:\s*["']?requireTLS["']?/i.test(text)) {
    issues.push("mongod.conf: missing 'net.tls.mode: requireTLS'");
  }
}

async function scanTerraformFiles(
  targetRoot: string,
  issues: string[],
  warnings: string[],
): Promise<number> {
  let count = 0;
  for (const rel of await listSortedGlob("**/*.tf", targetRoot)) {
    count += 1;
    const text = await Bun.file(join(targetRoot, rel)).text();
    if (/\bdeletion_protection\s*=\s*false\b/i.test(text)) {
      issues.push(`${rel}: deletion_protection explicitly disabled on critical resource`);
    }
    if (/\bstorage_encrypted\s*=\s*false\b/i.test(text)) {
      issues.push(`${rel}: storage_encrypted explicitly disabled`);
    }
    if (/\bbackup_retention_period\s*=\s*0\b/i.test(text)) {
      issues.push(`${rel}: backup_retention_period set to 0 (disables automated backups)`);
    }
    if (/aws_s3_bucket/i.test(text) && /backup/i.test(text) && !/object_lock/i.test(text)) {
      warnings.push(`${rel}: backup S3 bucket detected without object_lock reference`);
    }
  }
  return count;
}

async function scanEngineConfigFiles(params: {
  targetRoot: string;
  engine: Exclude<DatabaseEngine, "none">;
  issues: string[];
  warnings: string[];
}): Promise<number> {
  const { targetRoot, engine, issues, warnings } = params;
  let scanned = 0;
  const readIfExists = async (rel: string): Promise<string | null> => {
    const file = Bun.file(join(targetRoot, rel));
    if (!(await file.exists())) return null;
    scanned += 1;
    return file.text();
  };

  if (engine === "postgresql") {
    const pgConf = await readIfExists("postgresql.conf");
    if (pgConf !== null) scanPostgresConf(pgConf, issues, warnings);
    const hba = await readIfExists("pg_hba.conf");
    if (hba !== null) scanPgHbaConf(hba, issues);
  } else if (engine === "mysql") {
    const myConf = await readIfExists("my.cnf");
    if (myConf !== null) scanMysqlConf(myConf, issues, warnings);
  } else if (engine === "mongodb") {
    const mongoConf = await readIfExists("mongod.conf");
    if (mongoConf !== null) scanMongoConf(mongoConf, issues);
  }
  const compose = await readIfExists("docker-compose.prod.yml");
  if (compose !== null) scanComposeProd(compose, engine, issues, warnings);
  scanned += await scanTerraformFiles(targetRoot, issues, warnings);
  scanned += await scanContainerFiles({ targetRoot, engine, issues, warnings });
  return scanned;
}

async function scanUniversalRepoPosture(targetRoot: string, warnings: string[]): Promise<void> {
  const codeownersFile = Bun.file(join(targetRoot, ".github/CODEOWNERS"));
  if (await codeownersFile.exists()) {
    const text = await codeownersFile.text();
    for (const req of ["/shared/auth/", "migrations/"]) {
      if (!text.includes(req)) {
        warnings.push(`.github/CODEOWNERS does not explicitly protect '${req}'`);
      }
    }
  } else {
    warnings.push(".github/CODEOWNERS missing (recommended to protect migrations & auth)");
  }

  const hasVerifier = await Bun.file(join(targetRoot, "scripts/db-backup-verify.ts")).exists();
  const hasDrill = await Bun.file(
    join(targetRoot, ".github/workflows/db-restore-drill.yml"),
  ).exists();
  if (!hasVerifier || !hasDrill) {
    warnings.push(
      "Backup verification script or DR drill workflow missing (run 'dev-harness scaffold --backup')",
    );
  }
}

async function detectMultiReplicaRateLimitGap(
  targetRoot: string,
  warnings: string[],
  nextActions: string[],
): Promise<void> {
  const composeFile = Bun.file(join(targetRoot, "docker-compose.prod.yml"));
  const composeText = (await composeFile.exists()) ? await composeFile.text() : "";
  const hasReplicas = /\breplicas\s*:\s*[2-9]\d*/i.test(composeText);
  const hasK8s = await pathExists(join(targetRoot, "k8s"));
  if (!hasReplicas && !hasK8s) return;

  const rlFile = Bun.file(join(targetRoot, "shared/http/rate-limit.ts"));
  const rlText = (await rlFile.exists()) ? await rlFile.text() : "";
  if (/Valkey|CachePort|createDistributedRateLimiter\s*\(/i.test(rlText.replace(/\/\/.*$/gm, ""))) {
    return;
  }
  const msg =
    "Multi-replica deployment detected without distributed rate-limit store (memory buckets do not share state across pods)";
  warnings.push(msg);
  nextActions.push(
    "Inject a Valkey OSS RateLimitStore into createDistributedRateLimiter() in shared/http/rate-limit.ts (see docs/PRODUCTION_CUTOVER.md)",
  );
}

async function collectOperatorNextActions(
  targetRoot: string,
  aiUsage: string[],
  nextActions: string[],
): Promise<void> {
  const coFile = Bun.file(join(targetRoot, ".github/CODEOWNERS"));
  if (!(await coFile.exists()) || (await coFile.text()).includes("@project-maintainers")) {
    nextActions.push(
      "Replace '@project-maintainers' in .github/CODEOWNERS (or re-run 'dev-harness init --codeowner @org/team')",
    );
  }
  const hasVerifier = await Bun.file(join(targetRoot, "scripts/db-backup-verify.ts")).exists();
  const hasDrill = await Bun.file(
    join(targetRoot, ".github/workflows/db-restore-drill.yml"),
  ).exists();
  if (!hasVerifier || !hasDrill) {
    nextActions.push("Run 'dev-harness scaffold --backup' to generate backup verifier & DR drill");
  }
  const hasCutover = await Bun.file(join(targetRoot, "scripts/cloud-verify.ts")).exists();
  const hasProtection = await Bun.file(
    join(targetRoot, "scripts/setup-github-protection.sh"),
  ).exists();
  if (!hasCutover || !hasProtection) {
    nextActions.push(
      "Run 'dev-harness scaffold --cutover --provider aws|gcp|generic' to generate GitHub protection, escalation workflow, cloud verifier & runbook",
    );
  }
  if (!(await Bun.file(join(targetRoot, ".agents/cloud-verify-report.json")).exists())) {
    nextActions.push(
      "Run 'bun scripts/cloud-verify.ts --provider aws|gcp|generic --write-attestation' to record read-only cloud verification evidence",
    );
  }
  if (aiUsage.length > 0) {
    nextActions.push(
      `Configure monthly hard billing caps for detected AI/LLM (${aiUsage.join(", ")}) and verify checks.llmBillingHardCaps in .harness/memory/prod-readiness.json`,
    );
  }
}

export async function runDbPolicyScan(
  targetRoot: string,
  engine: DatabaseEngine,
  options: DbPolicyOptions = {},
): Promise<DbPolicyResult> {
  if (engine === "none") {
    return {
      engine,
      skipped: true,
      scannedConfigs: 0,
      issues: [],
      warnings: [],
      prodOnlyNotices: [],
      prodAttestationIssues: [],
      nextActions: [],
    };
  }
  const issues: string[] = [];
  const warnings: string[] = [];
  const nextActions: string[] = [];
  const scannedConfigs = await scanEngineConfigFiles({ targetRoot, engine, issues, warnings });
  await scanUniversalRepoPosture(targetRoot, warnings);
  const aiUsage = await detectAiUsage(targetRoot);
  await detectMultiReplicaRateLimitGap(targetRoot, warnings, nextActions);
  await collectOperatorNextActions(targetRoot, aiUsage, nextActions);

  const prodOnlyNotices = [
    `[PROD-ONLY] Live runtime attestation required for ${engine} (3-2-1 off-site, WORM/Object Lock, PITR, KMS, deletion_protection, dedicated backup role, alerts, DR drill).`,
    "[PROD-ONLY] Deployed app security directives required before prod cutover: deep SAST/taint (CodeQL/Semgrep), staging DAST (OWASP ZAP), live per-endpoint RLS/IDOR tests, and periodic isolated restore drills.",
    `[PROD-ONLY] Verify live with: ${LIVE_VERIFY_COMMANDS[engine]}`,
  ];
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);
  const prodAttestationIssues = options.prod
    ? await validateProdAttestation(targetRoot, engine, todayIso, aiUsage)
    : [];
  if (options.prod) {
    for (const w of warnings) {
      if (w.includes("exposed publicly") || w.includes("log_statement = all")) {
        prodAttestationIssues.push(w);
      }
    }
  }

  return {
    engine,
    skipped: false,
    scannedConfigs,
    issues,
    warnings,
    prodOnlyNotices,
    prodAttestationIssues,
    nextActions,
  };
}
