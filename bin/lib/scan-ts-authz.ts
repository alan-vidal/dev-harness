import { lineAtOffset } from "./line-utils.ts";

function stripTsComments(source: string): string {
  // Replace comment characters with spaces while preserving newlines so offsets/lines stay aligned.
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, (m) => " ".repeat(m.length));
}

function hasLocalPublicRouteTag(rawContent: string, declIdx: number, body: string): boolean {
  if (/\/\/\s*@public-route\s*:\s*\S+/.test(body)) return true;
  if (declIdx < 0) return false;
  const lineStart = rawContent.slice(0, declIdx).split("\n").length - 1;
  const lines = rawContent.replace(/\r\n/g, "\n").split("\n");
  for (let i = lineStart - 1; i >= 0 && i >= lineStart - 5; i -= 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) break;
    if (/\/\/\s*@public-route\s*:\s*\S+/.test(trimmed)) return true;
  }
  return false;
}

const AUTH_CALL_RE = /\b(?:requirePermission|guarded|verifySession|requireAuth)\s*\(/;
const PUBLIC_HINT =
  "or local '// @public-route: <reason>' (requires --approved-escalation public-route:<TICKET-ID> in verify-diff)";

function checkPerMethodEndpointAuthz(
  relPath: string,
  rawContent: string,
  stripped: string,
  issues: string[],
): boolean {
  const handlerRe =
    /\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|fallback)\b/g;
  const matches = [...stripped.matchAll(handlerRe)];
  if (matches.length <= 1) return false;
  for (let i = 0; i < matches.length; i += 1) {
    const curr = matches[i];
    if (!curr || curr.index === undefined) continue;
    const method = curr[1] ?? "HANDLER";
    const end = matches[i + 1]?.index ?? stripped.length;
    const strippedBody = stripped.slice(curr.index, end);
    const rawBody = rawContent.slice(curr.index, end);
    if (
      AUTH_CALL_RE.test(strippedBody) ||
      hasLocalPublicRouteTag(rawContent, curr.index, rawBody)
    ) {
      continue;
    }
    issues.push(
      `${relPath}:${lineAtOffset(rawContent, curr.index)}: HTTP handler '${method}' missing authorization call (requirePermission/guarded/verifySession) ${PUBLIC_HINT}`,
    );
  }
  return true;
}

function checkMultiPageActions(
  relPath: string,
  rawContent: string,
  stripped: string,
  issues: string[],
): boolean {
  const actionsIdx = stripped.search(/\bexport\s+const\s+actions\b/);
  if (actionsIdx === -1) return false;
  const openBrace = stripped.indexOf("{", actionsIdx);
  if (openBrace === -1) return false;
  const block = stripped.slice(openBrace + 1);
  const actionRe = /^\s*(?:["'])?([A-Za-z_][A-Za-z0-9_]*)(?:["'])?\s*:\s*(?:async\s*)?\(/gm;
  const matches = [...block.matchAll(actionRe)].filter((m) => {
    const name = m[1] ?? "";
    return name !== "if" && name !== "for" && name !== "while" && name !== "switch";
  });
  if (matches.length <= 1) return false;
  for (let i = 0; i < matches.length; i += 1) {
    const curr = matches[i];
    if (!curr || curr.index === undefined) continue;
    const absStart = openBrace + 1 + curr.index;
    const absEnd =
      i + 1 < matches.length && matches[i + 1]?.index !== undefined
        ? openBrace + 1 + (matches[i + 1]?.index ?? 0)
        : stripped.length;
    const sBody = stripped.slice(absStart, absEnd);
    const rBody = rawContent.slice(absStart, absEnd);
    if (AUTH_CALL_RE.test(sBody) || hasLocalPublicRouteTag(rawContent, absStart, rBody)) continue;
    issues.push(
      `${relPath}:${lineAtOffset(rawContent, absStart)}: action '${curr[1] ?? "action"}' missing authorization call (requirePermission/guarded/verifySession) ${PUBLIC_HINT}`,
    );
  }
  return true;
}

const STRICT_VALIDATOR_RE =
  /(?<!\b(?:JSON|Date|URL|Number|Float|Int))\.(?:safeParse|parse)\s*\(|\bparseStrictObject\s*\(|\bparseStrict\s*\(/;

export function checkEndpointAuthzAndInputImpl(
  relPath: string,
  content: string,
  issues: string[],
): void {
  const isServerEndpoint = /^(?:frontend\/)?src\/routes\/(?:.+\/)?\+server\.ts$/.test(relPath);
  const isPageAction =
    /^(?:frontend\/)?src\/routes\/(?:.+\/)?\+page\.server\.ts$/.test(relPath) &&
    /\bexport\s+const\s+actions\b/.test(content);
  if (!isServerEndpoint && !isPageAction) return;
  if (/\/(?:healthz|api\/webhooks)\//.test(relPath)) return;

  const stripped = stripTsComments(content);
  const checkedMulti =
    (isServerEndpoint && checkPerMethodEndpointAuthz(relPath, content, stripped, issues)) ||
    (isPageAction && checkMultiPageActions(relPath, content, stripped, issues));
  if (!checkedMulti) {
    const isPublic = /\/\/\s*@public-route\s*:\s*\S+/.test(content);
    if (!isPublic && !AUTH_CALL_RE.test(stripped)) {
      issues.push(
        `${relPath}: endpoint/action missing authorization call (requirePermission/guarded/verifySession) ${PUBLIC_HINT}`,
      );
    }
  }
  if (/\brequest\.(?:json|formData)\s*\(/.test(stripped) && !STRICT_VALIDATOR_RE.test(stripped)) {
    const rawIdx = content.search(/\brequest\.(?:json|formData)\s*\(/);
    const lineTag = rawIdx >= 0 ? `:${lineAtOffset(content, rawIdx)}` : "";
    issues.push(
      `${relPath}${lineTag}: request.json()/formData() parsed without strict runtime validator (.safeParse/.parse/parseStrictObject)`,
    );
  }
}
