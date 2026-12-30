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
  i18nEnabled: boolean;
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

export function hasUnsanitizedAstroHtml(content: string): boolean {
  for (const match of content.matchAll(/\bset:html\s*=\s*\{([^}]+)\}/g)) {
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
  if (relPath.endsWith(".astro") && hasUnsanitizedAstroHtml(content)) {
    issues.push(`${relPath}: unsanitized set:html detected (potential XSS; sanitize explicitly)`);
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
      /\/\/\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?\b/.test(line) &&
      !/(?:oxlint|eslint)-disable(?:-next-line|-line)?\s+[^:\n]+(?:--|:)\s*\S+/.test(line)
    ) {
      issues.push(
        `${relPath}: unjustified oxlint/eslint-disable without '-- <reason>' or ': <reason>' explanation`,
      );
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
  const definesRealTable = /\b(?:pgTable|mysqlTable|sqliteTable)\s*\(/.test(content);
  if (!definesRealTable) return;
  if (!/\b(?:deleted_at|is_active)\b/.test(content)) {
    issues.push(
      `${relPath}: table schema missing soft-delete lifecycle column (deleted_at or is_active)`,
    );
  }
  if (/\b(?:base64_data|image_base64|file_base64)\b|data:image\//i.test(content)) {
    issues.push(
      `${relPath}: base64 binary/image storage detected in relational table schema (use object storage)`,
    );
  }
  if (/\.references\s*\(/.test(content) && !/\b(?:uniqueIndex|index)\s*\(/.test(content)) {
    issues.push(
      `${relPath}: foreign key .references() declared without B-Tree index()/uniqueIndex() in schema`,
    );
  }
}

export function checkRepositoryHygiene(ctx: TsFileContext): void {
  const { relPath, content, ownerModule, multitenancy, issues } = ctx;
  const isRepo =
    ownerModule !== null &&
    (relPath.startsWith(`modules/${ownerModule}/infrastructure/repository`) ||
      relPath === `modules/${ownerModule}/repository.ts` ||
      relPath === `modules/${ownerModule}/service.ts`);
  if (!isRepo) return;

  const hasDbQuery =
    /\b(?:SELECT|UPDATE|DELETE)\b[\s\S]{0,200}\bFROM\b/i.test(content) ||
    /\.\s*(?:select|update|delete|execute)\s*\(/.test(content);
  if (!hasDbQuery) return;

  if (
    multitenancy &&
    ownerModule !== "core" &&
    !/\b(?:tenant_id|tenantId|withTenant|setTenantContext)\b/.test(content)
  ) {
    issues.push(
      `${relPath}: multi-tenant repository query missing tenant_id/tenantId isolation predicate`,
    );
  }
  const hasRawSelect = /\bSELECT\b[\s\S]{0,200}\bFROM\b/i.test(content);
  const hasBound = /\b(?:LIMIT|COUNT\s*\(|WHERE\s+[\w.]*id\s*=)\b/i.test(content);
  if (hasRawSelect && !hasBound) {
    issues.push(`${relPath}: unbounded SQL SELECT without LIMIT or primary-key WHERE predicate`);
  }
  const hasDrizzleSelect = /\.select\s*\([\s\S]{0,200}\.from\s*\(/.test(content);
  const hasDrizzleBound = /\.limit\s*\(|\bcount\s*\(|\.where\s*\(\s*eq\s*\([^)]*\.id\b/i.test(
    content,
  );
  if (hasDrizzleSelect && !hasDrizzleBound) {
    issues.push(
      `${relPath}: unbounded Drizzle .select().from() query without .limit(), count(), or primary-key WHERE`,
    );
  }
}

export function checkWebhookSecurity(ctx: TsFileContext): void {
  const { relPath, content, issues } = ctx;
  if (!/^(?:frontend\/)?src\/routes\/api\/webhooks\/.+\/\+server\.ts$/.test(relPath)) return;
  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
  const hasSigCall =
    /\b(?:verifyWebhook|verifySignature|timingSafeEqual|CryptoHasher|createHmac|constructEvent)\s*\(/i.test(
      stripped,
    );
  if (!hasSigCall) {
    issues.push(
      `${relPath}: webhook handler missing HMAC/signature verification call (comments/variable names do not satisfy this check)`,
    );
  }
}

function stripTsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
}

export function checkEndpointAuthzAndInput(ctx: TsFileContext): void {
  const { relPath, content, issues } = ctx;
  const isServerEndpoint = /^(?:frontend\/)?src\/routes\/.+\/\+server\.ts$/.test(relPath);
  const isPageAction =
    /^(?:frontend\/)?src\/routes\/.+\/\+page\.server\.ts$/.test(relPath) &&
    /\bexport\s+const\s+actions\b/.test(content);
  if (!isServerEndpoint && !isPageAction) return;
  if (/\/(?:healthz|api\/webhooks)\//.test(relPath)) return;

  const isPublic = /\/\/\s*@public-route\s*:\s*\S+/.test(content);
  const stripped = stripTsComments(content);
  if (
    !isPublic &&
    !/\b(?:requirePermission|guarded|verifySession|requireAuth)\s*\(/.test(stripped)
  ) {
    issues.push(
      `${relPath}: endpoint/action missing authorization call (requirePermission/guarded/verifySession) or '// @public-route: <reason>'`,
    );
  }
  if (
    /\brequest\.(?:json|formData)\s*\(/.test(stripped) &&
    !/\.(?:safeParse|parse)\s*\(|\bparseStrictObject\s*\(|\bparseStrict\s*\(/.test(stripped)
  ) {
    issues.push(
      `${relPath}: request.json()/formData() parsed without strict runtime validator (.safeParse/.parse/parseStrictObject)`,
    );
  }
}

export function checkStrictSchemaValidation(ctx: TsFileContext): void {
  const { relPath, content, issues } = ctx;
  if (!/^modules\/[^/]+\/contracts\/schemas\.ts$/.test(relPath)) return;
  const stripped = stripTsComments(content);
  const inputSchemaRe =
    /export\s+const\s+(?:create|update|[a-zA-Z0-9_]*(?:Input|Payload|Body))Schema\s*=\s*z\.object\s*\(/g;
  for (const match of stripped.matchAll(inputSchemaRe)) {
    const start = match.index ?? 0;
    const window = stripped.slice(start, start + 400);
    if (!/\.strict\s*\(/.test(window)) {
      issues.push(
        `${relPath}: input Zod schema uses z.object() without .strict() (use z.strictObject() to prevent mass assignment)`,
      );
      return;
    }
  }
}

export function checkClientBusinessLogic(ctx: TsFileContext): void {
  const { relPath, content, isClientFile, issues } = ctx;
  if (!isClientFile) return;
  const stripped = stripTsComments(content);
  if (
    /\bfunction\s+(?:calculatePrice|applyDiscount|verifySubscription|enforcePaywall|checkQuota)\b|\bconst\s+(?:calculatePrice|applyDiscount|verifySubscription|enforcePaywall|checkQuota)\s*=/.test(
      stripped,
    )
  ) {
    issues.push(
      `${relPath}: pricing/discount/paywall/quota logic must reside exclusively on the server, never in client files`,
    );
  }
}

export function checkI18nHygiene(ctx: TsFileContext): void {
  const { relPath, content, i18nEnabled, issues } = ctx;
  if (!i18nEnabled) return;
  if (!relPath.endsWith(".svelte") && !relPath.endsWith(".astro")) return;
  const markup = content
    .replace(/^---[\s\S]*?---/, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const tagRe = /<(h[1-6]|p|button|label|th)\b([^>]*)>([^<>{}]+)<\/\1>/gi;
  for (const match of markup.matchAll(tagRe)) {
    const attrs = match[2] ?? "";
    if (/aria-hidden\s*=\s*["']true["']|data-i18n-ignore/i.test(attrs)) continue;
    const text = (match[3] ?? "").trim();
    if (/[A-Za-zÀ-ÿ]{3,}/.test(text)) {
      issues.push(
        `${relPath}: hardcoded visible UI text ('${text.slice(0, 32)}') with i18n_enabled: true (use i18n message key)`,
      );
      return;
    }
  }
}
