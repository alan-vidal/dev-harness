import { join } from "node:path";
import { listSortedGlob } from "./scan-sql-secrets.ts";
import {
  checkDebtRules,
  checkI18nHygiene,
  checkLocCeilings,
  checkRepositoryHygiene,
  checkSchemaHygiene,
  checkWebAndCache,
  checkWebhookSecurity,
  type TsFileContext,
} from "./scan-ts-hygiene.ts";

interface TsImportRef {
  spec: string;
  typeOnly: boolean;
}

function stripCommentsForImportScan(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\r\n]*/g, "$1");
}

function extractTsImportRefs(source: string): TsImportRef[] {
  const cleaned = stripCommentsForImportScan(source);
  const refs: TsImportRef[] = [];
  const staticRe =
    /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;
  for (const match of cleaned.matchAll(staticRe)) {
    if (match[2]) refs.push({ spec: match[2], typeOnly: Boolean(match[1]) });
  }
  const sideEffectRe = /(?:^|[\n;])\s*import\s+["']([^"']+)["']/g;
  const dynamicRe = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const regex of [sideEffectRe, dynamicRe]) {
    for (const match of cleaned.matchAll(regex)) {
      if (match[1]) refs.push({ spec: match[1], typeOnly: false });
    }
  }
  return refs;
}

export function extractTsImports(source: string): string[] {
  return extractTsImportRefs(source).map((ref) => ref.spec);
}

function checkImportRef(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, ownerModule, isClientFile, graph, issues } = ctx;
  const deepMatch = spec.match(
    /(?:\$?modules|\.\.)\/([^/]+)\/(domain|application|infrastructure)(?:\/|$)/,
  );
  if (deepMatch?.[1] && deepMatch[2] && deepMatch[1] !== ownerModule) {
    issues.push(
      `${relPath}: forbidden deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`,
    );
  }
  const targetModMatch = spec.match(/(?:\$modules|\.\.\/\.\.)\/([^/'"]+)/);
  if (ownerModule && targetModMatch?.[1] && targetModMatch[1] !== ownerModule) {
    graph.get(ownerModule)?.add(targetModMatch[1]);
  }
  if (
    (relPath.startsWith("src/") || relPath.startsWith("frontend/src/")) &&
    /^drizzle-orm(?:\/|$)/.test(spec)
  ) {
    issues.push(`${relPath}: forbidden ORM import in src/ delivery layer (${spec})`);
  }
  if (
    ownerModule &&
    relPath.startsWith(`modules/${ownerModule}/domain/`) &&
    /(?:infrastructure|drizzle-orm|\$src|src\/|\$app\/|\$env\/)/.test(spec)
  ) {
    issues.push(
      `${relPath}: domain layer must not import infrastructure/ORM/src/framework (${spec})`,
    );
  }
  if (isClientFile && !typeOnly && /(?:\/application\/|\/infrastructure\/)/.test(spec)) {
    issues.push(
      `${relPath}: client/UI layer must not import application or infrastructure (${spec})`,
    );
  }
  if (isClientFile && !typeOnly && /^\$modules\/[^/'"]+$/.test(spec)) {
    issues.push(
      `${relPath}: client/UI file must import from '${spec}/client', not server barrel '${spec}'`,
    );
  }
}

function checkAuthAndEnv(ctx: TsFileContext): void {
  const { relPath, content, ownerModule, issues } = ctx;
  if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(content)) {
    issues.push(`${relPath}: empty catch block detected (use structured logger or typed error)`);
  }
  if (
    ownerModule &&
    relPath.startsWith(`modules/${ownerModule}/domain/`) &&
    /\b(?:process\.env|Bun\.env|import\.meta\.env)\b/.test(content)
  ) {
    issues.push(`${relPath}: domain layer must not access process.env/Bun.env directly`);
  }
  if (
    !relPath.startsWith("shared/logger/") &&
    !relPath.endsWith("/seed.ts") &&
    /\bconsole\.(?:log|error|warn|debug|info)\s*\(/.test(content)
  ) {
    issues.push(`${relPath}: direct console.* call in production code (use shared/logger/)`);
  }
  const hasHardcodedRole =
    /\broles\.includes\s*\(\s*["'](?:admin|super_admin|superadmin|root)["']\s*\)/.test(content) ||
    /\b(?:role|userRole|actorRole)\s*===?\s*["'](?:admin|super_admin|superadmin|root)["']/.test(
      content,
    );
  if (relPath !== "modules/core/domain/rbac.ts" && hasHardcodedRole) {
    issues.push(`${relPath}: hardcoded role check detected (use requirePermission/hasPermission)`);
  }
  if (
    /\b(?:process\.env|Bun\.env)\.[A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL)\s*(?:\|\||\?\?)\s*["'][^"']+["']/.test(
      content,
    )
  ) {
    issues.push(
      `${relPath}: hardcoded secret fallback detected (validate fail-fast in shared/config/env.ts)`,
    );
  }
}

async function auditSingleTsFile(params: {
  targetRoot: string;
  relPath: string;
  multitenancy: boolean;
  i18nEnabled: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}): Promise<void> {
  const { targetRoot, relPath, multitenancy, i18nEnabled, graph, issues, warnings } = params;
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^modules\/([^/]+)\//)?.[1] ?? null;
  const isClientFile =
    relPath.endsWith(".svelte") ||
    relPath.endsWith(".astro") ||
    (ownerModule !== null &&
      (relPath === `modules/${ownerModule}/client.ts` ||
        relPath.startsWith(`modules/${ownerModule}/ui/`)));
  if (ownerModule && !graph.has(ownerModule)) graph.set(ownerModule, new Set());

  const ctx: TsFileContext = {
    relPath,
    content,
    lineCount: content.replace(/\r\n/g, "\n").split("\n").length,
    ownerModule,
    isClientFile,
    multitenancy,
    i18nEnabled,
    graph,
    issues,
    warnings,
  };
  for (const ref of extractTsImportRefs(content)) checkImportRef(ctx, ref);
  checkAuthAndEnv(ctx);
  checkWebAndCache(ctx);
  checkDebtRules(ctx);
  checkLocCeilings(ctx);
  checkSchemaHygiene(ctx);
  checkRepositoryHygiene(ctx);
  checkWebhookSecurity(ctx);
  checkI18nHygiene(ctx);
}

export async function scanTypeScriptBoundaries(params: {
  targetRoot: string;
  changedFiles?: Set<string>;
  multitenancy: boolean;
  i18nEnabled?: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}): Promise<number> {
  let scanned = 0;
  const patterns = [
    "src/**/*.{ts,js,svelte,astro}",
    "frontend/src/**/*.{ts,js,svelte,astro}",
    "modules/**/*.{ts,js,svelte}",
    "shared/**/*.{ts,js}",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, params.targetRoot)) {
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) continue;
      if (params.changedFiles && !params.changedFiles.has(relPath)) continue;
      scanned += 1;
      await auditSingleTsFile({ ...params, i18nEnabled: Boolean(params.i18nEnabled), relPath });
    }
  }
  return scanned;
}
