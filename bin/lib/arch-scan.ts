import type { DatabaseEngine } from "./frontmatter.ts";
import { scanGoBoundaries } from "./scan-go.ts";
import { listSortedGlob, scanSecretsInFiles, scanSqlMigrations } from "./scan-sql-secrets.ts";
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

async function warnMissingModuleUnitTests(targetRoot: string, warnings: string[]): Promise<void> {
  const unitSlugs = new Set<string>();
  for (const rel of await listSortedGlob("modules/*/tests/unit/*.{ts,js}", targetRoot)) {
    const slug = rel.split("/")[1];
    if (slug) unitSlugs.add(slug);
  }
  const structuredSlugs = new Set<string>();
  for (const rel of await listSortedGlob("modules/*/{domain,application}/**/*.ts", targetRoot)) {
    const slug = rel.split("/")[1];
    if (slug) structuredSlugs.add(slug);
  }
  for (const slug of [...structuredSlugs].sort()) {
    if (!unitSlugs.has(slug)) {
      warnings.push(
        `modules/${slug}/: structured module missing unit tests under modules/${slug}/tests/unit/`,
      );
    }
  }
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
    archIssues: issues,
    warnings,
    changedFiles: options.changedFiles,
    databaseEngine: options.databaseEngine,
    multitenancy: Boolean(options.multitenancy),
  });
  if (!options.changedFiles) await warnMissingModuleUnitTests(targetRoot, warnings);
  await scanSecretsInFiles({
    targetRoot,
    patterns: SECRET_SCAN_PATTERNS,
    issues: securityIssues,
    changedFiles: options.changedFiles,
  });
  securityIssues.push(...(await checkPackageScriptsSafety(targetRoot)));
  const cycles = detectModuleCycles(graph);
  const domainBoundaryViolations = issues.filter((i) =>
    /(?:Go )?domain layer must not import/i.test(i),
  );
  // Prevent net-zero swaps in debt-budget.json from hiding new cycles or domain leaks.
  securityIssues.push(...cycles, ...domainBoundaryViolations);
  issues.push(...securityIssues.filter((i) => !domainBoundaryViolations.includes(i)));
  for (const [mod, deps] of [...graph.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (deps.size >= 6) {
      warnings.push(
        `Module '${mod}' depends on ${deps.size} other modules (high fan-out; consider orchestrating via workflows/events)`,
      );
    }
  }

  return { issues, securityIssues, warnings, scannedFiles: tsCount + goCount + sqlCount };
}
