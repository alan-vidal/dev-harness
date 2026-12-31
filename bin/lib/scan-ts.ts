import { join, posix } from "node:path";
import { lineAtOffset } from "./line-utils.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";
import {
  checkClientBusinessLogic,
  checkDebtRules,
  checkEndpointAuthzAndInput,
  checkEndpointErrorWrappers,
  checkI18nHygiene,
  checkLocCeilings,
  checkRepositoryHygiene,
  checkSchemaHygiene,
  checkStrictSchemaValidation,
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

const AI_SDK_SPEC_RE = /^(?:@google\/genai|openai|@anthropic-ai\/sdk|ai)(?:\/|$)/;

function checkAiSdkImport(ctx: TsFileContext, spec: string, typeOnly: boolean): void {
  if (typeOnly || !AI_SDK_SPEC_RE.test(spec)) return;
  const { relPath, ownerModule, issues } = ctx;
  const isForbiddenZone =
    relPath.startsWith("src/routes/") ||
    relPath.startsWith("frontend/src/routes/") ||
    (ownerModule !== null && relPath.startsWith(`modules/${ownerModule}/domain/`));
  if (isForbiddenZone) {
    issues.push(
      `${relPath}: forbidden LLM SDK import outside Layer 10 (modules/ai/ or shared/ai/) (${spec})`,
    );
  }
}

function resolveTsModuleTarget(relPath: string, spec: string): string | null {
  const aliasMatch = spec.match(/^\$modules\/([^/'"]+)/);
  if (aliasMatch?.[1]) return aliasMatch[1];
  if (!spec.startsWith(".")) return null;
  const normalized = posix.normalize(posix.join(posix.dirname(relPath), spec));
  return normalized.match(/^modules\/([^/]+)/)?.[1] ?? null;
}

function isRelativeModuleServerBarrel(relPath: string, spec: string): boolean {
  if (!spec.startsWith(".")) return false;
  const normalized = posix.normalize(posix.join(posix.dirname(relPath), spec));
  return /^modules\/[^/]+(?:\/index(?:\.[jt]s)?)?$/.test(normalized);
}

function checkClientImportRef(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, isClientFile, issues } = ctx;
  if (!isClientFile || typeOnly) return;
  if (/(?:\/application\/|\/infrastructure\/)/.test(spec)) {
    issues.push(
      `${relPath}: client/UI layer must not import application or infrastructure (${spec})`,
    );
  }
  if (/(?:shared\/config\/env|\$env\/(?:static|dynamic)\/private)/.test(spec)) {
    issues.push(`${relPath}: client/UI file must not import private env module (${spec})`);
  }
  if (/^\$modules\/[^/'"]+$/.test(spec)) {
    issues.push(
      `${relPath}: client/UI file must import from '${spec}/client', not server barrel '${spec}'`,
    );
  }
  if (isRelativeModuleServerBarrel(relPath, spec)) {
    issues.push(
      `${relPath}: client/UI file must import from '$modules/<domain>/client', not relative server barrel (${spec})`,
    );
  }
}

const ALLOWED_MODULE_ROOT_ENTRIES = new Set([
  "index.ts",
  "client.ts",
  "schema.ts",
  "service.ts",
  "repository.ts",
  "contracts",
  "domain",
  "application",
  "infrastructure",
  "ui",
  "tests",
]);
const ALLOWED_DOMAIN_PACKAGES = new Set(["zod", "node:crypto"]);
const CACHE_CLIENT_RE = /^(?:ioredis|redis|valkey|@valkey\/|memjs)/;
const DB_CLIENT_RE = /^(?:drizzle-orm|postgres|pg|mysql2|mongodb|bun:sqlite)(?:\/|$)/;

function checkModuleTopology(relPath: string, ownerModule: string | null, issues: string[]): void {
  if (!ownerModule) return;
  const rest = relPath.slice(`modules/${ownerModule}/`.length);
  const firstSegment = rest.split("/")[0] ?? "";
  if (firstSegment && !ALLOWED_MODULE_ROOT_ENTRIES.has(firstSegment)) {
    issues.push(
      `${relPath}: unmapped module path '${firstSegment}' (place inside contracts/, domain/, application/, infrastructure/, ui/, tests/, or canonical root facade/compact files)`,
    );
  }
}

function isAllowedRelativeDomainImport(
  relPath: string,
  ownerModule: string,
  spec: string,
  typeOnly: boolean,
): boolean {
  const normalized = posix.normalize(posix.join(posix.dirname(relPath), spec));
  const sameMod = normalized.startsWith(`modules/${ownerModule}/`);
  const isForbiddenSibling =
    sameMod &&
    /\/(?:application|infrastructure|ui|schema|service|repository)(?:\/|$|\.)/.test(normalized);
  if (isForbiddenSibling) return false;
  if (sameMod) return true;
  return (
    normalized.includes("shared/errors") || (typeOnly && normalized.includes("shared/auth/context"))
  );
}

function checkDomainImportPurity(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, ownerModule, issues } = ctx;
  if (!ownerModule || !relPath.startsWith(`modules/${ownerModule}/domain/`)) return;

  if (spec.startsWith(".")) {
    if (!isAllowedRelativeDomainImport(relPath, ownerModule, spec, typeOnly)) {
      issues.push(
        `${relPath}: domain layer must not import infrastructure/ORM/src/framework (${spec})`,
      );
    }
    return;
  }

  const isAllowedAlias =
    spec.startsWith("$shared/errors") || (typeOnly && spec.startsWith("$shared/auth/context"));
  const pkgRoot = spec.startsWith("@")
    ? spec.split("/").slice(0, 2).join("/")
    : (spec.split("/")[0] ?? spec);
  if (!isAllowedAlias && !ALLOWED_DOMAIN_PACKAGES.has(pkgRoot)) {
    issues.push(
      `${relPath}: domain layer must not import infrastructure/ORM/src/framework (${spec})`,
    );
  }
}

function checkLayerDiAndPurity(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, ownerModule, issues } = ctx;
  if (!typeOnly && !relPath.startsWith("shared/cache/") && CACHE_CLIENT_RE.test(spec)) {
    issues.push(
      `${relPath}: cache client must be isolated inside shared/cache/ behind CachePort (${spec})`,
    );
  }
  if (!ownerModule) return;
  if (
    !typeOnly &&
    relPath.startsWith(`modules/${ownerModule}/application/`) &&
    (DB_CLIENT_RE.test(spec) || /shared\/database\/client/.test(spec))
  ) {
    issues.push(
      `${relPath}: application layer must not import ORM/DB client directly (inject repository interface via DI) (${spec})`,
    );
  }
  if (
    relPath.startsWith(`modules/${ownerModule}/contracts/`) &&
    /(?:\/(?:domain|application|infrastructure|ui)\/|drizzle-orm|shared\/database)/.test(spec)
  ) {
    issues.push(
      `${relPath}: contracts layer must stay pure and not import implementation layers (${spec})`,
    );
  }
  const isFacade =
    relPath === `modules/${ownerModule}/index.ts` || relPath === `modules/${ownerModule}/client.ts`;
  if (isFacade && /^drizzle-orm(?:\/|$)/.test(spec)) {
    issues.push(
      `${relPath}: public module facade must not import or leak ORM types/instances directly (${spec})`,
    );
  }
}

function checkImportRef(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, ownerModule, graph, issues } = ctx;
  const deepMatch = spec.match(
    /(?:\$?modules|\.\.)\/([^/]+)\/(domain|application|infrastructure|schema|service)(?:\/|$|\.)/,
  );
  if (deepMatch?.[1] && deepMatch[2] && deepMatch[1] !== ownerModule) {
    issues.push(
      `${relPath}: forbidden deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`,
    );
  }
  const targetMod = resolveTsModuleTarget(relPath, spec);
  if (ownerModule && targetMod && targetMod !== ownerModule) {
    graph.get(ownerModule)?.add(targetMod);
  }
  if (
    (relPath.startsWith("shared/") || relPath.startsWith("frontend/src/shared/")) &&
    targetMod !== null
  ) {
    issues.push(
      `${relPath}: shared layer must not import business module '${targetMod}' (${spec})`,
    );
  }
  if (
    (relPath.startsWith("src/") || relPath.startsWith("frontend/src/")) &&
    /^drizzle-orm(?:\/|$)/.test(spec)
  ) {
    issues.push(`${relPath}: forbidden ORM import in src/ delivery layer (${spec})`);
  }
  checkAiSdkImport(ctx, spec, typeOnly);
  checkDomainImportPurity(ctx, ref);
  checkLayerDiAndPurity(ctx, ref);
  checkClientImportRef(ctx, ref);
}

function pushLineIssue(
  relPath: string,
  content: string,
  regex: RegExp,
  message: string,
  issues: string[],
): void {
  const match = content.match(regex);
  if (!match) return;
  const lineTag = match.index !== undefined ? `:${lineAtOffset(content, match.index)}` : "";
  issues.push(`${relPath}${lineTag}: ${message}`);
}

function checkAuthAndEnv(ctx: TsFileContext): void {
  const { relPath, content, ownerModule, issues, hasAstGrep } = ctx;
  if (!hasAstGrep) {
    pushLineIssue(
      relPath,
      content,
      /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
      "empty catch block detected (use structured logger or typed error)",
      issues,
    );
  }
  if (ownerModule && relPath.startsWith(`modules/${ownerModule}/domain/`)) {
    if (!hasAstGrep) {
      pushLineIssue(
        relPath,
        content,
        /\b(?:process\.env|Bun\.env|import\.meta\.env)\b/,
        "domain layer must not access process.env/Bun.env directly",
        issues,
      );
    }
    const cleaned = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
    if (!hasAstGrep && /\b(?:fetch\s*\(|Bun\.sql\b)/.test(cleaned)) {
      pushLineIssue(
        relPath,
        content,
        /\b(?:fetch\s*\(|Bun\.sql\b)/,
        "domain layer must not perform direct I/O (fetch/Bun.sql)",
        issues,
      );
    }
  }
  if (
    (!hasAstGrep || relPath.endsWith(".svelte") || relPath.endsWith(".astro")) &&
    !relPath.startsWith("shared/logger/") &&
    !relPath.endsWith("/seed.ts")
  ) {
    pushLineIssue(
      relPath,
      content,
      /\bconsole\.(?:log|error|warn|debug|info)\s*\(/,
      "direct console.* call in production code (use shared/logger/)",
      issues,
    );
  }
  if (!hasAstGrep && relPath !== "modules/core/domain/rbac.ts") {
    pushLineIssue(
      relPath,
      content,
      /\broles\.includes\s*\(\s*["'](?:admin|super_admin|superadmin|root)["']\s*\)|\b(?:role|userRole|actorRole)\s*===?\s*["'](?:admin|super_admin|superadmin|root)["']/,
      "hardcoded role check detected (use requirePermission/hasPermission)",
      issues,
    );
  }
  pushLineIssue(
    relPath,
    content,
    /\b(?:process\.env|Bun\.env)\.[A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL)\s*(?:\|\||\?\?)\s*["'][^"']+["']/,
    "hardcoded secret fallback detected (validate fail-fast in shared/config/env.ts)",
    issues,
  );
  if (!hasAstGrep) {
    pushLineIssue(
      relPath,
      content,
      /\b(?:PUBLIC|VITE)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|TOKEN|DATABASE_URL|API_KEY|SIGNING_KEY)\b/,
      "secret exposed via PUBLIC_*/VITE_* client variable name",
      issues,
    );
  }
}

function extractAstroClientScripts(source: string): string {
  const withoutFrontmatter = source.replace(/^---[\s\S]*?---/, "");
  const scripts: string[] = [];
  for (const match of withoutFrontmatter.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    if (match[1]) scripts.push(match[1]);
  }
  return scripts.join("\n");
}

function checkAstroImports(ctx: TsFileContext): void {
  const frontmatter = ctx.content.match(/^---([\s\S]*?)---/)?.[1] ?? "";
  const serverCtx: TsFileContext = { ...ctx, isClientFile: false };
  for (const ref of extractTsImportRefs(frontmatter)) checkImportRef(serverCtx, ref);
  const clientScripts = extractAstroClientScripts(ctx.content);
  if (clientScripts.length > 0) {
    const clientCtx: TsFileContext = { ...ctx, isClientFile: true };
    for (const ref of extractTsImportRefs(clientScripts)) checkImportRef(clientCtx, ref);
  }
}

async function auditSingleTsFile(params: {
  targetRoot: string;
  relPath: string;
  multitenancy: boolean;
  i18nEnabled: boolean;
  hasAstGrep: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}): Promise<void> {
  const { targetRoot, relPath, multitenancy, i18nEnabled, hasAstGrep, graph, issues, warnings } =
    params;
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^modules\/([^/]+)\//)?.[1] ?? null;
  const isAstroFile = relPath.endsWith(".astro");
  const isClientFile =
    relPath.endsWith(".svelte") ||
    /^(?:frontend\/)?src\/routes\/(?:.+\/)?\+(?:page|layout)\.ts$/.test(relPath) ||
    /^(?:frontend\/)?src\/lib\/components\/.+\.ts$/.test(relPath) ||
    relPath.startsWith("frontend/src/lib/") ||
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
    hasAstGrep,
    graph,
    issues,
    warnings,
  };
  if (isAstroFile) {
    checkAstroImports(ctx);
  } else {
    for (const ref of extractTsImportRefs(content)) checkImportRef(ctx, ref);
  }
  checkModuleTopology(relPath, ownerModule, issues);
  checkAuthAndEnv(ctx);
  checkWebAndCache(ctx);
  checkDebtRules(ctx);
  checkLocCeilings(ctx);
  checkSchemaHygiene(ctx);
  checkRepositoryHygiene(ctx);
  checkWebhookSecurity(ctx);
  checkEndpointAuthzAndInput(ctx);
  checkEndpointErrorWrappers(ctx);
  checkStrictSchemaValidation(ctx);
  checkClientBusinessLogic(ctx);
  checkI18nHygiene(ctx);
}

async function checkPublicEnvExampleSecrets(targetRoot: string, issues: string[]): Promise<void> {
  const envFile = Bun.file(join(targetRoot, ".env.example"));
  if (!(await envFile.exists())) return;
  const text = await envFile.text();
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (
      /^(?:PUBLIC|VITE)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|TOKEN|DATABASE_URL|API_KEY|SIGNING_KEY)\s*=/.test(
        trimmed,
      )
    ) {
      issues.push(
        `.env.example: secret variable '${trimmed.split("=")[0]}' must not use PUBLIC_*/VITE_* prefix`,
      );
    }
  }
}

async function collectModuleGraphEdges(
  targetRoot: string,
  relPath: string,
  graph: Map<string, Set<string>>,
): Promise<void> {
  const ownerModule = relPath.match(/^modules\/([^/]+)\//)?.[1] ?? null;
  if (!ownerModule) return;
  if (!graph.has(ownerModule)) graph.set(ownerModule, new Set());
  const content = await Bun.file(join(targetRoot, relPath)).text();
  for (const ref of extractTsImportRefs(content)) {
    const targetMod = resolveTsModuleTarget(relPath, ref.spec);
    if (targetMod && targetMod !== ownerModule) graph.get(ownerModule)?.add(targetMod);
  }
}

export async function scanTypeScriptBoundaries(params: {
  targetRoot: string;
  changedFiles?: Set<string>;
  multitenancy: boolean;
  i18nEnabled?: boolean;
  hasAstGrep?: boolean;
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}): Promise<number> {
  let scanned = 0;
  const patterns = [
    "src/**/*.{ts,js,tsx,jsx,svelte,astro}",
    "frontend/src/**/*.{ts,js,tsx,jsx,svelte,astro}",
    "modules/**/*.{ts,js,tsx,jsx,svelte}",
    "shared/**/*.{ts,js}",
  ];
  for (const pattern of patterns) {
    for (const relPath of await listSortedGlob(pattern, params.targetRoot)) {
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) continue;
      if (params.changedFiles && !params.changedFiles.has(relPath)) {
        if (relPath.startsWith("modules/")) {
          await collectModuleGraphEdges(params.targetRoot, relPath, params.graph);
        }
        continue;
      }
      scanned += 1;
      await auditSingleTsFile({
        ...params,
        i18nEnabled: Boolean(params.i18nEnabled),
        hasAstGrep: Boolean(params.hasAstGrep),
        relPath,
      });
    }
  }
  await checkPublicEnvExampleSecrets(params.targetRoot, params.issues);
  return scanned;
}
