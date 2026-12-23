import { mkdir, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

interface DependencyEntry {
  name: string;
  version: string;
  license: string;
}

const DANGEROUS_LIFECYCLE_HOOKS = new Set(["preinstall", "install", "postinstall", "prepare"]);
const DANGEROUS_SCRIPT_RE =
  /(?:\b(?:curl|wget|powershell|pwsh|iwr|invoke-webrequest|nc|ncat|base64)\b|\|\s*(?:sh|bash|zsh)\b|\beval\s*\()/i;
const DISALLOWED_LICENSE_RE =
  /\b(?:A?GPL(?:-[0-9.]+)?|SSPL(?:-[0-9.]+)?|BSL(?:-[0-9.]+)?|BUSL(?:-[0-9.]+)?|RSAL(?:v[0-9.]+)?)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function checkPackageScriptsSafety(targetRoot: string): Promise<string[]> {
  const pkgFile = Bun.file(join(targetRoot, "package.json"));
  if (!(await pkgFile.exists())) return [];
  try {
    const raw: unknown = await pkgFile.json();
    if (!isRecord(raw) || !isRecord(raw.scripts)) return [];
    const issues: string[] = [];
    for (const [name, scriptVal] of Object.entries(raw.scripts)) {
      if (!DANGEROUS_LIFECYCLE_HOOKS.has(name) || typeof scriptVal !== "string") continue;
      if (DANGEROUS_SCRIPT_RE.test(scriptVal)) {
        issues.push(
          `package.json: dangerous lifecycle script '${name}' detected (potential supply-chain RCE)`,
        );
      }
    }
    return issues;
  } catch {
    return ["package.json: malformed JSON"];
  }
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
    return { name: raw.name, version: raw.version, license };
  } catch {
    return null;
  }
}

async function readScopedDeps(scopeDir: string): Promise<DependencyEntry[]> {
  let scoped: string[];
  try {
    scoped = (await readdir(scopeDir)).sort();
  } catch {
    return [];
  }
  const out: DependencyEntry[] = [];
  for (const pkg of scoped) {
    const parsed = await readPkgEntry(join(scopeDir, pkg, "package.json"));
    if (parsed) out.push(parsed);
  }
  return out;
}

async function scanInstalledDependencies(targetRoot: string): Promise<DependencyEntry[]> {
  const nmDir = join(targetRoot, "node_modules");
  let entries: string[];
  try {
    entries = (await readdir(nmDir)).sort();
  } catch {
    return [];
  }
  const results: DependencyEntry[] = [];
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      results.push(...(await readScopedDeps(join(nmDir, name))));
    } else {
      const parsed = await readPkgEntry(join(nmDir, name, "package.json"));
      if (parsed) results.push(parsed);
    }
  }
  return results;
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
      purl: `pkg:npm/${encodeURIComponent(dep.name)}@${dep.version}`,
      licenses: dep.license !== "UNKNOWN" ? [{ license: { id: dep.license } }] : [],
    })),
  };

  await mkdir(dirname(outAbs), { recursive: true });
  await Bun.write(outAbs, `${JSON.stringify(sbom, null, 2)}\n`);
  console.log(`Generated CycloneDX 1.5 SBOM at ${outRel} (${deps.length} component(s)).`);
  return 0;
}
