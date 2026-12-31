import { mkdir, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

interface DependencyEntry {
  name: string;
  version: string;
  license: string;
  ecosystem: "npm" | "golang";
}

export const TRUSTED_DEPENDENCY_ALLOWLIST: ReadonlySet<string> = new Set([
  "@ast-grep/cli",
  "esbuild",
  "sharp",
  "lefthook",
  "@parcel/watcher",
  "lightningcss",
]);

const FORBIDDEN_PROJECT_HOOKS = new Set(["preinstall", "install", "postinstall"]);
export const DANGEROUS_SCRIPT_RE =
  /(?:\b(?:curl|wget|powershell|pwsh|iwr|invoke-webrequest|nc|ncat|base64|child_process)\b|\b(?:bun|node|deno|python3?)\s+-[ec]\b|\b(?:sh|bash|zsh)\s+-c\b|\|\s*(?:sh|bash|zsh)\b|\b(?:eval|fetch)\s*\()/i;
const DISALLOWED_LICENSE_RE =
  /\b(?:A?GPL(?:-[0-9.]+)?|SSPL(?:-[0-9.]+)?|BSL(?:-[0-9.]+)?|BUSL(?:-[0-9.]+)?|RSAL(?:v[0-9.]+)?)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function auditPackageScripts(
  scripts: Record<string, unknown>,
  relLabel: string,
  issues: string[],
): void {
  for (const [name, scriptVal] of Object.entries(scripts)) {
    if (typeof scriptVal !== "string") continue;
    if (FORBIDDEN_PROJECT_HOOKS.has(name)) {
      issues.push(
        `${relLabel}: forbidden lifecycle hook '${name}' in package.json (use audited trustedDependencies for native binaries instead)`,
      );
    } else if (name === "prepare" && DANGEROUS_SCRIPT_RE.test(scriptVal)) {
      issues.push(
        `${relLabel}: dangerous lifecycle script 'prepare' detected (potential supply-chain RCE)`,
      );
    } else if (/\b(?:drizzle-kit\s+push|db:push)\b/i.test(scriptVal) || name === "db:push") {
      issues.push(
        `${relLabel}: forbidden schema push script '${name}' (use versioned migrations db:generate + db:migrate)`,
      );
    }
  }
}

export function detectNewDependenciesInDiff(addedBody: string): string[] {
  const found: string[] = [];
  const pkgDepsRe =
    /"(@?[a-z0-9][a-z0-9._/-]*)"\s*:\s*"(?:[\^~>=<*0-9A-Za-z.+-]+|(?:github|git\+https?|https?|npm|file|workspace):[^"]+)"/g;
  for (const match of addedBody.matchAll(pkgDepsRe)) {
    const name = match[1];
    if (!name) continue;
    if (
      /^(?:name|version|type|description|license|main|module|bin|author|homepage|url)$/.test(name)
    ) {
      continue;
    }
    found.push(name);
  }
  const goRequireRe = /^\s*(?:require\s+)?([A-Za-z0-9._/-]+\.[A-Za-z0-9._/-]+)\s+v\d+\.\d+\.\d+/gm;
  for (const match of addedBody.matchAll(goRequireRe)) {
    if (match[1]) found.push(match[1]);
  }
  return [...new Set(found)];
}

function auditTrustedDeps(entries: unknown[], relLabel: string, issues: string[]): void {
  for (const entry of entries) {
    if (typeof entry === "string" && !TRUSTED_DEPENDENCY_ALLOWLIST.has(entry.trim())) {
      issues.push(
        `${relLabel}: unlisted trustedDependencies entry '${entry}' (only audited native binaries are allowed without escalation)`,
      );
    }
  }
}

async function auditSinglePackageJsonSafety(
  pkgPath: string,
  relLabel: string,
  issues: string[],
): Promise<void> {
  const pkgFile = Bun.file(pkgPath);
  if (!(await pkgFile.exists())) return;
  try {
    const raw: unknown = await pkgFile.json();
    if (!isRecord(raw)) return;
    if (isRecord(raw.scripts)) auditPackageScripts(raw.scripts, relLabel, issues);
    if (Array.isArray(raw.trustedDependencies)) {
      auditTrustedDeps(raw.trustedDependencies, relLabel, issues);
    }
  } catch {
    issues.push(`${relLabel}: malformed JSON`);
  }
}

export async function checkPackageScriptsSafety(targetRoot: string): Promise<string[]> {
  const issues: string[] = [];
  await auditSinglePackageJsonSafety(join(targetRoot, "package.json"), "package.json", issues);
  await auditSinglePackageJsonSafety(
    join(targetRoot, "frontend/package.json"),
    "frontend/package.json",
    issues,
  );
  return issues;
}

async function readPkgEntry(pkgJsonPath: string): Promise<DependencyEntry | null> {
  const file = Bun.file(pkgJsonPath);
  if (!(await file.exists())) return null;
  try {
    const raw: unknown = await file.json();
    if (!isRecord(raw) || typeof raw.name !== "string" || typeof raw.version !== "string") {
      return null;
    }
    let license = "UNKNOWN";
    if (typeof raw.license === "string" && raw.license.trim().length > 0) {
      license = raw.license.trim();
    } else if (isRecord(raw.license) && typeof raw.license.type === "string") {
      license = raw.license.type.trim();
    }
    return { name: raw.name, version: raw.version, license, ecosystem: "npm" };
  } catch {
    return null;
  }
}

async function readDirSortedOrEmpty(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

async function readScopedDeps(scopeDir: string): Promise<DependencyEntry[]> {
  const out: DependencyEntry[] = [];
  for (const pkg of await readDirSortedOrEmpty(scopeDir)) {
    const parsed = await readPkgEntry(join(scopeDir, pkg, "package.json"));
    if (parsed) out.push(parsed);
  }
  return out;
}

async function collectNodeModulesEntry(
  nmDir: string,
  name: string,
  depth: number,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  if (name === ".bun") {
    await collectBunStorePackages(join(nmDir, ".bun"), byKey);
    return;
  }
  if (name.startsWith(".")) return;
  if (name.startsWith("@")) {
    const scopeDir = join(nmDir, name);
    for (const parsed of await readScopedDeps(scopeDir)) {
      byKey.set(`npm:${parsed.name}@${parsed.version}`, parsed);
    }
    await collectScopedNested(scopeDir, depth, byKey);
    return;
  }
  const pkgDir = join(nmDir, name);
  const parsed = await readPkgEntry(join(pkgDir, "package.json"));
  if (parsed) byKey.set(`npm:${parsed.name}@${parsed.version}`, parsed);
  await collectNodeModulesRecursive(join(pkgDir, "node_modules"), depth + 1, byKey);
}

async function collectNodeModulesRecursive(
  nmDir: string,
  depth: number,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  if (depth > 4) return;
  for (const name of await readDirSortedOrEmpty(nmDir)) {
    await collectNodeModulesEntry(nmDir, name, depth, byKey);
  }
}

async function collectScopedNested(
  scopeDir: string,
  depth: number,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  for (const pkg of await readDirSortedOrEmpty(scopeDir)) {
    await collectNodeModulesRecursive(join(scopeDir, pkg, "node_modules"), depth + 1, byKey);
  }
}

async function collectBunStorePackages(
  bunDir: string,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  for (const entry of await readDirSortedOrEmpty(bunDir)) {
    await collectNodeModulesRecursive(join(bunDir, entry, "node_modules"), 2, byKey);
  }
}

async function scanBunLockDeps(
  pkgRoot: string,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  const lockFile = Bun.file(join(pkgRoot, "bun.lock"));
  if (!(await lockFile.exists())) return;
  const text = await lockFile.text();
  // Extract "pkg@version" tuples from Bun's JSONC text lockfile without needing node_modules.
  for (const match of text.matchAll(/"(@?[a-z0-9][a-z0-9._/-]*)@(\d+\.\d+\.\d+[^"]*)"/gi)) {
    const name = match[1];
    const version = match[2];
    if (!name || !version) continue;
    const key = `npm:${name}@${version}`;
    if (!byKey.has(key)) {
      byKey.set(key, { name, version, license: "UNKNOWN", ecosystem: "npm" });
    }
  }
}

async function scanGoModDeps(
  targetRoot: string,
  byKey: Map<string, DependencyEntry>,
): Promise<void> {
  const goMod = Bun.file(join(targetRoot, "go.mod"));
  if (!(await goMod.exists())) return;
  const text = await goMod.text();
  for (const rawLine of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith("module ") || line.startsWith("go ")) {
      continue;
    }
    const clean = line.replace(/^require\s+/, "");
    const m = clean.match(/^([A-Za-z0-9._/-]+\.[A-Za-z0-9._/-]+)\s+(v\d+\.\d+\.\d+[^\s]*)/);
    if (!m?.[1] || !m[2]) continue;
    byKey.set(`golang:${m[1]}@${m[2]}`, {
      name: m[1],
      version: m[2],
      license: "UNKNOWN",
      ecosystem: "golang",
    });
  }
}

async function scanInstalledDependencies(targetRoot: string): Promise<DependencyEntry[]> {
  const byKey = new Map<string, DependencyEntry>();
  for (const pkgRoot of [targetRoot, join(targetRoot, "frontend")]) {
    const nmDir = join(pkgRoot, "node_modules");
    await collectNodeModulesRecursive(nmDir, 0, byKey);
    await scanBunLockDeps(pkgRoot, byKey);
  }
  await scanGoModDeps(targetRoot, byKey);
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function checkTransitiveLicenses(
  targetRoot: string,
): Promise<{ issues: string[]; scanned: number }> {
  const deps = await scanInstalledDependencies(targetRoot);
  const issues: string[] = [];
  for (const dep of deps) {
    if (DISALLOWED_LICENSE_RE.test(dep.license) && !/\bLGPL\b/i.test(dep.license)) {
      issues.push(
        `Incompatible OSS license '${dep.license}' in dependency ${dep.name}@${dep.version} (blocked: GPL/AGPL/SSPL/BSL/RSAL)`,
      );
    }
  }
  return { issues, scanned: deps.length };
}

function buildPurl(dep: DependencyEntry): string {
  if (dep.ecosystem === "golang") return `pkg:golang/${dep.name}@${dep.version}`;
  return `pkg:npm/${encodeURIComponent(dep.name)}@${dep.version}`;
}

export async function runGenerateSbom(
  targetRoot: string,
  options: { outPath?: string; now?: Date } = {},
): Promise<number> {
  const outRel = options.outPath ?? ".agents/sbom.cdx.json";
  const outAbs = resolve(targetRoot, outRel);
  const rootPkg = await readPkgEntry(join(targetRoot, "package.json"));
  const deps = await scanInstalledDependencies(targetRoot);
  const timestamp = (options.now ?? new Date()).toISOString();

  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    metadata: {
      timestamp,
      component: {
        type: "application",
        name: rootPkg?.name ?? "unknown-project",
        version: rootPkg?.version ?? "0.0.0",
      },
    },
    components: deps.map((dep) => ({
      type: "library",
      name: dep.name,
      version: dep.version,
      purl: buildPurl(dep),
      licenses: dep.license !== "UNKNOWN" ? [{ license: { id: dep.license } }] : [],
    })),
  };

  await mkdir(dirname(outAbs), { recursive: true });
  await Bun.write(outAbs, `${JSON.stringify(sbom, null, 2)}\n`);
  console.log(`Generated CycloneDX 1.5 SBOM at ${outRel} (${deps.length} component(s)).`);
  return 0;
}
