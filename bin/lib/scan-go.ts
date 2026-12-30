import { join } from "node:path";
import { HARD_SERVICE_MAX_LOC, HARD_SHARED_MAX_LOC } from "./manifest.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

interface GoFileContext {
  relPath: string;
  ownerModule: string | null;
  graphKey: string | null;
  graph: Map<string, Set<string>>;
  issues: string[];
}

const GO_DOMAIN_FORBIDDEN_IMPORTS =
  /(?:\/infrastructure(?:\/|$)|internal\/transport|github\.com\/jackc\/pgx|^database\/sql$|^net\/http$|github\.com\/go-chi\/chi|connectrpc\.com\/connect|github\.com\/valkey-io\/valkey-go|github\.com\/redis\/go-redis)/;
const GO_AI_SDK_IMPORTS =
  /(?:google\.golang\.org\/genai|github\.com\/openai\/openai-go|github\.com\/anthropics\/anthropic-sdk-go)/;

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
    GO_AI_SDK_IMPORTS.test(spec) &&
    (relPath.startsWith("internal/transport/") ||
      (ownerModule !== null && relPath.startsWith(`internal/modules/${ownerModule}/domain/`)))
  ) {
    issues.push(`${relPath}: forbidden Go LLM SDK import outside internal/modules/ai/ (${spec})`);
  }
  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
    GO_DOMAIN_FORBIDDEN_IMPORTS.test(spec)
  ) {
    issues.push(
      `${relPath}: Go domain layer must not import infrastructure/DB/transport (${spec})`,
    );
  }
}

function checkGoHygiene(ctx: GoFileContext, content: string): void {
  const { relPath, ownerModule, issues } = ctx;
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/application/`) &&
    lines.length > HARD_SERVICE_MAX_LOC
  ) {
    issues.push(
      `${relPath}: ${lines.length} LOC exceeds hard service ceiling (${HARD_SERVICE_MAX_LOC} LOC)`,
    );
  }
  if (relPath.startsWith("internal/shared/") && lines.length > HARD_SHARED_MAX_LOC) {
    issues.push(
      `${relPath}: ${lines.length} LOC exceeds hard shared/ ceiling (${HARD_SHARED_MAX_LOC} LOC)`,
    );
  }
  for (const line of lines) {
    if (/\/\/nolint\b/.test(line) && !/\/\/nolint:[a-z0-9,_-]+\s*\/\/\s*\S+/i.test(line)) {
      issues.push(`${relPath}: unjustified //nolint without '//nolint:<linter> // <reason>'`);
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
    relPath !== "internal/modules/core/domain/rbac.go" &&
    /\b(?:role|userRole|actorRole)\s*==\s*"(?:admin|super_admin|superadmin|root)"/.test(content)
  ) {
    issues.push(`${relPath}: hardcoded role check detected (use auth.RequirePermission)`);
  }
}

function checkGoTransportAuthzAndWebhooks(
  relPath: string,
  content: string,
  issues: string[],
): void {
  if (!relPath.startsWith("internal/transport/http/")) return;
  const lower = relPath.toLowerCase();
  if (lower.includes("webhook")) {
    const hasHmac =
      /\b(?:hmac\.Equal|subtle\.ConstantTimeCompare|VerifySignature|VerifyWebhook)\s*\(/.test(
        content,
      );
    if (!hasHmac) {
      issues.push(
        `${relPath}: Go webhook handler missing constant-time HMAC signature verification`,
      );
    }
    return;
  }
  if (lower.includes("healthz")) return;
  if (!content.includes("http.ResponseWriter")) return;
  const isPublic = /\/\/\s*@public-route\s*:\s*\S+/.test(content);
  const hasAuth = /\b(?:RequirePermission|auth\.FromContext|VerifySession)\s*\(/.test(content);
  if (!isPublic && !hasAuth) {
    issues.push(
      `${relPath}: Go HTTP handler missing authorization check (auth.RequirePermission/auth.FromContext) or '// @public-route: <reason>'`,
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
    /\bos\.(?:Getenv|LookupEnv)\s*\(/.test(content)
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
  if (
    ownerModule &&
    relPath.startsWith(`internal/modules/${ownerModule}/infrastructure/`) &&
    /\bSELECT\b[\s\S]{0,200}\bFROM\b/i.test(content) &&
    !/\b(?:LIMIT|COUNT\s*\(|WHERE\s+[\w.]*id\s*=)\b/i.test(content)
  ) {
    issues.push(`${relPath}: unbounded Go SQL SELECT without LIMIT or primary-key WHERE predicate`);
  }
  checkGoTransportAuthzAndWebhooks(relPath, content, issues);
  checkGoHygiene(ctx, content);
}

export async function scanGoBoundaries(params: {
  targetRoot: string;
  changedFiles?: Set<string>;
  graph: Map<string, Set<string>>;
  issues: string[];
}): Promise<number> {
  let scanned = 0;
  const patterns = ["internal/**/*.go", "cmd/**/*.go"];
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
