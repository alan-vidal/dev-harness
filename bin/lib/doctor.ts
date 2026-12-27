import { join } from "node:path";
import { resolveAstGrepBinary } from "./ast-grep.ts";
import { checkDependencyFreshness } from "./dep-freshness.ts";
import { type AgentStateMeta, readAgentStateMeta } from "./frontmatter.ts";
import { resolveLocalBin } from "./manifest.ts";

export interface DoctorOptions {
  strict?: boolean;
}

interface ToolRequirement {
  name: string;
  hint: string;
  reqStrict: boolean;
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
  const requiredKeys = parseEnvKeys(await exampleFile.text());
  const presentKeys = new Set(parseEnvKeys(await envFile.text()));
  const missing = requiredKeys.filter((k) => !presentKeys.has(k));
  if (missing.length > 0) {
    return {
      status: "fail",
      message: `.env missing keys from .env.example: ${missing.join(", ")}`,
    };
  }
  return { status: "pass", message: `${requiredKeys.length} key(s) aligned with .env.example` };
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

  const tsconfigFile = Bun.file(join(targetRoot, "tsconfig.json"));
  if (await tsconfigFile.exists()) {
    const text = await tsconfigFile.text();
    const required = [
      "strict",
      "noUncheckedIndexedAccess",
      "noImplicitReturns",
      "noFallthroughCasesInSwitch",
    ];
    const missing = required.filter((flag) => !new RegExp(`"${flag}"\\s*:\\s*true`).test(text));
    if (missing.length > 0)
      pushConfigIssue(`tsconfig.json missing strict flags: ${missing.join(", ")}`);
  }

  const biomeFile = Bun.file(join(targetRoot, "biome.json"));
  const biomeExists = await biomeFile.exists();
  if (meta.profile === "vite-plus") {
    if (biomeExists) {
      failures.push(
        "toolchain_profile is 'vite-plus' but biome.json still exists (XOR rule: remove biome.json to avoid dual linters)",
      );
    }
    if (!(await Bun.file(join(targetRoot, "vite.config.ts")).exists())) {
      pushConfigIssue("toolchain_profile is 'vite-plus' but vite.config.ts was not found");
    }
  } else if (biomeExists) {
    const text = await biomeFile.text();
    const missingRules = ["noExplicitAny", "noExcessiveCognitiveComplexity", "noConsole"].filter(
      (rule) => !text.includes(`"${rule}"`),
    );
    if (missingRules.length > 0) {
      pushConfigIssue(`biome.json missing recommended rules: ${missingRules.join(", ")}`);
    }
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

async function hasDeclaredVitePlus(targetRoot: string): Promise<boolean> {
  const pkgFile = Bun.file(join(targetRoot, "package.json"));
  if (!(await pkgFile.exists())) return false;
  return /"vite-plus"\s*:/.test(await pkgFile.text());
}

async function checkExternalTools(
  targetRoot: string,
  meta: AgentStateMeta,
  options: DoctorOptions,
): Promise<number> {
  let failures = 0;
  const strict = Boolean(options.strict);
  const astGrepBin = await resolveAstGrepBinary(targetRoot);
  if (astGrepBin) {
    console.log(`  [PASS] ast-grep (${astGrepBin})`);
  } else if (strict) {
    console.log("  [FAIL] ast-grep not found (install @ast-grep/cli)");
    failures += 1;
  } else {
    console.log("  [WARN] ast-grep not found (install @ast-grep/cli)");
  }

  for (const tool of buildToolRequirements(meta)) {
    const found = (await resolveLocalBin(targetRoot, tool.name)) ?? Bun.which(tool.name);
    if (found) {
      console.log(`  [PASS] ${tool.name} (${found})`);
    } else if (tool.name === "vp" && (await hasDeclaredVitePlus(targetRoot))) {
      console.log("  [PASS] vp (declared in package.json; runnable via bunx vp)");
    } else if (strict && tool.reqStrict) {
      console.log(`  [FAIL] ${tool.name} not found (${tool.hint})`);
      failures += 1;
    } else {
      console.log(`  [WARN] ${tool.name} not in PATH (${tool.hint})`);
    }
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

async function reportDependencyFreshness(targetRoot: string): Promise<void> {
  const dep = await checkDependencyFreshness(targetRoot);
  for (const pre of dep.prereleases) {
    console.log(
      `  [WARN] Prerelease dependency '${pre}' in package.json (STACK.md requires latest stable unless approved in docs/STACK_ADJUSTMENT.md)`,
    );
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
      ? ` — ${dep.majorUpgrades.length} major upgrade(s): ${dep.majorUpgrades.map((m) => `${m.name} ${m.current}->${m.latest}`).join(", ")}`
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
  console.log(`  [PASS] Active toolchain profile (${meta.profile}, stack=${meta.stackLevel})`);
  blockingFailures += await checkExternalTools(targetRoot, meta, options);
  blockingFailures += await reportConfigAndEnvChecks(targetRoot, meta, options);
  await reportDependencyFreshness(targetRoot);

  if (blockingFailures > 0) {
    console.error(`\nDoctor Result: FAIL (${blockingFailures} blocking environment issue(s)).`);
    return 1;
  }
  console.log("\nDoctor Result: PASS (environment ready).");
  return 0;
}
