import { join } from "node:path";
import { listSortedGlob } from "./scan-sql-secrets.ts";
import {
  checkClientBusinessLogic,
  checkDebtRules,
  checkEndpointAuthzAndInput,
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

function checkImportRef(ctx: TsFileContext, ref: TsImportRef): void {
  const { spec, typeOnly } = ref;
  const { relPath, ownerModule, isClientFile, graph, issues } = ctx;
  const deepMatch = spec.match(
    /(?:\$?modules|\.\.)\/([^/]+)\/(domain|application|infrastructure|schema|service)(?:\/|$|\.)/,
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
  checkAiSdkImport(ctx, spec, typeOnly);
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
  if (
    isClientFile &&
    !typeOnly &&
    /(?:shared\/config\/env|\$env\/(?:static|dynamic)\/private)/.test(spec)
  ) {
    issues.push(`${relPath}: client/UI file must not import private env module (${spec})`);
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
  if (
    /\b(?:PUBLIC|VITE)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|TOKEN|DATABASE_URL|API_KEY|SIGNING_KEY)\b/.test(
      content,
    )
  ) {
    issues.push(`${relPath}: secret exposed via PUBLIC_*/VITE_* client variable name`);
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
  graph: Map<string, Set<string>>;
  issues: string[];
  warnings: string[];
}): Promise<void> {
  const { targetRoot, relPath, multitenancy, i18nEnabled, graph, issues, warnings } = params;
  const content = await Bun.file(join(targetRoot, relPath)).text();
  const ownerModule = relPath.match(/^modules\/([^/]+)\//)?.[1] ?? null;
  const isAstroFile = relPath.endsWith(".astro");
  const isClientFile =
    relPath.endsWith(".svelte") ||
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
  if (isAstroFile) {
    checkAstroImports(ctx);
  } else {
    for (const ref of extractTsImportRefs(content)) checkImportRef(ctx, ref);
  }
  checkAuthAndEnv(ctx);
  checkWebAndCache(ctx);
  checkDebtRules(ctx);
  checkLocCeilings(ctx);
  checkSchemaHygiene(ctx);
  checkRepositoryHygiene(ctx);
  checkWebhookSecurity(ctx);
  checkEndpointAuthzAndInput(ctx);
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
  await checkPublicEnvExampleSecrets(params.targetRoot, params.issues);
  return scanned;
}
