import type { DatabaseEngine } from "./frontmatter.ts";
import { scanGoBoundaries } from "./scan-go.ts";
import { scanSecretsInFiles, scanSqlMigrations } from "./scan-sql-secrets.ts";
import { scanTypeScriptBoundaries } from "./scan-ts.ts";
import { checkPackageScriptsSafety } from "./supply-chain.ts";

export interface ArchScanOptions {
  changedFiles?: Set<string>;
  multitenancy?: boolean;
  i18nEnabled?: boolean;
  databaseEngine?: DatabaseEngine;
}

const SECRET_SCAN_PATTERNS = [
  "src/**/*.{ts,js,svelte}",
  "frontend/src/**/*.{ts,js,svelte}",
  "modules/**/*.{ts,js,svelte}",
  "shared/**/*.{ts,js}",
  "shared/database/migrations/**/*.sql",
  "migrations/**/*.sql",
  "internal/**/*.go",
  "cmd/**/*.go",
  "scripts/**/*.{ts,js,sh}",
  "Dockerfile*",
  "docker-compose*.yml",
  ".github/workflows/*.yml",
  "tests/**/*.{ts,js,go}",
  "fixtures/**/*",
  "docs/PRD.md",
  "docs/specs/**/*.md",
  ".harness/memory/**/*.{md,jsonl}",
] as const;

export function detectModuleCycles(graph: Map<string, Set<string>>): string[] {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const cycles: string[] = [];

  function dfs(node: string, path: string[]): void {
    visited.add(node);
    stack.add(node);
    for (const next of [...(graph.get(node) ?? [])].sort()) {
      if (!visited.has(next)) {
        dfs(next, [...path, next]);
      } else if (stack.has(next)) {
        cycles.push(`Circular module dependency: ${[...path, next].join(" -> ")}`);
      }
    }
    stack.delete(node);
  }

  for (const mod of [...graph.keys()].sort()) {
    if (!visited.has(mod)) dfs(mod, [mod]);
  }
  return cycles;
}

export async function checkArchitectureBoundaries(
  targetRoot: string,
  options: ArchScanOptions = {},
): Promise<{
  issues: string[];
  securityIssues: string[];
  warnings: string[];
  scannedFiles: number;
}> {
  const issues: string[] = [];
  const securityIssues: string[] = [];
  const warnings: string[] = [];
  const graph = new Map<string, Set<string>>();

  const tsCount = await scanTypeScriptBoundaries({
    targetRoot,
    changedFiles: options.changedFiles,
    multitenancy: Boolean(options.multitenancy),
    i18nEnabled: Boolean(options.i18nEnabled),
    graph,
    issues,
    warnings,
  });
  const goCount = await scanGoBoundaries({
    targetRoot,
    changedFiles: options.changedFiles,
    graph,
    issues,
  });
  const sqlCount = await scanSqlMigrations({
    targetRoot,
    issues: securityIssues,
    changedFiles: options.changedFiles,
    databaseEngine: options.databaseEngine,
    multitenancy: Boolean(options.multitenancy),
  });
  await scanSecretsInFiles({
    targetRoot,
    patterns: SECRET_SCAN_PATTERNS,
    issues: securityIssues,
    changedFiles: options.changedFiles,
  });
  securityIssues.push(...(await checkPackageScriptsSafety(targetRoot)));
  issues.push(...securityIssues);
  issues.push(...detectModuleCycles(graph));

  return { issues, securityIssues, warnings, scannedFiles: tsCount + goCount + sqlCount };
}
