import { join } from "node:path";
import { SERVICE_MAX_LOC, SVELTE_MAX_LOC } from "./manifest.ts";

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

export function extractTsImports(source: string): string[] {
  const specifiers: string[] = [];
  const staticRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;
  const sideEffectRe = /(?:^|[\n;])\s*import\s+["']([^"']+)["']/g;
  const dynamicRe = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;

  for (const regex of [staticRe, sideEffectRe, dynamicRe]) {
    for (const match of source.matchAll(regex)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

export function extractGoImports(source: string): string[] {
  const imports: string[] = [];
  const singleRegex = /^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/gm;
  for (const match of source.matchAll(singleRegex)) {
    if (match[1]) imports.push(match[1]);
  }
  const blockRegex = /import\s*\(([\s\S]*?)\)/g;
  for (const block of source.matchAll(blockRegex)) {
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
    if (!/^(?:DOMPurify\.sanitize|sanitizeHtml)\s*\(/.test(expr)) {
      return true;
    }
  }
  return false;
}

function checkTsImportSpec(
  relPath: string,
  spec: string,
  ownerModule: string | null,
  isClientFile: boolean,
  graph: Map<string, Set<string>>,
  issues: string[],
): void {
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
  if (relPath.startsWith("src/") && /^drizzle-orm(?:\/|$)/.test(spec)) {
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
  if (isClientFile && /(?:\/application\/|\/infrastructure\/)/.test(spec)) {
    issues.push(
      `${relPath}: client/UI layer must not import application or infrastructure (${spec})`,
    );
  }
  if (isClientFile && /^\$modules\/[^/'"]+$/.test(spec)) {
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

function checkTsLocCeilings(
  relPath: string,
  lineCount: number,
  ownerModule: string | null,
  warnings: string[],
): void {
  if (
    ownerModule &&
    relPath.startsWith(`modules/${ownerModule}/application/`) &&
    relPath.endsWith(".ts") &&
    lineCount > SERVICE_MAX_LOC
  ) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds soft service ceiling (${SERVICE_MAX_LOC} LOC)`,
    );
  }
  if (relPath.endsWith(".svelte") && lineCount > SVELTE_MAX_LOC) {
    warnings.push(
      `${relPath}: ${lineCount} LOC exceeds soft Svelte ceiling (${SVELTE_MAX_LOC} LOC)`,
    );
  }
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
): Promise<number> {
  const seen = new Set<string>();
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (seen.has(relPath)) continue;
      seen.add(relPath);
      const file = Bun.file(join(targetRoot, relPath));
      if (await file.exists()) {
        checkSecretsInContent(relPath, await file.text(), issues);
      }
    }
  }
  return seen.size;
}

async function auditTsFile(
  targetRoot: string,
  relPath: string,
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

  if (ownerModule && !graph.has(ownerModule)) {
    graph.set(ownerModule, new Set());
  }
  for (const spec of extractTsImports(content)) {
    checkTsImportSpec(relPath, spec, ownerModule, isClientFile, graph, issues);
  }
  checkTsAuthAndEnv(relPath, content, ownerModule, issues);
  checkTsWebAndCache(relPath, content, issues, warnings);
  checkTsLocCeilings(relPath, lineCount, ownerModule, warnings);
}

async function scanTypeScriptBoundaries(
  targetRoot: string,
  issues: string[],
  warnings: string[],
  graph: Map<string, Set<string>>,
): Promise<number> {
  let scanned = 0;
  const patterns = [
    "src/**/*.{ts,js,svelte}",
    "modules/**/*.{ts,js,svelte}",
    "shared/**/*.{ts,js}",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) continue;
      scanned += 1;
      await auditTsFile(targetRoot, relPath, issues, warnings, graph);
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
  if (graphKey && !graph.has(graphKey)) {
    graph.set(graphKey, new Set());
  }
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
}

async function scanGoBoundaries(
  targetRoot: string,
  issues: string[],
  graph: Map<string, Set<string>>,
): Promise<number> {
  let scanned = 0;
  for (const pattern of ["internal/modules/**/*.go", "internal/transport/**/*.go"]) {
    for (const relPath of await listSortedGlob(pattern, targetRoot)) {
      if (relPath.endsWith("_test.go")) continue;
      scanned += 1;
      await auditGoFile(targetRoot, relPath, issues, graph);
    }
  }
  return scanned;
}

export async function checkArchitectureBoundaries(
  targetRoot: string,
): Promise<{ issues: string[]; warnings: string[]; scannedFiles: number }> {
  const issues: string[] = [];
  const warnings: string[] = [];
  const moduleGraph = new Map<string, Set<string>>();

  const tsCount = await scanTypeScriptBoundaries(targetRoot, issues, warnings, moduleGraph);
  const goCount = await scanGoBoundaries(targetRoot, issues, moduleGraph);
  await scanSecretsInFiles(
    targetRoot,
    [
      "src/**/*.{ts,js,svelte}",
      "modules/**/*.{ts,js,svelte}",
      "shared/**/*.{ts,js}",
      "internal/**/*.go",
      "tests/**/*.{ts,js,go}",
      "fixtures/**/*",
      "docs/PRD.md",
      "docs/specs/**/*.md",
      ".harness/memory/**/*.{md,jsonl}",
    ],
    issues,
  );
  issues.push(...detectModuleCycles(moduleGraph));

  return { issues, warnings, scannedFiles: tsCount + goCount };
}
