import { lineAtOffset } from "./line-utils.ts";

function stripTsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
}

function hasLocalPublicRouteTag(rawContent: string, method: string, body: string): boolean {
  if (/\/\/\s*@public-route\s*:\s*\S+/.test(body)) return true;
  const lines = rawContent.replace(/\r\n/g, "\n").split("\n");
  const declRe = new RegExp(`\\bexport\\s+(?:async\\s+)?(?:function|const)\\s+${method}\\b`);
  const declIdx = lines.findIndex((l) => declRe.test(l));
  if (declIdx === -1) return false;
  for (let i = declIdx - 1; i >= 0 && i >= declIdx - 5; i -= 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("//") && !trimmed.startsWith("/*") && !trimmed.startsWith("*")) break;
    if (/\/\/\s*@public-route\s*:\s*\S+/.test(trimmed)) return true;
  }
  return false;
}

function isSingleMethodAuthorized(params: {
  rawContent: string;
  rawBody: string;
  strippedBody: string;
  method: string;
}): boolean {
  const authCallRe = /\b(?:requirePermission|guarded|verifySession|requireAuth)\s*\(/;
  if (authCallRe.test(params.strippedBody)) return true;
  return hasLocalPublicRouteTag(params.rawContent, params.method, params.rawBody);
}

function checkPerMethodEndpointAuthz(
  relPath: string,
  rawContent: string,
  stripped: string,
  issues: string[],
): boolean {
  const handlerRe = /\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
  const matches = [...stripped.matchAll(handlerRe)];
  if (matches.length <= 1) return false;
  const rawMatches = [...rawContent.matchAll(handlerRe)];
  for (let i = 0; i < matches.length; i += 1) {
    const curr = matches[i];
    if (!curr || curr.index === undefined) continue;
    const method = curr[1] ?? "HANDLER";
    const strippedBody = stripped.slice(curr.index, matches[i + 1]?.index ?? stripped.length);
    const rawPos = rawMatches[i]?.index ?? -1;
    const rawBody = rawContent.slice(
      Math.max(rawPos, 0),
      rawMatches[i + 1]?.index ?? rawContent.length,
    );
    if (isSingleMethodAuthorized({ rawContent, rawBody, strippedBody, method })) continue;
    const lineTag = rawPos >= 0 ? `:${lineAtOffset(rawContent, rawPos)}` : "";
    issues.push(
      `${relPath}${lineTag}: HTTP handler '${method}' missing authorization call (requirePermission/guarded/verifySession) or local '// @public-route: <reason>'`,
    );
  }
  return true;
}

export function checkEndpointAuthzAndInputImpl(
  relPath: string,
  content: string,
  issues: string[],
): void {
  const isServerEndpoint = /^(?:frontend\/)?src\/routes\/.+\/\+server\.ts$/.test(relPath);
  const isPageAction =
    /^(?:frontend\/)?src\/routes\/.+\/\+page\.server\.ts$/.test(relPath) &&
    /\bexport\s+const\s+actions\b/.test(content);
  if (!isServerEndpoint && !isPageAction) return;
  if (/\/(?:healthz|api\/webhooks)\//.test(relPath)) return;

  const stripped = stripTsComments(content);
  const checkedMulti =
    isServerEndpoint && checkPerMethodEndpointAuthz(relPath, content, stripped, issues);
  if (!checkedMulti) {
    const isPublic = /\/\/\s*@public-route\s*:\s*\S+/.test(content);
    if (
      !isPublic &&
      !/\b(?:requirePermission|guarded|verifySession|requireAuth)\s*\(/.test(stripped)
    ) {
      issues.push(
        `${relPath}: endpoint/action missing authorization call (requirePermission/guarded/verifySession) or '// @public-route: <reason>'`,
      );
    }
  }
  if (
    /\brequest\.(?:json|formData)\s*\(/.test(stripped) &&
    !/\.(?:safeParse|parse)\s*\(|\bparseStrictObject\s*\(|\bparseStrict\s*\(/.test(stripped)
  ) {
    const rawIdx = content.search(/\brequest\.(?:json|formData)\s*\(/);
    const lineTag = rawIdx >= 0 ? `:${lineAtOffset(content, rawIdx)}` : "";
    issues.push(
      `${relPath}${lineTag}: request.json()/formData() parsed without strict runtime validator (.safeParse/.parse/parseStrictObject)`,
    );
  }
}
