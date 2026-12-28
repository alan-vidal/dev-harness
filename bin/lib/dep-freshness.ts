import { readdir } from "node:fs/promises";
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

interface PeerConstrainedPackage {
  pkg: OutdatedPackage;
  constrainedBy: string[];
}

export interface DependencyFreshnessResult {
  status: "ok" | "outdated" | "skipped" | "offline";
  reason?: string;
  outdated: OutdatedPackage[];
  majorUpgrades: OutdatedPackage[];
  peerConstrained: PeerConstrainedPackage[];
  exempted: OutdatedPackage[];
  prereleases: string[];
  exemptedPrereleases: string[];
  goPrereleases: string[];
}

const SEMVER_RE = /^(\d+)\.\d+\.\d+/;
const PRERELEASE_SPEC_RE =
  /(?:-(?:alpha|beta|rc|canary|next|pre|dev)(?:\.[0-9A-Za-z-]+)?\b|^(?:alpha|beta|rc|canary|next)$)/i;
const NETWORK_ERR_RE =
  /(?:DNSResolveFailed|FailedToOpenSocket|Unable to connect|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ConnectionRefused|timed out)/i;
const GO_PRERELEASE_RE =
  /^\s*([A-Za-z0-9._/-]+)\s+(v\d+\.\d+\.\d+-(?:alpha|beta|rc|pre)[0-9A-Za-z.-]*)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseMajor(version: string): number | null {
  const match = version.match(SEMVER_RE);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isNaN(parsed) ? null : parsed;
}

function maxAllowedMajorFromRange(range: string): number | null {
  const trimmed = range.trim();
  if (!trimmed || trimmed === "*" || (/^>=?\d/.test(trimmed) && !trimmed.includes("<"))) {
    return null;
  }
  const branches = trimmed.split("||").map((b) => b.trim());
  let maxMajor = -1;
  for (const branch of branches) {
    const ltMatch = branch.match(/<\s*(\d+)\./);
    if (ltMatch?.[1]) {
      maxMajor = Math.max(maxMajor, Number.parseInt(ltMatch[1], 10) - 1);
      continue;
    }
    const caretOrExact = branch.match(/^[~^=v]?(\d+)(?:\.|$)/);
    if (caretOrExact?.[1]) {
      maxMajor = Math.max(maxMajor, Number.parseInt(caretOrExact[1], 10));
      continue;
    }
    return null;
  }
  return maxMajor >= 0 ? maxMajor : null;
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

export async function readActiveStackExemptions(
  targetRoot: string,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<Set<string>> {
  const adjFile = Bun.file(join(targetRoot, "docs/STACK_ADJUSTMENT.md"));
  if (!(await adjFile.exists())) return new Set();
  const text = await adjFile.text();
  const sections = text.split(/(?=^##\s+)/m);
  const exempted = new Set<string>();
  for (const sec of sections) {
    const dates = [...sec.matchAll(/sunset_date\s*:\s*["']?(\d{4}-\d{2}-\d{2})["']?/gi)].map(
      (m) => m[1] ?? "",
    );
    if (dates.length === 0 || dates.every((d) => d < todayIso)) continue;
    for (const m of sec.matchAll(/`(@?[a-z0-9][a-z0-9._/-]*)`/gi)) {
      if (m[1]) exempted.add(m[1].replace(/@\d[\d.]*$/, ""));
    }
  }
  return exempted;
}

async function readPeerConstraintsMap(pkgRoot: string): Promise<Map<string, string[]>> {
  const constraints = new Map<string, string[]>();
  const nmDir = join(pkgRoot, "node_modules");
  let entries: string[];
  try {
    entries = (await readdir(nmDir)).sort();
  } catch {
    return constraints;
  }
  const pkgPaths: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    if (entry.startsWith("@")) {
      try {
        for (const sub of (await readdir(join(nmDir, entry))).sort()) {
          pkgPaths.push(join(nmDir, entry, sub, "package.json"));
        }
      } catch {
        // Skip unreadable scope directory.
      }
    } else {
      pkgPaths.push(join(nmDir, entry, "package.json"));
    }
  }
  for (const p of pkgPaths) {
    await collectPeersFromFile(p, constraints);
  }
  return constraints;
}

async function collectPeersFromFile(
  pkgJsonPath: string,
  constraints: Map<string, string[]>,
): Promise<void> {
  const file = Bun.file(pkgJsonPath);
  if (!(await file.exists())) return;
  try {
    const raw: unknown = await file.json();
    if (!isRecord(raw) || typeof raw.name !== "string" || !isRecord(raw.peerDependencies)) return;
    for (const [peerName, range] of Object.entries(raw.peerDependencies)) {
      if (typeof range !== "string") continue;
      const list = constraints.get(peerName) ?? [];
      list.push(`${raw.name} (${range})`);
      constraints.set(peerName, list);
    }
  } catch {
    // Ignore malformed node_modules package.json.
  }
}

function findBlockingPeers(pkg: OutdatedPackage, peerMap: Map<string, string[]>): string[] {
  const latMajor = parseMajor(pkg.latest);
  if (latMajor === null) return [];
  const blockers: string[] = [];
  for (const entry of peerMap.get(pkg.name) ?? []) {
    const range = entry.match(/\(([^)]+)\)$/)?.[1] ?? "";
    const maxAllowed = maxAllowedMajorFromRange(range);
    if (maxAllowed !== null && latMajor > maxAllowed) blockers.push(entry);
  }
  return blockers;
}

export async function findPrereleaseDependencies(pkgRoot: string): Promise<string[]> {
  const pkgFile = Bun.file(join(pkgRoot, "package.json"));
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

export async function findGoModPrereleases(targetRoot: string): Promise<string[]> {
  const goMod = Bun.file(join(targetRoot, "go.mod"));
  if (!(await goMod.exists())) return [];
  const findings: string[] = [];
  for (const rawLine of (await goMod.text()).replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;
    const clean = line.replace(/^require\s+/, "");
    const match = clean.match(GO_PRERELEASE_RE);
    if (match?.[1] && match[2]) findings.push(`${match[1]}@${match[2]}`);
  }
  return findings.sort();
}

function classifyOutdatedPackages(
  outdated: OutdatedPackage[],
  activeExemptions: Set<string>,
  peerMap: Map<string, string[]>,
): {
  majorUpgrades: OutdatedPackage[];
  peerConstrained: PeerConstrainedPackage[];
  exempted: OutdatedPackage[];
} {
  const majorUpgrades: OutdatedPackage[] = [];
  const peerConstrained: PeerConstrainedPackage[] = [];
  const exempted: OutdatedPackage[] = [];
  for (const pkg of outdated) {
    if (activeExemptions.has(pkg.name)) {
      exempted.push(pkg);
      continue;
    }
    if (!pkg.isMajor) continue;
    const blockers = findBlockingPeers(pkg, peerMap);
    if (blockers.length > 0) peerConstrained.push({ pkg, constrainedBy: blockers });
    else majorUpgrades.push(pkg);
  }
  return { majorUpgrades, peerConstrained, exempted };
}

export async function checkDependencyFreshness(
  targetRoot: string,
  options: {
    runOutdated?: () => Promise<ExecResult>;
    pkgRoot?: string;
    todayIso?: string;
  } = {},
): Promise<DependencyFreshnessResult> {
  const pkgRoot = options.pkgRoot ?? targetRoot;
  const activeExemptions = await readActiveStackExemptions(targetRoot, options.todayIso);
  const allPrereleases = await findPrereleaseDependencies(pkgRoot);
  const prereleases = allPrereleases.filter(
    (entry) => !activeExemptions.has(entry.slice(0, entry.lastIndexOf("@"))),
  );
  const exemptedPrereleases = allPrereleases.filter((entry) =>
    activeExemptions.has(entry.slice(0, entry.lastIndexOf("@"))),
  );
  const goPrereleases = await findGoModPrereleases(targetRoot);
  const baseEmpty = {
    outdated: [],
    majorUpgrades: [],
    peerConstrained: [],
    exempted: [],
    prereleases,
    exemptedPrereleases,
    goPrereleases,
  };

  const hasPkg = await Bun.file(join(pkgRoot, "package.json")).exists();
  const hasLockOrModules =
    (await Bun.file(join(pkgRoot, "bun.lock")).exists()) ||
    (await Bun.file(join(pkgRoot, "bun.lockb")).exists()) ||
    (await pathExists(join(pkgRoot, "node_modules")));

  if (!hasPkg || !hasLockOrModules) {
    return { status: "skipped", reason: "no package.json + lockfile/node_modules", ...baseEmpty };
  }

  const res = options.runOutdated
    ? await options.runOutdated()
    : await runProcess(["bun", "outdated"], { cwd: pkgRoot, timeoutMs: 8_000 });

  const combined = `${res.stdout}\n${res.stderr}`;
  if (res.timedOut || (res.exitCode !== 0 && NETWORK_ERR_RE.test(combined))) {
    return { status: "offline", reason: "offline or registry unreachable", ...baseEmpty };
  }

  const outdated = parseBunOutdatedOutput(combined);
  const peerMap = await readPeerConstraintsMap(pkgRoot);
  const classified = classifyOutdatedPackages(outdated, activeExemptions, peerMap);
  return {
    status: outdated.length === 0 ? "ok" : "outdated",
    outdated,
    ...classified,
    prereleases,
    exemptedPrereleases,
    goPrereleases,
  };
}
