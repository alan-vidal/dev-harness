import {
  DANGEROUS_SCRIPT_RE,
  detectNewDependenciesInDiff,
  TRUSTED_DEPENDENCY_ALLOWLIST,
} from "./supply-chain.ts";
import type { AddedDiffLine, CategorizedViolation } from "./verify-diff-policy.ts";

export function formatDiffLocation(addedLines: readonly AddedDiffLine[], snippet?: string): string {
  if (!snippet) return "";
  const exact = addedLines.find((l) => l.file && l.text.includes(snippet));
  if (exact) return `${exact.file}:+${exact.line}: `;
  const firstToken = snippet.trim().split(/\s+/)[0];
  if (!firstToken) return "";
  const fallback = addedLines.find(
    (l) => l.file && l.text.toUpperCase().includes(firstToken.toUpperCase()),
  );
  return fallback ? `${fallback.file}:+${fallback.line}: ` : "";
}

const LIFECYCLE_HOOK_KEY_RE =
  /"(preinstall|install|postinstall|prepare|prepack|prepublishOnly|postprepare)"\s*:/;

function findUnlistedTrustedDepsInDiff(addedBody: string): string[] {
  const block = addedBody.match(/"trustedDependencies"\s*:\s*\[([\s\S]*?)\]/);
  return [...(block?.[1]?.matchAll(/"([^"]+)"/g) ?? [])]
    .map((m) => m[1]?.trim() ?? "")
    .filter((pkg) => pkg.length > 0 && !TRUSTED_DEPENDENCY_ALLOWLIST.has(pkg));
}

export function collectPackageJsonDiffViolations(
  addedLines: readonly AddedDiffLine[],
  addedBody: string,
  violations: CategorizedViolation[],
): void {
  const pkgLines = addedLines.filter(
    (l) => !l.file || l.file === "package.json" || l.file.endsWith("/package.json"),
  );
  const pkgBody = pkgLines.length > 0 ? pkgLines.map((l) => l.text).join("\n") : addedBody;
  const hookLine = pkgLines.find((l) => LIFECYCLE_HOOK_KEY_RE.test(l.text));
  const hookMatch = (hookLine?.text ?? pkgBody).match(LIFECYCLE_HOOK_KEY_RE);
  if (hookMatch?.[1]) {
    const loc = hookLine?.file ? `${hookLine.file}:+${hookLine.line}` : "package.json";
    violations.push({
      category: "hooks",
      message: `${loc}: lifecycle install/publish hook '${hookMatch[1]}' added without --approved-escalation hooks:<TICKET-ID>`,
    });
  }
  for (const line of pkgLines) {
    if (DANGEROUS_SCRIPT_RE.test(line.text)) {
      violations.push({
        category: "hooks",
        message: `${line.file || "package.json"}:+${line.line}: dangerous shell/network command in package.json script without --approved-escalation hooks:<TICKET-ID>`,
      });
    }
  }
  for (const pkg of findUnlistedTrustedDepsInDiff(pkgBody)) {
    violations.push({
      category: "hooks",
      message: `package.json: unlisted trustedDependencies '${pkg}' added without --approved-escalation hooks:<TICKET-ID>`,
    });
  }
  for (const dep of detectNewDependenciesInDiff(pkgBody)) {
    violations.push({
      category: "deps",
      message: `${formatDiffLocation(pkgLines, dep)}package.json: new dependency '${dep}' added without --approved-escalation deps:<TICKET-ID>`,
    });
  }
}
