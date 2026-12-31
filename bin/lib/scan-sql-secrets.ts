import { join } from "node:path";
import type { DatabaseEngine } from "./frontmatter.ts";
import { detectUnsafeSqlInText } from "./verify-diff.ts";

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "OpenAI/API key",
    regex: /\bsk-(?:ant-[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{20,})\b/,
  },
  { label: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: "Stripe live/webhook secret", regex: /\b(?:whsec|rk_live|sk_live)_[A-Za-z0-9]{16,}\b/ },
  { label: "Slack token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { label: "npm token", regex: /\bnpm_[A-Za-z0-9]{20,}\b/ },
  {
    label: "GitHub token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  { label: "AWS access key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: "Postgres credential URI", regex: /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "MySQL credential URI", regex: /\bmysql:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "MongoDB credential URI", regex: /\bmongodb(?:\+srv)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  {
    label: "Redis/Valkey credential URI",
    regex: /\b(?:redis|valkey)s?:\/\/[^:\s]+:[^@\s]+@[^\s]+/,
  },
  {
    label: "Inline DB password assignment",
    regex: /\b(?:PGPASSWORD|MYSQL_PWD)\s*=\s*["']?(?!\$)[^\s"';]{4,}/,
  },
  { label: "Private key block", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const SQL_MIGRATION_GLOBS = [
  "shared/database/migrations/**/*.sql",
  "internal/shared/database/migrations/**/*.sql",
  "migrations/**/*.sql",
] as const;

export async function listSortedGlob(pattern: string, cwd: string): Promise<string[]> {
  const results: string[] = [];
  for await (const match of new Bun.Glob(pattern).scan({ cwd })) {
    results.push(match.replace(/\\/g, "/"));
  }
  return results.sort();
}

function checkSecretsInContent(relPath: string, content: string, issues: string[]): void {
  for (const secret of SECRET_PATTERNS) {
    if (secret.regex.test(content)) {
      issues.push(`${relPath}: potential literal ${secret.label} detected in source code`);
    }
  }
}

export async function scanSecretsInFiles(params: {
  targetRoot: string;
  patterns: readonly string[];
  issues: string[];
  changedFiles?: Set<string>;
}): Promise<number> {
  const { targetRoot, patterns, issues, changedFiles } = params;
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath) || (changedFiles && !changedFiles.has(relPath))) continue;
      seen.add(relPath);
      const file = Bun.file(join(targetRoot, relPath));
      if (await file.exists()) checkSecretsInContent(relPath, await file.text(), issues);
    }
  }
  return seen.size;
}

function extractSqlTableBlocks(sqlText: string): Array<{ name: string; body: string }> {
  const blocks: Array<{ name: string; body: string }> = [];
  const createRe =
    /\bCREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."']+)\s*\(([\s\S]*?)\)\s*(?:PARTITION\s+BY[^;]*)?;/gi;
  for (const match of sqlText.matchAll(createRe)) {
    const rawName = (match[1] ?? "").replace(/["']/g, "").trim();
    const body = match[2] ?? "";
    const fullMatch = match[0] ?? "";
    if (!rawName || /\bTEMP(?:ORARY)?\b/i.test(fullMatch)) continue;
    blocks.push({ name: rawName, body });
  }
  return blocks;
}

export function checkPostgresRlsAndIndexes(sqlText: string, multitenancy: boolean): string[] {
  const findings: string[] = [];
  const lower = sqlText.toLowerCase();
  if (
    /\b(?:base64_data|image_base64|file_base64)\b/i.test(sqlText) ||
    /data:image\//i.test(sqlText)
  ) {
    findings.push(
      "base64 binary/image storage column detected in SQL migration (use object storage)",
    );
  }
  for (const table of extractSqlTableBlocks(sqlText)) {
    const escaped = table.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const shortName = table.name.split(".").pop() ?? table.name;
    const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const hasTenantCol = /\btenant_id\b/i.test(table.body);
    if (multitenancy || hasTenantCol) {
      const hasEnable = new RegExp(
        `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:"?${escaped}"?|"?${escapedShort}"?)\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`,
        "i",
      ).test(sqlText);
      const hasForce = new RegExp(
        `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:"?${escaped}"?|"?${escapedShort}"?)\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`,
        "i",
      ).test(sqlText);
      const hasPolicy = new RegExp(
        `CREATE\\s+POLICY\\s+[\\w."]+\\s+ON\\s+(?:"?${escaped}"?|"?${escapedShort}"?)\\b`,
        "i",
      ).test(sqlText);
      if (!hasEnable || !hasForce || !hasPolicy) {
        findings.push(
          `table '${table.name}' missing mandatory RLS (ENABLE + FORCE ROW LEVEL SECURITY + CREATE POLICY)`,
        );
      }
    }
    if (
      /\bREFERENCES\b/i.test(table.body) &&
      !lower.includes("create index") &&
      !lower.includes("create unique index")
    ) {
      findings.push(
        `table '${table.name}' declares FOREIGN KEY REFERENCES without CREATE INDEX in migration`,
      );
    }
  }
  return findings;
}

function extractSchemaPrefix(rawName: string): string | null {
  return rawName.match(/^schema_([a-z0-9_]+)\./i)?.[1]?.toLowerCase() ?? null;
}

function checkTableOwnershipAndPk(
  table: { name: string; body: string },
  sqlText: string,
  findings: string[],
): void {
  const ownerSchema = extractSchemaPrefix(table.name);
  if (ownerSchema) {
    for (const ref of table.body.matchAll(/\bREFERENCES\s+["']?schema_([a-z0-9_]+)\./gi)) {
      const refSchema = ref[1]?.toLowerCase();
      if (refSchema && refSchema !== ownerSchema) {
        findings.push(
          `cross-module FOREIGN KEY from 'schema_${ownerSchema}' to 'schema_${refSchema}' (reference foreign entities as scalar IDs)`,
        );
      }
    }
  }
  const shortName = table.name.split(".").pop() ?? table.name;
  const escapedShort = shortName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hasAlterPk = new RegExp(`ALTER\\s+TABLE[^;]*${escapedShort}[^;]*PRIMARY\\s+KEY`, "i").test(
    sqlText,
  );
  if (!/\bPRIMARY\s+KEY\b/i.test(table.body) && !hasAlterPk) {
    findings.push(`table '${table.name}' missing PRIMARY KEY constraint`);
  }
}

export function checkSqlDataOwnershipAndIntegrity(sqlText: string): string[] {
  const findings: string[] = [];
  for (const table of extractSqlTableBlocks(sqlText)) {
    checkTableOwnershipAndPk(table, sqlText, findings);
  }
  const alterFkRe =
    /\bALTER\s+TABLE\s+(?:ONLY\s+)?["']?schema_([a-z0-9_]+)\.[^;]*?\bREFERENCES\s+["']?schema_([a-z0-9_]+)\./gi;
  for (const match of sqlText.matchAll(alterFkRe)) {
    const owner = match[1]?.toLowerCase();
    const target = match[2]?.toLowerCase();
    if (owner && target && owner !== target) {
      findings.push(
        `cross-module FOREIGN KEY from 'schema_${owner}' to 'schema_${target}' (reference foreign entities as scalar IDs)`,
      );
    }
  }
  return findings;
}

async function checkPgErrorConstraintSync(
  targetRoot: string,
  allMigrationSql: string,
  warnings: string[],
): Promise<void> {
  const pgErrFile = Bun.file(join(targetRoot, "shared/errors/pg-error.ts"));
  if (!allMigrationSql || !(await pgErrFile.exists())) return;
  const pgErrText = await pgErrFile.text();
  const seen = new Set<string>();
  const constraintRe = /\bCONSTRAINT\s+["']?([a-z0-9_]+)["']?\s+(?:UNIQUE|CHECK|EXCLUDE)\b/gi;
  for (const match of allMigrationSql.matchAll(constraintRe)) {
    const name = match[1];
    if (!name || seen.has(name)) continue;
    seen.add(name);
    if (!pgErrText.includes(name)) {
      warnings.push(`DB constraint '${name}' is not registered in shared/errors/pg-error.ts`);
    }
  }
}

function auditSingleMigrationText(params: {
  relPath: string;
  text: string;
  databaseEngine: DatabaseEngine;
  multitenancy: boolean;
  issues: string[];
  archIssues?: string[];
}): void {
  for (const finding of detectUnsafeSqlInText(params.text, params.databaseEngine)) {
    params.issues.push(`${params.relPath}: unsafe non-zero-downtime migration: ${finding}`);
  }
  if (params.databaseEngine !== "postgresql") return;
  for (const rlsFinding of checkPostgresRlsAndIndexes(params.text, params.multitenancy)) {
    params.issues.push(`${params.relPath}: ${rlsFinding}`);
  }
  if (params.archIssues) {
    for (const archFinding of checkSqlDataOwnershipAndIntegrity(params.text)) {
      params.archIssues.push(`${params.relPath}: ${archFinding}`);
    }
  }
}

export async function scanSqlMigrations(params: {
  targetRoot: string;
  issues: string[];
  archIssues?: string[];
  warnings?: string[];
  changedFiles?: Set<string>;
  databaseEngine?: DatabaseEngine;
  multitenancy?: boolean;
}): Promise<number> {
  const {
    targetRoot,
    issues,
    archIssues,
    warnings,
    changedFiles,
    databaseEngine = "postgresql",
    multitenancy = false,
  } = params;
  if (databaseEngine === "none") return 0;
  const patterns =
    databaseEngine === "mongodb"
      ? ["shared/database/migrations/**/*.{ts,js}", "migrations/**/*.{ts,js}"]
      : SQL_MIGRATION_GLOBS;
  const seen = new Set<string>();
  const sqlChunks: string[] = [];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath) || (changedFiles && !changedFiles.has(relPath))) continue;
      seen.add(relPath);
      const text = await Bun.file(join(targetRoot, relPath)).text();
      if (databaseEngine === "postgresql") sqlChunks.push(text);
      auditSingleMigrationText({ relPath, text, databaseEngine, multitenancy, issues, archIssues });
    }
  }
  if (databaseEngine === "postgresql" && warnings) {
    await checkPgErrorConstraintSync(targetRoot, sqlChunks.join("\n"), warnings);
  }
  return seen.size;
}

async function readIfExists(absPath: string): Promise<string> {
  const file = Bun.file(absPath);
  return (await file.exists()) ? file.text() : "";
}

function hasUnconditionalCspOverwrite(source: string): boolean {
  return (
    /\.set\(\s*["']Content-Security-Policy["']/.test(source) &&
    !/\.has\(\s*["']Content-Security-Policy["']\)/.test(source)
  );
}

async function checkTsSecurityHeadersAndOtel(
  targetRoot: string,
  warnings: string[],
): Promise<void> {
  const hooksText = await readIfExists(join(targetRoot, "src/hooks.server.ts"));
  const secHelperText = await readIfExists(join(targetRoot, "shared/http/security-headers.ts"));
  const viteText = await readIfExists(join(targetRoot, "vite.config.ts"));
  const svelteCfgText = await readIfExists(join(targetRoot, "svelte.config.js"));
  const combinedSec = `${hooksText}\n${secHelperText}`;
  const frameworkHasCsp = /\bcsp\s*:\s*\{/.test(`${viteText}\n${svelteCfgText}`);

  const baseHeaders = ["X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy"];
  const missing = baseHeaders.filter((h) => !combinedSec.includes(h));
  if (!frameworkHasCsp && !combinedSec.includes("Content-Security-Policy")) {
    missing.unshift("Content-Security-Policy");
  }
  if (missing.length > 0) {
    warnings.push(
      `Edge security headers missing (src/hooks.server.ts / shared/http/security-headers.ts): ${missing.join(", ")}`,
    );
  }
  if (
    frameworkHasCsp &&
    (hasUnconditionalCspOverwrite(hooksText) || hasUnconditionalCspOverwrite(secHelperText))
  ) {
    warnings.push(
      "CSP collision risk: vite.config.ts configures framework CSP, but hooks/security-headers unconditionally overwrites Content-Security-Policy (guard with !response.headers.has('Content-Security-Policy'))",
    );
  }

  const pkgText = await readIfExists(join(targetRoot, "package.json"));
  if (
    /"@sveltejs\/kit"\s*:\s*"[\^~]?3\./.test(pkgText) &&
    !pkgText.includes("@opentelemetry/api")
  ) {
    warnings.push(
      "SvelteKit 3.x peerDependency & Gate 2B observability require '@opentelemetry/api' in package.json",
    );
  }
}

export async function checkGoGate2BFoundations(targetRoot: string): Promise<string[]> {
  const warnings: string[] = [];
  const required = [
    "internal/shared/config/env.go",
    "internal/shared/logger/logger.go",
    "internal/shared/errors/errors.go",
    "internal/shared/auth/context.go",
    "internal/shared/observability/telemetry.go",
    "internal/transport/middleware/security.go",
    "internal/shared/http/resilience.go",
    "internal/shared/http/server.go",
    ".golangci.yml",
  ];
  for (const rel of required) {
    if (!(await Bun.file(join(targetRoot, rel)).exists())) {
      warnings.push(
        `Go Gate 2B primitive missing: ${rel} (run 'dev-harness scaffold --gate2b --level go')`,
      );
    }
  }
  return warnings;
}

export async function checkStrictEdgeSecurity(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  const hooksText = await readIfExists(join(targetRoot, "src/hooks.server.ts"));
  const secHelperText = await readIfExists(join(targetRoot, "shared/http/security-headers.ts"));
  const goSecText = await readIfExists(
    join(targetRoot, "internal/transport/middleware/security.go"),
  );
  const viteText = await readIfExists(join(targetRoot, "vite.config.ts"));
  const svelteCfgText = await readIfExists(join(targetRoot, "svelte.config.js"));
  const combined = `${hooksText}\n${secHelperText}\n${goSecText}`;
  if (!combined.trim()) return issues;

  const frameworkHasCsp = /\bcsp\s*:\s*\{/.test(`${viteText}\n${svelteCfgText}`);
  const required = [
    "X-Content-Type-Options",
    "X-Frame-Options",
    "Referrer-Policy",
    "Strict-Transport-Security",
  ];
  if (!frameworkHasCsp) required.push("Content-Security-Policy");
  for (const header of required) {
    if (!combined.includes(header)) {
      issues.push(`edge security: missing mandatory header '${header}'`);
    }
  }
  if (/['"]unsafe-inline['"]|['"]unsafe-eval['"]/.test(`${combined}\n${viteText}`)) {
    issues.push("edge security: unsafe CSP directive ('unsafe-inline' or 'unsafe-eval') detected");
  }
  if (
    /Access-Control-Allow-Origin["']?\s*[:,]\s*["']\*["']/.test(combined) &&
    /Access-Control-Allow-Credentials["']?\s*[:,]\s*["']true["']/i.test(combined)
  ) {
    issues.push(
      "edge security: wildcard CORS '*' combined with Access-Control-Allow-Credentials: true",
    );
  }
  if (!/\brateLimit|RateLimit|authRateLimiter\b/.test(combined)) {
    issues.push("edge security: missing rate-limiting middleware on auth/AI routes");
  }
  return issues;
}

export async function checkGate2BFoundations(targetRoot: string): Promise<string[]> {
  const warnings: string[] = [];
  const required = [
    "shared/config/env.ts",
    "shared/logger/index.ts",
    "shared/observability/telemetry.ts",
    "shared/errors/app-error.ts",
    "shared/errors/pg-error.ts",
    "shared/errors/wrappers.ts",
    "shared/auth/context.ts",
    "shared/http/resilience.ts",
    "shared/http/shutdown.ts",
    "src/routes/healthz/+server.ts",
  ];
  for (const rel of required) {
    if (!(await Bun.file(join(targetRoot, rel)).exists())) {
      warnings.push(`Gate 2B primitive missing: ${rel} (run 'dev-harness scaffold --gate2b')`);
    }
  }
  await checkTsSecurityHeadersAndOtel(targetRoot, warnings);
  return warnings;
}
