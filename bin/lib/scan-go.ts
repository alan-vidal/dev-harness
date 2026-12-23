import { join } from "node:path";
import { listSortedGlob } from "./scan-sql-secrets.ts";

interface GoFileContext {
  relPath: string;
  ownerModule: string | null;
  graphKey: string | null;
  graph: Map<string, Set<string>>;
  issues: string[];
}

export function extractGoImports(source: string): string[] {
  const imports: string[] = [];
  for (const match of source.matchAll(/^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/gm)) {
    if (match[1]) imports.push(match[1]);
  }
  for (const block of source.matchAll(/import\s*\(([\s\S]*?)\)/g)) {
    for (const line of (block[1] ?? "").split("\n")) {
      const m = line.match(/"([^"]+)"/);
      if (m?.[1]) imports.push(m[1]);
    }
  }
  return imports;
}

function checkGoImportSpec(ctx: GoFileContext, spec: string): void {
  const { relPath, ownerModule, graphKey, graph, issues } = ctx;
  const deepMatch = spec.match(
    /internal\/modules\/([^/]+)\/(domain|application|infrastructure)(?:\/|$)/,
  );
  if (deepMatch?.[1] && deepMatch[2] && deepMatch[1] !== ownerModule) {
    issues.push(
      `${relPath}: forbidden Go deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`,
    );
  }
  const targetModMatch = spec.match(/internal\/modules\/([^/]+)(?:\/|$)/);
  if (graphKey && targetModMatch?.[1] && targetModMatch[1] !== ownerModule) {
    graph.get(graphKey)?.add(`go:${targetModMatch[1]}`);
  }
  if (
    relPath.startsWith("internal/transport/") &&
    /(?:github\.com\/jackc\/pgx|^database\/sql$)/.test(spec)
  ) {
    issues.push(`${relPath}: forbidden DB driver import in internal/transport/ (${spec})`);
  }
  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
    /(?:\/infrastructure(?:\/|$)|internal\/transport|github\.com\/jackc\/pgx|^database\/sql$)/.test(
      spec,
    )
  ) {
    issues.push(
      `${relPath}: Go domain layer must not import infrastructure/DB/transport (${spec})`,
    );
  }
}

async function auditSingleGoFile(params: {
  targetRoot: string;
  relPath: string;
  graph: Map<string, Set<string>>;
  issues: string[];
}): Promise<void> {
  const { targetRoot, relPath, graph, issues } = params;
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^internal\/modules\/([^/]+)\//)?.[1] ?? null;
  const graphKey = ownerModule ? `go:${ownerModule}` : null;
  if (graphKey && !graph.has(graphKey)) graph.set(graphKey, new Set());
  const ctx: GoFileContext = { relPath, ownerModule, graphKey, graph, issues };
  for (const spec of extractGoImports(content)) checkGoImportSpec(ctx, spec);

  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
    /\bos\.Getenv\s*\(/.test(content)
  ) {
    issues.push(`${relPath}: Go domain layer must not call os.Getenv directly`);
  }
  if (
    /fmt\.Sprintf\s*\(\s*["`][^"`]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"`]*%[sv]/i.test(content)
  ) {
    issues.push(
      `${relPath}: potential Go SQL injection via fmt.Sprintf (use parameterized sqlc/pgx placeholders)`,
    );
  }
}

export async function scanGoBoundaries(params: {
  targetRoot: string;
  changedFiles?: Set<string>;
  graph: Map<string, Set<string>>;
  issues: string[];
}): Promise<number> {
  let scanned = 0;
  const patterns = [
    "internal/modules/**/*.go",
    "internal/transport/**/*.go",
    "internal/workflows/**/*.go",
    "cmd/**/*.go",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, params.targetRoot)) {
      if (relPath.endsWith("_test.go")) continue;
      if (params.changedFiles && !params.changedFiles.has(relPath)) continue;
      scanned += 1;
      await auditSingleGoFile({ ...params, relPath });
    }
  }
  return scanned;
}
