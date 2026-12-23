import { join } from "node:path";
import {
  COMPACT_SERVICE_MAX_LOC,
  HARD_SERVICE_MAX_LOC,
  HARD_SHARED_MAX_LOC,
  HARD_SVELTE_MAX_LOC,
  SERVICE_MAX_LOC,
  SVELTE_MAX_LOC,
} from "./manifest.ts";
import { detectUnsafeSqlInText } from "./verify-diff.ts";

export interface TsImportRef {
  spec: string;
  typeOnly: boolean;
}

export interface ArchScanOptions {
  changedFiles?: Set<string>;
  multitenancy?: boolean;
}

export const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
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

function stripCommentsForImportScan(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\r\n]*/g, "$1");
}

export function extractTsImportRefs(source: string): TsImportRef[] {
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

export function hasUnsanitizedSvelteHtml(content: string): boolean {
  for (const match of content.matchAll(/\{@html\s+([^}]+)\}/g)) {
    const expr = (match[1] ?? "").trim();
    if (!/^(?:DOMPurify\.sanitize|sanitizeHtml)\s*\(/.test(expr)) return true;
  }
  return false;
}

function checkTsImportRef(
  relPath: string,
  ref: TsImportRef,
  ownerModule: string | null,
  isClientFile: boolean,
  graph: Map<string, Set<string>>,
  issues: string[],
): void {
  const { spec, typeOnly } = ref;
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

function checkTsAuthAndEnv(
  relPath: string,
  content: string,
  ownerModule: string | null,
  issues: string[],
): void {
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

function checkTsWebAndCache(
  relPath: string,
  content: string,
  issues: string[],
  warnings: string[],
): void {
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

function checkTsDebtAndHygiene(relPath: string, content: string, issues: string[]): void {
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

function checkSchemaHygiene(
  relPath: string,
  content: string,
  ownerModule: string | null,
  multitenancy: boolean,
  issues: string[],
  warnings: string[],
): void {
  const isSchema = Boolean(
    ownerModule &&
      (relPath === `modules/${ownerModule}/schema.ts` ||
        relPath === `modules/${ownerModule}/infrastructure/schema.ts`),
  );
  if (!isSchema) return;
  if (!content.includes("created_at") || !content.includes("updated_at")) {
    warnings.push(`${relPath}: schema missing standard created_at/updated_at lifecycle columns`);
  }
  if (multitenancy && ownerModule !== "core" && !content.includes("tenant_id")) {
    issues.push(`${relPath}: multi-tenant project requires 'tenant_id' column in module schema`);
  }
}

function checkTsLocAndSchema(
  relPath: string,
  content: string,
  lineCount: number,
  ownerModule: string | null,
  multitenancy: boolean,
  issues: string[],
  warnings: string[],
): void {
  const isAppService = Boolean(
    ownerModule &&
      relPath.startsWith(`modules/${ownerModule}/application/`) &&
      relPath.endsWith(".ts"),
  );
  if (isAppService && lineCount > HARD_SERVICE_MAX_LOC) {
    issues.push(
      `${relPath}: ${lineCount} LOC exceeds hard service ceiling (${HARD_SERVICE_MAX_LOC} LOC)`,
    );
  } else if (isAppService && lineCount > SERVICE_MAX_LOC) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds soft service ceiling (${SERVICE_MAX_LOC} LOC)`,
    );
  }

  if (
    ownerModule &&
    relPath === `modules/${ownerModule}/service.ts` &&
    lineCount > COMPACT_SERVICE_MAX_LOC
  ) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds compact module ceiling (${COMPACT_SERVICE_MAX_LOC} LOC; promote to domain/application/infrastructure)`,
    );
  }
  if (relPath.endsWith(".svelte") && lineCount > HARD_SVELTE_MAX_LOC) {
    issues.push(
      `${relPath}: ${lineCount} LOC exceeds hard Svelte ceiling (${HARD_SVELTE_MAX_LOC} LOC)`,
    );
  } else if (relPath.endsWith(".svelte") && lineCount > SVELTE_MAX_LOC) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds soft Svelte ceiling (${SVELTE_MAX_LOC} LOC)`,
    );
  }
  if (relPath.startsWith("shared/") && relPath.endsWith(".ts") && lineCount > HARD_SHARED_MAX_LOC) {
    issues.push(
      `${relPath}: ${lineCount} LOC exceeds hard shared/ ceiling (${HARD_SHARED_MAX_LOC} LOC)`,
    );
  }
  checkSchemaHygiene(relPath, content, ownerModule, multitenancy, issues, warnings);
}

function checkSecretsInContent(relPath: string, content: string, issues: string[]): void {
  for (const secret of SECRET_PATTERNS) {
    if (secret.regex.test(content)) {
      issues.push(`${relPath}: potential literal ${secret.label} detected in source code`);
    }
  }
}

export async function scanSecretsInFiles(
  targetRoot: string,
  patterns: readonly string[],
  issues: string[],
  changedFiles?: Set<string>,
): Promise<number> {
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath)) continue;
      if (changedFiles && !changedFiles.has(relPath)) continue;
      seen.add(relPath);
      const file = Bun.file(join(targetRoot, relPath));
      if (await file.exists()) checkSecretsInContent(relPath, await file.text(), issues);
    }
  }
  return seen.size;
}

async function auditTsFile(
  targetRoot: string,
  relPath: string,
  multitenancy: boolean,
  issues: string[],
  warnings: string[],
  graph: Map<string, Set<string>>,
): Promise<void> {
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const lineCount = content.replace(/\r\n/g, "\n").split("\n").length;
  const ownerModule = relPath.match(/^modules\/([^/]+)\//)?.[1] ?? null;
  const isClientFile =
    relPath.endsWith(".svelte") ||
    (ownerModule !== null &&
      (relPath === `modules/${ownerModule}/client.ts` ||
        relPath.startsWith(`modules/${ownerModule}/ui/`)));

  if (ownerModule && !graph.has(ownerModule)) graph.set(ownerModule, new Set());
  for (const ref of extractTsImportRefs(content)) {
    checkTsImportRef(relPath, ref, ownerModule, isClientFile, graph, issues);
  }
  checkTsAuthAndEnv(relPath, content, ownerModule, issues);
  checkTsWebAndCache(relPath, content, issues, warnings);
  checkTsDebtAndHygiene(relPath, content, issues);
  checkTsLocAndSchema(relPath, content, lineCount, ownerModule, multitenancy, issues, warnings);
}

async function scanTypeScriptBoundaries(
  targetRoot: string,
  options: ArchScanOptions,
  issues: string[],
  warnings: string[],
  graph: Map<string, Set<string>>,
): Promise<number> {
  let scanned = 0;
  const patterns = [
    "src/**/*.{ts,js,svelte}",
    "frontend/src/**/*.{ts,js,svelte}",
    "modules/**/*.{ts,js,svelte}",
    "shared/**/*.{ts,js}",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) continue;
      if (options.changedFiles && !options.changedFiles.has(relPath)) continue;
      scanned += 1;
      await auditTsFile(
        targetRoot,
        relPath,
        Boolean(options.multitenancy),
        issues,
        warnings,
        graph,
      );
    }
  }
  return scanned;
}

function checkGoImportSpec(
  relPath: string,
  spec: string,
  ownerModule: string | null,
  graphKey: string | null,
  graph: Map<string, Set<string>>,
  issues: string[],
): void {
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

async function auditGoFile(
  targetRoot: string,
  relPath: string,
  issues: string[],
  graph: Map<string, Set<string>>,
): Promise<void> {
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^internal\/modules\/([^/]+)\//)?.[1] ?? null;
  const graphKey = ownerModule ? `go:${ownerModule}` : null;
  if (graphKey && !graph.has(graphKey)) graph.set(graphKey, new Set());
  for (const spec of extractGoImports(content)) {
    checkGoImportSpec(relPath, spec, ownerModule, graphKey, graph, issues);
  }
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

async function scanGoBoundaries(
  targetRoot: string,
  issues: string[],
  graph: Map<string, Set<string>>,
  changedFiles?: Set<string>,
): Promise<number> {
  let scanned = 0;
  const patterns = [
    "internal/modules/**/*.go",
    "internal/transport/**/*.go",
    "internal/workflows/**/*.go",
    "cmd/**/*.go",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (relPath.endsWith("_test.go")) continue;
      if (changedFiles && !changedFiles.has(relPath)) continue;
      scanned += 1;
      await auditGoFile(targetRoot, relPath, issues, graph);
    }
  }
  return scanned;
}

async function scanSqlMigrations(
  targetRoot: string,
  issues: string[],
  changedFiles?: Set<string>,
): Promise<number> {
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

export async function checkArchitectureBoundaries(
  targetRoot: string,
  options: ArchScanOptions = {},
): Promise<{ issues: string[]; warnings: string[]; scannedFiles: number }> {
  const issues: string[] = [];
  const warnings: string[] = [];
  const moduleGraph = new Map<string, Set<string>>();

  const tsCount = await scanTypeScriptBoundaries(
    targetRoot,
    options,
    issues,
    warnings,
    moduleGraph,
  );
  const goCount = await scanGoBoundaries(targetRoot, issues, moduleGraph, options.changedFiles);
  const sqlCount = await scanSqlMigrations(targetRoot, issues, options.changedFiles);
  await scanSecretsInFiles(
    targetRoot,
    [
      "src/**/*.{ts,js,svelte}",
      "frontend/src/**/*.{ts,js,svelte}",
      "modules/**/*.{ts,js,svelte}",
      "shared/**/*.{ts,js}",
      "internal/**/*.go",
      "cmd/**/*.go",
      "tests/**/*.{ts,js,go}",
      "fixtures/**/*",
      "docs/PRD.md",
      "docs/specs/**/*.md",
      ".harness/memory/**/*.{md,jsonl}",
    ],
    issues,
    options.changedFiles,
  );
  issues.push(...detectModuleCycles(moduleGraph));

  return { issues, warnings, scannedFiles: tsCount + goCount + sqlCount };
}
