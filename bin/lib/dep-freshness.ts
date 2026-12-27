import { join } from "node:path";
import { type ExecResult, runProcess } from "./exec.ts";
import { pathExists } from "./fs-ops.ts";

export interface OutdatedPackage {
  name: string;
  current: string;
  update: string;
  latest: string;
  isMajor: boolean;
}

export interface DependencyFreshnessResult {
  status: "ok" | "outdated" | "skipped" | "offline";
  reason?: string;
  outdated: OutdatedPackage[];
  majorUpgrades: OutdatedPackage[];
  prereleases: string[];
}

const SEMVER_RE = /^(\d+)\.\d+\.\d+/;
const PRERELEASE_SPEC_RE =
  /(?:-(?:alpha|beta|rc|canary|next|pre|dev)(?:\.[0-9A-Za-z-]+)?\b|^(?:alpha|beta|rc|canary|next)$)/i;
const NETWORK_ERR_RE =
  /(?:DNSResolveFailed|FailedToOpenSocket|Unable to connect|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ConnectionRefused|timed out)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseMajor(version: string): number | null {
  const match = version.match(SEMVER_RE);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isNaN(parsed) ? null : parsed;
}

export function parseBunOutdatedOutput(output: string): OutdatedPackage[] {
  const results: OutdatedPackage[] = [];
  for (const rawLine of output.replace(/\r\n/g, "\n").split("\n")) {
    if (!rawLine.includes("|") && !rawLine.includes("│")) continue;
    const cells = rawLine
      .split(/[|│]/)
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    if (cells.length < 4) continue;
    const [rawName, current, update, latest] = cells;
    if (!rawName || !current || !update || !latest) continue;
    if (!SEMVER_RE.test(current) || !SEMVER_RE.test(latest)) continue;
    const name = rawName.replace(/\s+\((?:dev|peer|optional)\)$/i, "").trim();
    const curMajor = parseMajor(current);
    const latMajor = parseMajor(latest);
    const isMajor = curMajor !== null && latMajor !== null && latMajor > curMajor;
    results.push({ name, current, update, latest, isMajor });
  }
  return results;
}

export async function findPrereleaseDependencies(targetRoot: string): Promise<string[]> {
  const pkgFile = Bun.file(join(targetRoot, "package.json"));
  if (!(await pkgFile.exists())) return [];
  try {
    const raw: unknown = await pkgFile.json();
    if (!isRecord(raw)) return [];
    const findings: string[] = [];
    for (const section of ["dependencies", "devDependencies"] as const) {
      const deps = raw[section];
      if (!isRecord(deps)) continue;
      for (const [name, version] of Object.entries(deps)) {
        if (typeof version === "string" && PRERELEASE_SPEC_RE.test(version.trim())) {
          findings.push(`${name}@${version.trim()}`);
        }
      }
    }
    return findings.sort();
  } catch {
    return [];
  }
}

export async function checkDependencyFreshness(
  targetRoot: string,
  options: { runOutdated?: () => Promise<ExecResult> } = {},
): Promise<DependencyFreshnessResult> {
  const prereleases = await findPrereleaseDependencies(targetRoot);
  const hasPkg = await Bun.file(join(targetRoot, "package.json")).exists();
  const hasLockOrModules =
    (await Bun.file(join(targetRoot, "bun.lock")).exists()) ||
    (await Bun.file(join(targetRoot, "bun.lockb")).exists()) ||
    (await pathExists(join(targetRoot, "node_modules")));

  if (!hasPkg || !hasLockOrModules) {
    return {
      status: "skipped",
      reason: "no package.json + lockfile/node_modules",
      outdated: [],
      majorUpgrades: [],
      prereleases,
    };
  }

  const res = options.runOutdated
    ? await options.runOutdated()
    : await runProcess(["bun", "outdated"], { cwd: targetRoot, timeoutMs: 8_000 });

  const combined = `${res.stdout}\n${res.stderr}`;
  if (res.timedOut || (res.exitCode !== 0 && NETWORK_ERR_RE.test(combined))) {
    return {
      status: "offline",
      reason: "offline or registry unreachable",
      outdated: [],
      majorUpgrades: [],
      prereleases,
    };
  }

  const outdated = parseBunOutdatedOutput(combined);
  const majorUpgrades = outdated.filter((pkg) => pkg.isMajor);
  if (outdated.length === 0) {
    return { status: "ok", outdated: [], majorUpgrades: [], prereleases };
  }
  return { status: "outdated", outdated, majorUpgrades, prereleases };
}
