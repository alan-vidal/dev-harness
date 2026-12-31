import { dirname, join, resolve } from "node:path";
import { resolveAstGrepBinary } from "./ast-grep.ts";
import { checkDependencyFreshness } from "./dep-freshness.ts";
import { type AgentStateMeta, readAgentStateMeta } from "./frontmatter.ts";
import { resolveLocalBin } from "./manifest.ts";

export interface DoctorOptions {
  strict?: boolean;
  offline?: boolean;
}

interface ToolRequirement {
  name: string;
  hint: string;
  reqStrict: boolean;
}

const REQUIRED_TS_FLAGS = [
  "strict",
  "noUncheckedIndexedAccess",
  "noImplicitOverride",
  "noImplicitReturns",
  "noFallthroughCasesInSwitch",
] as const;

const REQUIRED_BIOME_RULES = [
  "noExplicitAny",
  "noNonNullAssertion",
  "useDefaultSwitchClause",
  "noExcessiveCognitiveComplexity",
  "noConsole",
  "noFloatingPromises",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stripJsoncCommentsAndCommas(raw: string): string {
  const withoutComments = raw.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m) =>
    m.startsWith('"') ? m : "",
  );
  return withoutComments.replace(/,\s*([}\]])/g, "$1");
}

function parseJsonc(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(stripJsoncCommentsAndCommas(raw));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

type TsConfigResolution =
  | { status: "missing" }
  | { status: "malformed" }
  | { status: "ok"; options: Record<string, unknown> };

async function resolveMergedCompilerOptions(
  tsconfigPath: string,
  depth = 0,
): Promise<TsConfigResolution> {
  if (depth > 4) return { status: "ok", options: {} };
  const file = Bun.file(tsconfigPath);
  if (!(await file.exists())) return { status: "missing" };
  const parsed = parseJsonc(await file.text());
  if (!parsed) return { status: "malformed" };

  let merged: Record<string, unknown> = {};
  const ext = typeof parsed.extends === "string" ? parsed.extends.trim() : "";
  if (ext === "astro/tsconfigs/strict" || ext === "astro/tsconfigs/strictest") {
    merged.strict = true;
  } else if (ext.startsWith(".")) {
    const basePath = resolve(dirname(tsconfigPath), ext.endsWith(".json") ? ext : `${ext}.json`);
    const parent = await resolveMergedCompilerOptions(basePath, depth + 1);
    if (parent.status === "malformed") return parent;
    if (parent.status === "ok") merged = { ...parent.options };
  }

  if (isRecord(parsed.compilerOptions)) {
    merged = { ...merged, ...parsed.compilerOptions };
  }
  return { status: "ok", options: merged };
}

function parseEnvKeys(content: string): string[] {
  const keys: string[] = [];
  for (const rawLine of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx > 0) keys.push(line.slice(0, eqIdx).trim());
  }
  return keys;
}

const REMOTE_PROD_DB_RE =
  /(?:rds\.amazonaws\.com|neon\.tech|supabase\.co|azure\.com|googleapis\.com|(?:^|[.@/-])prod(?:uction)?(?:[.:/-]|$))/i;

function checkEnvDbSegregation(envText: string): string | null {
  let nodeEnv = "development";
  let dbUrl = "";
  for (const rawLine of envText.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (key === "NODE_ENV" || key === "APP_ENV") nodeEnv = val.toLowerCase() || "development";
    if (key === "DATABASE_URL") dbUrl = val;
  }
  if ((nodeEnv === "development" || nodeEnv === "test") && REMOTE_PROD_DB_RE.test(dbUrl)) {
    return `.env points DATABASE_URL to a remote/production host while NODE_ENV=${nodeEnv} (environment segregation violation)`;
  }
  return null;
}

async function checkEnvParity(
  targetRoot: string,
): Promise<{ status: "pass" | "fail"; message: string }> {
  const exampleFile = Bun.file(join(targetRoot, ".env.example"));
  if (!(await exampleFile.exists())) {
    return { status: "pass", message: "no .env.example (skipped)" };
  }
  const envFile = Bun.file(join(targetRoot, ".env"));
  if (!(await envFile.exists())) {
    return { status: "fail", message: ".env.example exists but .env is missing" };
  }
  const envText = await envFile.text();
  const requiredKeys = parseEnvKeys(await exampleFile.text());
  const presentKeys = new Set(parseEnvKeys(envText));
  const missing = requiredKeys.filter((k) => !presentKeys.has(k));
  if (missing.length > 0) {
    return {
      status: "fail",
      message: `.env missing keys from .env.example: ${missing.join(", ")}`,
    };
  }
  const segregationErr = checkEnvDbSegregation(envText);
  if (segregationErr) return { status: "fail", message: segregationErr };
  return { status: "pass", message: `${requiredKeys.length} key(s) aligned with .env.example` };
}

function collectBiomeRuleStates(node: unknown, out: Set<string>, target: "active" | "off"): void {
  if (!isRecord(node)) return;
  const hit = (v: unknown) => (target === "off" ? v === "off" : v === "error" || v === "warn");
  for (const [key, val] of Object.entries(node)) {
    if (hit(val)) out.add(key);
    else if (isRecord(val)) {
      if (hit(val.level)) out.add(key);
      else collectBiomeRuleStates(val, out, target);
    }
  }
}

function findDisabledRulesInOverrides(
  overrides: unknown,
  labelPrefix: string,
  pushConfigIssue: (msg: string) => void,
): void {
  if (!Array.isArray(overrides)) return;
  for (const ov of overrides) {
    if (!isRecord(ov) || !Array.isArray(ov.includes)) continue;
    const targetsProd = ov.includes.some(
      (inc) =>
        typeof inc === "string" &&
        /(?:^|\/)(?:src|modules|shared)\b|\*\*/.test(inc) &&
        !/(?:logger|scripts|cli|test|seed|paraglide)/.test(inc),
    );
    if (!targetsProd || !isRecord(ov.linter) || !isRecord(ov.linter.rules)) continue;
    const disabled = new Set<string>();
    collectBiomeRuleStates(ov.linter.rules, disabled, "off");
    const bad = REQUIRED_BIOME_RULES.filter((r) => disabled.has(r));
    if (bad.length > 0) {
      pushConfigIssue(
        `${labelPrefix}biome.json override disables required rule(s) in production paths: ${bad.join(", ")}`,
      );
    }
  }
}

async function checkBiomeConfig(
  configRoot: string,
  labelPrefix: string,
  pushConfigIssue: (msg: string) => void,
): Promise<void> {
  const biomeFile = Bun.file(join(configRoot, "biome.json"));
  if (!(await biomeFile.exists())) return;
  const parsed = parseJsonc(await biomeFile.text());
  if (!parsed) {
    pushConfigIssue(`${labelPrefix}biome.json is malformed JSON/JSONC`);
    return;
  }
  if (isRecord(parsed.linter) && parsed.linter.enabled === false) {
    pushConfigIssue(`${labelPrefix}biome.json disables linter ('linter.enabled: false')`);
    return;
  }
  const activeRules = new Set<string>();
  if (isRecord(parsed.linter)) collectBiomeRuleStates(parsed.linter.rules, activeRules, "active");
  const missingRules = REQUIRED_BIOME_RULES.filter((rule) => !activeRules.has(rule));
  if (missingRules.length > 0) {
    pushConfigIssue(
      `${labelPrefix}biome.json missing recommended rules: ${missingRules.join(", ")}`,
    );
  }
  findDisabledRulesInOverrides(parsed.overrides, labelPrefix, pushConfigIssue);
}

async function checkVitePlusConfig(params: {
  configRoot: string;
  labelPrefix: string;
  biomeExists: boolean;
  warnings: string[];
  failures: string[];
  pushConfigIssue: (msg: string) => void;
}): Promise<void> {
  const { configRoot, labelPrefix, biomeExists, warnings, failures, pushConfigIssue } = params;
  if (biomeExists) {
    failures.push(
      `toolchain_profile is 'vite-plus' but ${labelPrefix}biome.json still exists (XOR rule: remove biome.json to avoid dual linters)`,
    );
  }
  const viteCfgFile = Bun.file(join(configRoot, "vite.config.ts"));
  if (!(await viteCfgFile.exists())) {
    pushConfigIssue(
      `toolchain_profile is 'vite-plus' but ${labelPrefix}vite.config.ts was not found`,
    );
    return;
  }
  const viteText = await viteCfgFile.text();
  if (viteText.includes("lint") && !/complexity|no-explicit-any|oxlint/i.test(viteText)) {
    warnings.push(
      `${labelPrefix}vite.config.ts configures lint without explicit complexity/no-explicit-any rules`,
    );
  }
}

async function checkStrictConfigs(
  targetRoot: string,
  meta: AgentStateMeta,
  options: DoctorOptions,
): Promise<{ warnings: string[]; failures: string[] }> {
  const warnings: string[] = [];
  const failures: string[] = [];
  const strict = Boolean(options.strict);
  const pushConfigIssue = (msg: string) => (strict ? failures : warnings).push(msg);

  const configRoot = meta.frontendRoot === "." ? targetRoot : join(targetRoot, meta.frontendRoot);
  const labelPrefix = meta.frontendRoot === "." ? "" : `${meta.frontendRoot}/`;

  const tsRes = await resolveMergedCompilerOptions(join(configRoot, "tsconfig.json"));
  if (tsRes.status === "malformed") {
    pushConfigIssue(`${labelPrefix}tsconfig.json is malformed JSON/JSONC`);
  } else if (tsRes.status === "ok") {
    const missing = REQUIRED_TS_FLAGS.filter((flag) => tsRes.options[flag] !== true);
    if (missing.length > 0) {
      pushConfigIssue(`${labelPrefix}tsconfig.json missing strict flags: ${missing.join(", ")}`);
    }
  }

  const biomeExists = await Bun.file(join(configRoot, "biome.json")).exists();
  if (meta.profile === "vite-plus") {
    await checkVitePlusConfig({
      configRoot,
      labelPrefix,
      biomeExists,
      warnings,
      failures,
      pushConfigIssue,
    });
  } else if (biomeExists) {
    await checkBiomeConfig(configRoot, labelPrefix, pushConfigIssue);
  }
  return { warnings, failures };
}

function buildToolRequirements(meta: AgentStateMeta): ToolRequirement[] {
  const primaryLinter = meta.profile === "vite-plus" ? "vp" : "biome";
  const tools: ToolRequirement[] = [
    {
      name: primaryLinter,
      hint: `install ${primaryLinter} for profile '${meta.profile}'`,
      reqStrict: true,
    },
    {
      name: "lefthook",
      hint: "install lefthook (`lefthook install`) to activate pre-commit hooks",
      reqStrict: false,
    },
    { name: "gitleaks", hint: "Git history secret scanner for Pre-Prod Gate", reqStrict: false },
    {
      name: "docker",
      hint: "required for Level 2/3 local PostgreSQL & containers",
      reqStrict: false,
    },
  ];
  if (meta.stackLevel === "L3") {
    tools.push(
      { name: "go", hint: "required for Level 3 Go backend", reqStrict: true },
      {
        name: "golangci-lint",
        hint: "recommended linter for Level 3 Go backend",
        reqStrict: false,
      },
    );
  }
  return tools;
}

async function hasDeclaredVitePlus(configRoot: string): Promise<boolean> {
  const pkgFile = Bun.file(join(configRoot, "package.json"));
  if (!(await pkgFile.exists())) return false;
  return /"vite-plus"\s*:/.test(await pkgFile.text());
}

async function checkSingleTool(
  tool: ToolRequirement,
  targetRoot: string,
  feRoot: string,
  strict: boolean,
): Promise<number> {
  const found =
    (await resolveLocalBin(targetRoot, tool.name)) ??
    (feRoot !== targetRoot ? await resolveLocalBin(feRoot, tool.name) : null) ??
    Bun.which(tool.name);
  if (found) {
    console.log(`  [PASS] ${tool.name} (${found})`);
    return 0;
  }
  if (tool.name === "vp" && (await hasDeclaredVitePlus(feRoot))) {
    console.log("  [PASS] vp (declared in package.json; runnable via bunx vp)");
    return 0;
  }
  if (strict && tool.reqStrict) {
    console.log(`  [FAIL] ${tool.name} not found (${tool.hint})`);
    return 1;
  }
  console.log(`  [WARN] ${tool.name} not in PATH (${tool.hint})`);
  return 0;
}

async function checkExternalTools(
  targetRoot: string,
  meta: AgentStateMeta,
  options: DoctorOptions,
): Promise<number> {
  let failures = 0;
  const strict = Boolean(options.strict);
  const feRoot = meta.frontendRoot === "." ? targetRoot : join(targetRoot, meta.frontendRoot);
  const astGrepBin =
    (await resolveAstGrepBinary(targetRoot)) ??
    (feRoot !== targetRoot ? await resolveAstGrepBinary(feRoot) : null);
  if (astGrepBin) {
    console.log(`  [PASS] ast-grep (${astGrepBin})`);
  } else {
    console.log(`  [${strict ? "FAIL" : "WARN"}] ast-grep not found (install @ast-grep/cli)`);
    if (strict) failures += 1;
  }

  for (const tool of buildToolRequirements(meta)) {
    failures += await checkSingleTool(tool, targetRoot, feRoot, strict);
  }
  return failures;
}

async function reportConfigAndEnvChecks(
  targetRoot: string,
  meta: AgentStateMeta,
  options: DoctorOptions,
): Promise<number> {
  let failures = 0;
  const envResult = await checkEnvParity(targetRoot);
  if (envResult.status === "pass") {
    console.log(`  [PASS] Environment parity (${envResult.message})`);
  } else {
    console.log(`  [FAIL] Environment parity (${envResult.message})`);
    failures += 1;
  }

  if (await Bun.file(join(targetRoot, ".harness/AGENT_STATE.md")).exists()) {
    console.log("  [PASS] L1 hot state (.harness/AGENT_STATE.md present)");
    if (meta.ciFirstRunPending) {
      console.log(
        "  [INFO] First CI run gate pending - run 'dev-harness ci-watch --wait' after first push",
      );
    }
  } else {
    console.log("  [WARN] .harness/AGENT_STATE.md missing (run `dev-harness install`)");
  }

  const configAudit = await checkStrictConfigs(targetRoot, meta, options);
  for (const fail of configAudit.failures) {
    console.log(`  [FAIL] ${fail}`);
    failures += 1;
  }
  if (configAudit.warnings.length === 0 && configAudit.failures.length === 0) {
    console.log(`  [PASS] Static config baseline (${meta.profile})`);
  } else {
    for (const warn of configAudit.warnings) console.log(`  [WARN] ${warn}`);
  }
  return failures;
}

async function reportDependencyFreshness(targetRoot: string, meta: AgentStateMeta): Promise<void> {
  const pkgRoot = meta.frontendRoot === "." ? targetRoot : join(targetRoot, meta.frontendRoot);
  const dep = await checkDependencyFreshness(targetRoot, { pkgRoot });
  for (const pre of dep.prereleases) {
    console.log(
      `  [WARN] Prerelease dependency '${pre}' in package.json (STACK.md requires latest stable unless approved in docs/STACK_ADJUSTMENT.md)`,
    );
  }
  for (const pre of dep.goPrereleases) {
    console.log(
      `  [WARN] Prerelease Go module '${pre}' in go.mod (STACK.md requires latest stable unless approved in docs/STACK_ADJUSTMENT.md)`,
    );
  }
  if (dep.exemptedPrereleases.length > 0) {
    console.log(
      `  [PASS] Exempted prerelease(s) via docs/STACK_ADJUSTMENT.md: ${dep.exemptedPrereleases.join(", ")}`,
    );
  }
  if (dep.peerConstrained.length > 0) {
    const info = dep.peerConstrained
      .map((c) => `${c.pkg.name} ${c.pkg.current} (held by ${c.constrainedBy.join(", ")})`)
      .join("; ");
    console.log(`  [INFO] Peer-constrained major(s): ${info}`);
  }
  if (dep.status === "skipped") {
    console.log(`  [PASS] Dependency freshness (${dep.reason}; skipped)`);
    return;
  }
  if (dep.status === "offline") {
    console.log(`  [WARN] Dependency freshness skipped (${dep.reason})`);
    return;
  }
  if (dep.status === "ok") {
    console.log("  [PASS] Dependency freshness (bun outdated: all dependencies up to date)");
    return;
  }
  const majorNote =
    dep.majorUpgrades.length > 0
      ? ` — ${dep.majorUpgrades.length} actionable major upgrade(s): ${dep.majorUpgrades.map((m) => `${m.name} ${m.current}->${m.latest}`).join(", ")}`
      : "";
  console.log(
    `  [WARN] Dependency freshness (bun outdated: ${dep.outdated.length} outdated package(s)${majorNote}; prefer latest stable releases)`,
  );
}

export async function runDoctor(
  targetRoot: string,
  version: string,
  options: DoctorOptions = {},
): Promise<number> {
  console.log(`Running dev-harness v${version} doctor in ${targetRoot}\n`);
  let blockingFailures = 0;

  console.log(`  [PASS] Bun runtime (v${Bun.version})`);
  const gitPath = Bun.which("git");
  if (gitPath) {
    console.log(`  [PASS] git (${gitPath})`);
  } else {
    console.log("  [FAIL] git not found in PATH");
    blockingFailures += 1;
  }

  const meta = await readAgentStateMeta(targetRoot);
  const rootNote = meta.frontendRoot !== "." ? `, frontend=${meta.frontendRoot}` : "";
  console.log(
    `  [PASS] Active toolchain profile (${meta.profile}, stack=${meta.stackLevel}${rootNote})`,
  );
  blockingFailures += await checkExternalTools(targetRoot, meta, options);
  blockingFailures += await reportConfigAndEnvChecks(targetRoot, meta, options);
  if (options.offline) {
    console.log("  [INFO] Dependency freshness network check skipped (--offline).");
  } else {
    await reportDependencyFreshness(targetRoot, meta);
  }

  if (blockingFailures > 0) {
    console.error(`\nDoctor Result: FAIL (${blockingFailures} blocking environment issue(s)).`);
    return 1;
  }
  console.log("\nDoctor Result: PASS (environment ready).");
  return 0;
}
