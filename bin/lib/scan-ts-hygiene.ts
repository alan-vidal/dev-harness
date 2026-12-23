import {
  COMPACT_SERVICE_MAX_LOC,
  HARD_SERVICE_MAX_LOC,
  HARD_SHARED_MAX_LOC,
  HARD_SVELTE_MAX_LOC,
  SERVICE_MAX_LOC,
  SVELTE_MAX_LOC,
} from "./manifest.ts";

export interface TsFileContext {
  relPath: string;
  content: string;
  lineCount: number;
  ownerModule: string | null;
  isClientFile: boolean;
  multitenancy: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}

export function hasUnsanitizedSvelteHtml(content: string): boolean {
  for (const match of content.matchAll(/\{@html\s+([^}]+)\}/g)) {
    const expr = (match[1] ?? "").trim();
    if (!/^(?:DOMPurify\.sanitize|sanitizeHtml)\s*\(/.test(expr)) return true;
  }
  return false;
}

export function checkWebAndCache(ctx: TsFileContext): void {
  const { relPath, content, issues, warnings } = ctx;
  if (relPath.endsWith(".svelte") && hasUnsanitizedSvelteHtml(content)) {
    issues.push(`${relPath}: unsanitized {@html} detected (potential XSS; sanitize explicitly)`);
  }
  const hasSqlInterp =
    /(?:sql\.raw|Bun\.sql\.unsafe)\s*\(\s*`[^`]*\$\{/.test(content) ||
    /\b(?:sql\.raw|db\.execute)\s*\(\s*["'][^"']*SELECT[^"']*["']\s*\+/i.test(content);
  if (hasSqlInterp) {
    issues.push(
      `${relPath}: interpolated template inside sql.raw() detected (use parameterized SQL)`,
    );
  }
  if (/\.keys\s*\(\s*["'][^"']*\*[^"']*["']\s*\)|\bKEYS\s+\*/.test(content)) {
    issues.push(
      `${relPath}: wildcard cache KEYS * / .keys('*') detected (blocks Valkey; use namespace versioning)`,
    );
  }
  if (
    /\b(?:requirePermission|ActorContext)\b/.test(content) &&
    /Cache-Control["']?\s*[:,]\s*["'][^"']*\bpublic\b/i.test(content)
  ) {
    warnings.push(
      `${relPath}: Cache-Control 'public' detected alongside auth/RBAC context (use 'private, no-store')`,
    );
  }
}

export function checkDebtRules(ctx: TsFileContext): void {
  const { relPath, content, issues } = ctx;
  if (/\/\/\s*(?:@ts-ignore|@ts-nocheck)\b/.test(content)) {
    issues.push(`${relPath}: forbidden @ts-ignore/@ts-nocheck suppression detected`);
  }
  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    if (/\/\/\s*biome-ignore\s+/.test(line) && !/biome-ignore\s+[^:\n]+:\s*\S+/.test(line)) {
      issues.push(`${relPath}: unjustified biome-ignore without ': <reason>' explanation`);
      break;
    }
    if (
      /\/\/.*\b(?:TODO|FIXME)\b/.test(line) &&
      !/\b(?:TODO|FIXME)\((?:#\d+|[A-Z]{2,10}-\d+)\)/.test(line)
    ) {
      issues.push(`${relPath}: unticketed TODO/FIXME detected (use TODO(#123): format)`);
      break;
    }
  }
  if (
    relPath.startsWith("shared/events/") &&
    relPath.endsWith(".ts") &&
    /export\s+(?:interface|type)\s+[A-Z]/.test(content) &&
    !/\bversion\s*\??\s*:/.test(content)
  ) {
    issues.push(
      `${relPath}: exported event contract in shared/events/ must declare a 'version' field`,
    );
  }
}

function checkCeiling(params: {
  relPath: string;
  lineCount: number;
  soft: number;
  hard: number;
  kind: string;
  issues: string[];
  warnings: string[];
}): void {
  if (params.lineCount > params.hard) {
    params.issues.push(
      `${params.relPath}: ${params.lineCount} LOC exceeds hard ${params.kind} ceiling (${params.hard} LOC)`,
    );
  } else if (params.lineCount > params.soft) {
    params.warnings.push(
      `${params.relPath}: ${params.lineCount} LOC exceeds soft ${params.kind} ceiling (${params.soft} LOC)`,
    );
  }
}

export function checkLocCeilings(ctx: TsFileContext): void {
  const { relPath, lineCount, ownerModule, issues, warnings } = ctx;
  const isAppService =
    ownerModule !== null &&
    relPath.startsWith(`modules/${ownerModule}/application/`) &&
    relPath.endsWith(".ts");
  if (isAppService) {
    checkCeiling({
      relPath,
      lineCount,
      soft: SERVICE_MAX_LOC,
      hard: HARD_SERVICE_MAX_LOC,
      kind: "service",
      issues,
      warnings,
    });
  }
  if (
    ownerModule &&
    relPath === `modules/${ownerModule}/service.ts` &&
    lineCount > COMPACT_SERVICE_MAX_LOC
  ) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds compact module ceiling (${COMPACT_SERVICE_MAX_LOC} LOC)`,
    );
  }
  if (relPath.endsWith(".svelte")) {
    checkCeiling({
      relPath,
      lineCount,
      soft: SVELTE_MAX_LOC,
      hard: HARD_SVELTE_MAX_LOC,
      kind: "Svelte",
      issues,
      warnings,
    });
  }
  if (relPath.startsWith("shared/") && relPath.endsWith(".ts") && lineCount > HARD_SHARED_MAX_LOC) {
    issues.push(
      `${relPath}: ${lineCount} LOC exceeds hard shared/ ceiling (${HARD_SHARED_MAX_LOC} LOC)`,
    );
  }
}

export function checkSchemaHygiene(ctx: TsFileContext): void {
  const { relPath, content, ownerModule, multitenancy, issues, warnings } = ctx;
  const isSchema =
    ownerModule !== null &&
    (relPath === `modules/${ownerModule}/schema.ts` ||
      relPath === `modules/${ownerModule}/infrastructure/schema.ts`);
  if (!isSchema) return;
  if (!content.includes("created_at") || !content.includes("updated_at")) {
    warnings.push(`${relPath}: schema missing standard created_at/updated_at lifecycle columns`);
  }
  if (multitenancy && ownerModule !== "core" && !content.includes("tenant_id")) {
    issues.push(`${relPath}: multi-tenant project requires 'tenant_id' column in module schema`);
  }
}
