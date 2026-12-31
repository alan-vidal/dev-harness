import { join, resolve } from "node:path";
import templateManifest from "../../template/manifest.json";

export type InstallLevel = "l1" | "full";

export interface TemplateFileSet {
  governance: readonly string[];
  project: readonly string[];
  dirs: readonly string[];
  deprecated: readonly string[];
}

const GOVERNANCE_FILES: readonly string[] = templateManifest.governance;
const L1_GOVERNANCE_FILES: readonly string[] = templateManifest.l1Governance;
const PROJECT_FILES: readonly string[] = templateManifest.project;
const L1_PROJECT_FILES: readonly string[] = templateManifest.l1Project;
const DEPRECATED_GOVERNANCE_FILES: readonly string[] = templateManifest.deprecated;
const OPERATIONAL_DIRS: readonly string[] = templateManifest.dirs;
const L1_OPERATIONAL_DIRS: readonly string[] = templateManifest.l1Dirs;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] | null {
  const val = obj[key];
  if (!Array.isArray(val)) return null;
  return val.filter((item): item is string => typeof item === "string");
}

export function getFilesForLevel(level: InstallLevel): TemplateFileSet {
  if (level === "l1") {
    return {
      governance: L1_GOVERNANCE_FILES,
      project: L1_PROJECT_FILES,
      dirs: L1_OPERATIONAL_DIRS,
      deprecated: DEPRECATED_GOVERNANCE_FILES,
    };
  }
  return {
    governance: GOVERNANCE_FILES,
    project: PROJECT_FILES,
    dirs: OPERATIONAL_DIRS,
    deprecated: DEPRECATED_GOVERNANCE_FILES,
  };
}

async function filterPresent(templateDir: string, paths: readonly string[]): Promise<string[]> {
  const present: string[] = [];
  for (const rel of paths) {
    if (await Bun.file(join(templateDir, rel)).exists()) present.push(rel);
  }
  return present;
}

function parseManifestJson(raw: unknown, level: InstallLevel): TemplateFileSet | null {
  if (!isRecord(raw)) return null;
  const gov = readStringArray(raw, level === "l1" ? "l1Governance" : "governance");
  const proj = readStringArray(raw, level === "l1" ? "l1Project" : "project");
  const dirs = readStringArray(raw, level === "l1" ? "l1Dirs" : "dirs");
  if (!gov || !proj || !dirs) return null;
  const deprecated = readStringArray(raw, "deprecated") ?? [...DEPRECATED_GOVERNANCE_FILES];
  return { governance: gov, project: proj, dirs, deprecated };
}

export async function loadTemplateManifest(
  templateDir: string,
  level: InstallLevel,
): Promise<TemplateFileSet> {
  const manifestFile = Bun.file(join(templateDir, "manifest.json"));
  if (await manifestFile.exists()) {
    try {
      const parsed = parseManifestJson(await manifestFile.json(), level);
      if (parsed) return parsed;
    } catch {
      // Fall back to filtering bundled list against templateDir.
    }
  }
  const fallback = getFilesForLevel(level);
  return {
    governance: await filterPresent(templateDir, fallback.governance),
    project: await filterPresent(templateDir, fallback.project),
    dirs: fallback.dirs,
    deprecated: fallback.deprecated,
  };
}

export async function resolveLocalBin(rootDir: string, binName: string): Promise<string | null> {
  const candidates =
    process.platform === "win32" ? [`${binName}.exe`, `${binName}.cmd`, binName] : [binName];
  for (const candidate of candidates) {
    const abs = join(rootDir, "node_modules/.bin", candidate);
    if (await Bun.file(abs).exists()) return abs;
  }
  return null;
}

export const CHECKED_FRONTMATTER_KEYS = new Set([
  "orchestrator",
  "curator",
  "module_template",
  "parent_contract",
  "immutable_contract",
  "immutable_contracts",
  "orchestrated_curators",
  "related_contracts",
  "subagent_prompts",
  "memory_artifacts",
  "state_artifact",
  "handoff_artifact",
  "inputs_required",
]);

export const OPTIONAL_RUNTIME_ARTIFACTS = new Set([
  "AGENT_STATE.md",
  "DESIGN_BRIEF.md",
  "STACK_ADJUSTMENT.md",
  "repo_map.md",
  "harness_map.md",
  "inspector_report.md",
  "decisions",
  "exemplars",
  "lessons",
  "escalations",
  "skills",
  "SKILL.md",
]);

export const LINE_BUDGETS: Readonly<Record<string, number>> = {
  "AGENTS.md": 60,
  ".harness/AGENT_STATE.md": 120,
  ".agents/handoff.md": 60,
};

export const SCOPED_RULE_MAX_LINES = 50;
export const SCOPED_RULE_MAX_BULLETS = 15;
export const COLD_START_MAX_TOKENS = 2000;
export const SERVICE_MAX_LOC = 500;
export const HARD_SERVICE_MAX_LOC = 650;
export const COMPACT_SERVICE_MAX_LOC = 250;
export const HARD_COMPACT_SERVICE_MAX_LOC = 350;
export const SVELTE_MAX_LOC = 400;
export const HARD_SVELTE_MAX_LOC = 500;
export const HARD_SHARED_MAX_LOC = 300;
export const DECISIONS_SOFT_MAX_LINES = 400;
export const WIKI_STALE_DAYS = 180;

export const PACKAGE_ROOT = resolve(import.meta.dir, "../..");
export const TEMPLATE_DIR = join(PACKAGE_ROOT, "template");

export async function readManifest(): Promise<{ version: string; repoUrl: string }> {
  const pkgFile = Bun.file(join(PACKAGE_ROOT, "package.json"));
  const raw: unknown = await pkgFile.json();
  const pkg = isRecord(raw) ? raw : {};
  const version = typeof pkg.version === "string" ? pkg.version : "0.0.0";
  const repo = pkg.repository;
  let rawRepo = "https://github.com/alan-vidal/dev-harness.git";
  if (typeof repo === "string") {
    rawRepo = repo;
  } else if (isRecord(repo) && typeof repo.url === "string") {
    rawRepo = repo.url;
  }
  return { version, repoUrl: rawRepo.replace(/^git\+/, "") };
}
