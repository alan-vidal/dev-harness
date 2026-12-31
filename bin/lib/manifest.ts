import { join, resolve } from "node:path";

export type InstallLevel = "l1" | "full";

export interface TemplateFileSet {
  governance: readonly string[];
  project: readonly string[];
  dirs: readonly string[];
  deprecated: readonly string[];
}

const GOVERNANCE_FILES = [
  "AGENTS.md",
  ".harness/AGENT.md",
  ".harness/ecosystem.json",
  ".harness/sgconfig.yml",
  ".harness/contracts/STACK.md",
  ".harness/contracts/ARCHITECTURE.md",
  ".harness/contracts/DATABASE_BACKUP.md",
  ".harness/contracts/DESIGN_CURATOR.md",
  ".harness/contracts/PRD_MODULO.md",
  ".harness/contracts/PRD_TASKS.md",
  ".harness/contracts/WIKI_MEMORY.md",
  ".harness/prompts/SA1_DESIGN.md",
  ".harness/prompts/SA2_DESIGN.md",
  ".harness/prompts/SA3_DESIGN.md",
  ".harness/prompts/SA_BUILDER.md",
  ".harness/prompts/SA_QA.md",
  ".harness/prompts/SA_AUDITOR.md",
  ".harness/prompts/SA_SKILL_AUDITOR.md",
  ".harness/rules/no-empty-catch.yml",
  ".harness/rules/no-raw-env.yml",
  ".harness/rules/no-deep-module-import.yml",
  ".harness/rules/no-console-prod.yml",
  ".harness/rules/no-hardcoded-role-check.yml",
  ".harness/rules/no-svelte-server-barrel.yml",
  ".harness/rules/no-unsafe-html.yml",
  ".harness/rules/no-sql-string-interp.yml",
  ".harness/rules/no-cache-keys-wildcard.yml",
  ".harness/rules/no-layout-thrash-animation.yml",
  ".harness/rules/no-unjustified-suppression.yml",
  ".harness/rules/no-unticketed-todo.yml",
  ".harness/rules/no-unsafe-double-cast.yml",
  ".harness/rules/no-fetch-without-signal.yml",
  ".harness/rules/no-io-in-db-transaction.yml",
  ".harness/rules/no-n-plus-one-loop-await.yml",
  ".harness/rules/no-server-global-mutable-cache.yml",
  ".harness/rules/no-unbounded-promise-all-map.yml",
  ".harness/rules/no-dynamic-code-exec.yml",
  ".harness/rules/no-global-process-escape.yml",
  ".harness/rules/no-ai-sdk-outside-layer10.yml",
  ".harness/rules/no-command-injection.yml",
  ".harness/rules/no-skipped-tests.yml",
  ".harness/rules/no-unstrict-zod-input.yml",
  ".harness/rules/go-no-fmt-print.yml",
  ".harness/rules/go-no-default-http-client.yml",
  ".harness/rules/go-no-naked-listen-and-serve.yml",
  ".harness/rules/go-no-unscoped-goroutine.yml",
  ".harness/rules/go-no-sql-concat.yml",
  ".harness/rules/go-no-unjustified-nolint.yml",
  ".harness/rules/go-no-shell-exec.yml",
] as const;

const L1_GOVERNANCE_FILES = [
  "AGENTS.md",
  ".harness/AGENT.md",
  ".harness/ecosystem.json",
  ".harness/sgconfig.yml",
  ".harness/contracts/STACK.md",
  ".harness/contracts/DESIGN_CURATOR.md",
  ".harness/prompts/SA1_DESIGN.md",
  ".harness/prompts/SA2_DESIGN.md",
  ".harness/prompts/SA3_DESIGN.md",
  ".harness/prompts/SA_QA.md",
  ".harness/prompts/SA_SKILL_AUDITOR.md",
  ".harness/rules/no-empty-catch.yml",
  ".harness/rules/no-raw-env.yml",
  ".harness/rules/no-console-prod.yml",
  ".harness/rules/no-unsafe-html.yml",
  ".harness/rules/no-sql-string-interp.yml",
  ".harness/rules/no-layout-thrash-animation.yml",
  ".harness/rules/no-unjustified-suppression.yml",
  ".harness/rules/no-unticketed-todo.yml",
  ".harness/rules/no-unsafe-double-cast.yml",
  ".harness/rules/no-fetch-without-signal.yml",
  ".harness/rules/no-dynamic-code-exec.yml",
  ".harness/rules/no-global-process-escape.yml",
  ".harness/rules/no-command-injection.yml",
  ".harness/rules/no-skipped-tests.yml",
] as const;

const PROJECT_FILES = [
  ".gitignore",
  "bunfig.toml",
  "lefthook.yml",
  ".github/workflows/ci.yml",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  "DESIGN.md",
  "docs/PRD.md",
  "docs/wiki/index.md",
  "docs/wiki/glossary/security-and-motion.md",
  ".harness/AGENT_STATE.md",
  ".harness/memory/DECISIONS.md",
  ".harness/memory/EXEMPLARS.md",
  ".harness/memory/lessons.jsonl",
  ".harness/memory/rules/domain.md",
  ".harness/memory/rules/persistence.md",
  ".harness/memory/rules/ui.md",
  ".harness/memory/rules/iam.md",
] as const;

const L1_PROJECT_FILES = [
  ".gitignore",
  "bunfig.toml",
  "lefthook.yml",
  ".github/workflows/ci.yml",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  "DESIGN.md",
  "docs/PRD.md",
  ".harness/AGENT_STATE.md",
  ".harness/memory/lessons.jsonl",
  ".harness/memory/rules/ui.md",
] as const;

const DEPRECATED_GOVERNANCE_FILES = [".harness/rules/sgconfig.yml"] as const;

const OPERATIONAL_DIRS = [
  "docs/specs",
  "docs/wiki",
  "docs/wiki/glossary",
  "docs/raw/public",
  "docs/raw/private",
  ".harness/memory/rules",
  ".harness/memory/decisions",
  ".harness/memory/exemplars",
  ".harness/memory/lessons",
  ".harness/memory/escalations",
  ".harness/memory/skills",
  ".harness/skills",
  ".harness/rules",
  ".agents/design",
  ".agents/design-reports",
  ".agents/screenshots",
  ".agents/qa-reports",
] as const;

const L1_OPERATIONAL_DIRS = [
  "docs/raw/private",
  ".harness/memory/rules",
  ".harness/memory/decisions",
  ".harness/memory/exemplars",
  ".harness/memory/lessons",
  ".harness/memory/escalations",
  ".harness/memory/skills",
  ".harness/skills",
  ".harness/rules",
  ".agents/design",
  ".agents/design-reports",
  ".agents/screenshots",
  ".agents/qa-reports",
] as const;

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
