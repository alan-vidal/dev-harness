import { join } from "node:path";
import { detectUnsafeSqlInText } from "./verify-diff.ts";

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "OpenAI/API key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Postgres credential URI", regex: /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "Private key block", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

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
}): Promise<number> {
  const { targetRoot, issues, changedFiles } = params;
  let scanned = 0;
  for (const relPath of await listSortedGlob("shared/database/migrations/**/*.sql", targetRoot)) {
    if (changedFiles && !changedFiles.has(relPath)) continue;
    scanned += 1;
    const text = await Bun.file(join(targetRoot, relPath)).text();
    for (const finding of detectUnsafeSqlInText(text)) {
      issues.push(`${relPath}: unsafe non-zero-downtime migration: ${finding}`);
    }
  }
  return scanned;
}

export async function checkGate2BFoundations(targetRoot: string): Promise<string[]> {
  const warnings: string[] = [];
  const required = [
    "shared/config/env.ts",
    "shared/logger/index.ts",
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
  const hooksFile = Bun.file(join(targetRoot, "src/hooks.server.ts"));
  if (await hooksFile.exists()) {
    const text = await hooksFile.text();
    const headers = [
      "Content-Security-Policy",
      "X-Content-Type-Options",
      "X-Frame-Options",
      "Referrer-Policy",
    ];
    const missing = headers.filter((h) => !text.includes(h));
    if (missing.length > 0) {
      warnings.push(`src/hooks.server.ts missing security headers: ${missing.join(", ")}`);
    }
  }
  return warnings;
}
