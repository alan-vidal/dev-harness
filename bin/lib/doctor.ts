import { join } from "node:path";
import { resolveAstGrepBinary } from "./ast-grep.ts";

export interface DoctorOptions {
  strict?: boolean;
}

interface StateMetadata {
  profile: "bun-biome" | "vite-plus";
  stackLevel: "L1" | "L2" | "L3" | "uninitialized";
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
  if (!(await exampleFile.exists()))
    return { status: "pass", message: "no .env.example (skipped)" };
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

async function readStateMetadata(targetRoot: string): Promise<StateMetadata> {
  const stateFile = Bun.file(join(targetRoot, ".harness/AGENT_STATE.md"));
  if (!(await stateFile.exists())) return { profile: "bun-biome", stackLevel: "uninitialized" };
  const text = await stateFile.text();
  const profileMatch = text.match(/^toolchain_profile:\s*["']?(vite-plus|bun-biome)["']?/m);
  const levelMatch = text.match(/^stack_level:\s*["']?(L1|L2|L3|uninitialized)["']?/m);
  return {
    profile: profileMatch?.[1] === "vite-plus" ? "vite-plus" : "bun-biome",
    stackLevel: (levelMatch?.[1] as StateMetadata["stackLevel"]) ?? "uninitialized",
  };
}

async function checkStrictConfigs(
  targetRoot: string,
  profile: "bun-biome" | "vite-plus",
  strict: boolean,
): Promise<{ warnings: string[]; failures: string[] }> {
  const warnings: string[] = [];
  const failures: string[] = [];
  const pushConfigIssue = (msg: string) => {
    if (strict) failures.push(msg);
    else warnings.push(msg);
  };

  const tsconfigFile = Bun.file(join(targetRoot, "tsconfig.json"));
  if (await tsconfigFile.exists()) {
    const text = await tsconfigFile.text();
    const requiredFlags = [
      "strict",
      "noUncheckedIndexedAccess",
      "noImplicitReturns",
      "noFallthroughCasesInSwitch",
    ];
    const missingFlags = requiredFlags.filter(
      (flag) => !new RegExp(`"${flag}"\\s*:\\s*true`).test(text),
    );
    if (missingFlags.length > 0)
      pushConfigIssue(`tsconfig.json missing strict flags: ${missingFlags.join(", ")}`);
  }

  const biomeFile = Bun.file(join(targetRoot, "biome.json"));
  const biomeExists = await biomeFile.exists();
  if (profile === "vite-plus") {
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

async function checkExternalTools(
  targetRoot: string,
  meta: StateMetadata,
  strict: boolean,
): Promise<number> {
  let failures = 0;
  const astGrepBin = await resolveAstGrepBinary(targetRoot);
  if (astGrepBin) {
    console.log(`  [PASS] ast-grep (${astGrepBin})`);
  } else if (strict) {
    console.log("  [FAIL] ast-grep not found (install @ast-grep/cli)");
    failures += 1;
  } else {
    console.log("  [WARN] ast-grep not found (install @ast-grep/cli)");
  }

  const primaryLinter = meta.profile === "vite-plus" ? "vp" : "biome";
  const tools = [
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

  for (const tool of tools) {
    const localBin = join(targetRoot, "node_modules/.bin", tool.name);
    const found = (await Bun.file(localBin).exists()) ? localBin : Bun.which(tool.name);
    if (found) console.log(`  [PASS] ${tool.name} (${found})`);
    else if (strict && tool.reqStrict) {
      console.log(`  [FAIL] ${tool.name} not found (${tool.hint})`);
      failures += 1;
    } else {
      console.log(`  [WARN] ${tool.name} not in PATH (${tool.hint})`);
    }
  }
  return failures;
}

export async function runDoctor(
  targetRoot: string,
  version: string,
  options: DoctorOptions = {},
): Promise<number> {
  console.log(`Running dev-harness v${version} doctor in ${targetRoot}\n`);
  const strict = Boolean(options.strict);
  let blockingFailures = 0;

  console.log(`  [PASS] Bun runtime (v${Bun.version})`);
  const gitPath = Bun.which("git");
  if (gitPath) console.log(`  [PASS] git (${gitPath})`);
  else {
    console.log("  [FAIL] git not found in PATH");
    blockingFailures += 1;
  }

  const meta = await readStateMetadata(targetRoot);
  console.log(`  [PASS] Active toolchain profile (${meta.profile}, stack=${meta.stackLevel})`);
  blockingFailures += await checkExternalTools(targetRoot, meta, strict);

  const envResult = await checkEnvParity(targetRoot);
  if (envResult.status === "pass")
    console.log(`  [PASS] Environment parity (${envResult.message})`);
  else {
    console.log(`  [FAIL] Environment parity (${envResult.message})`);
    blockingFailures += 1;
  }

  if (await Bun.file(join(targetRoot, ".harness/AGENT_STATE.md")).exists()) {
    console.log("  [PASS] L1 hot state (.harness/AGENT_STATE.md present)");
  } else {
    console.log("  [WARN] .harness/AGENT_STATE.md missing (run `dev-harness install`)");
  }

  const configAudit = await checkStrictConfigs(targetRoot, meta.profile, strict);
  for (const fail of configAudit.failures) {
    console.log(`  [FAIL] ${fail}`);
    blockingFailures += 1;
  }
  if (configAudit.warnings.length === 0 && configAudit.failures.length === 0) {
    console.log(`  [PASS] Static config baseline (${meta.profile})`);
  } else {
    for (const warn of configAudit.warnings) console.log(`  [WARN] ${warn}`);
  }

  if (blockingFailures > 0) {
    console.error(`\nDoctor Result: FAIL (${blockingFailures} blocking environment issue(s)).`);
    return 1;
  }
  console.log("\nDoctor Result: PASS (environment ready).");
  return 0;
}
