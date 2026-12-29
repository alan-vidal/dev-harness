import { join } from "node:path";
import type { DatabaseEngine } from "./frontmatter.ts";
import { detectUnsafeSqlInText } from "./verify-diff.ts";

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "OpenAI/API key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Postgres credential URI", regex: /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "MySQL credential URI", regex: /\bmysql:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "MongoDB credential URI", regex: /\bmongodb(?:\+srv)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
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

export async function scanSqlMigrations(params: {
  targetRoot: string;
  issues: string[];
  changedFiles?: Set<string>;
  databaseEngine?: DatabaseEngine;
}): Promise<number> {
  const { targetRoot, issues, changedFiles, databaseEngine = "postgresql" } = params;
  if (databaseEngine === "none") return 0;
  const patterns =
    databaseEngine === "mongodb"
      ? ["shared/database/migrations/**/*.{ts,js}", "migrations/**/*.{ts,js}"]
      : SQL_MIGRATION_GLOBS;
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath) || (changedFiles && !changedFiles.has(relPath))) continue;
      seen.add(relPath);
      const text = await Bun.file(join(targetRoot, relPath)).text();
      for (const finding of detectUnsafeSqlInText(text, databaseEngine)) {
        issues.push(`${relPath}: unsafe non-zero-downtime migration: ${finding}`);
      }
    }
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
  ];
  for (const rel of required) {
    if (!(await Bun.file(join(targetRoot, rel)).exists())) {
      warnings.push(`Gate 2B primitive missing: ${rel} (run 'dev-harness scaffold --gate2b')`);
    }
  }
  await checkTsSecurityHeadersAndOtel(targetRoot, warnings);
  return warnings;
}
