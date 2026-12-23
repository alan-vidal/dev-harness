import { join } from "node:path";
import { resolveAstGrepBinary } from "./ast-grep.ts";

export interface DoctorOptions {
  strict?: boolean;
}

function parseEnvKeys(content: string): string[] {
  const keys: string[] = [];
  for (const rawLine of content.replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx > 0) {
      keys.push(line.slice(0, eqIdx).trim());
    }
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

async function readToolchainProfile(targetRoot: string): Promise<"bun-biome" | "vite-plus"> {
  const stateFile = Bun.file(join(targetRoot, ".harness/AGENT_STATE.md"));
  if (!(await stateFile.exists())) {
    return "bun-biome";
  }
  const text = await stateFile.text();
  const match = text.match(/^toolchain_profile:\s*["']?(vite-plus|bun-biome)["']?/m);
  return match?.[1] === "vite-plus" ? "vite-plus" : "bun-biome";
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
    if (missingFlags.length > 0) {
      pushConfigIssue(`tsconfig.json missing strict flags: ${missingFlags.join(", ")}`);
    }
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
    const requiredRules = ["noExplicitAny", "noExcessiveCognitiveComplexity", "noConsole"];
    const missingRules = requiredRules.filter((rule) => !text.includes(`"${rule}"`));
    if (missingRules.length > 0) {
      pushConfigIssue(`biome.json missing recommended rules: ${missingRules.join(", ")}`);
    }
  }

  return { warnings, failures };
}

async function checkExternalTools(
  targetRoot: string,
  profile: "bun-biome" | "vite-plus",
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

  const primaryLinter = profile === "vite-plus" ? "vp" : "biome";
  const tools = [
    {
      name: primaryLinter,
      hint: `install ${primaryLinter} for profile '${profile}'`,
      reqStrict: true,
    },
    { name: "gitleaks", hint: "Git history secret scanner for Pre-Prod Gate", reqStrict: false },
    {
      name: "docker",
      hint: "required for Level 2/3 local PostgreSQL & containers",
      reqStrict: false,
    },
  ];

  for (const tool of tools) {
    const localBin = join(targetRoot, "node_modules/.bin", tool.name);
    const found = (await Bun.file(localBin).exists()) ? localBin : Bun.which(tool.name);
    if (found) {
      console.log(`  [PASS] ${tool.name} (${found})`);
    } else if (strict && tool.reqStrict) {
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
  if (gitPath) {
    console.log(`  [PASS] git (${gitPath})`);
  } else {
    console.log("  [FAIL] git not found in PATH");
    blockingFailures += 1;
  }

  const profile = await readToolchainProfile(targetRoot);
  console.log(`  [PASS] Active toolchain profile (${profile})`);
  blockingFailures += await checkExternalTools(targetRoot, profile, strict);

  const envResult = await checkEnvParity(targetRoot);
  if (envResult.status === "pass") {
    console.log(`  [PASS] Environment parity (${envResult.message})`);
  } else {
    console.log(`  [FAIL] Environment parity (${envResult.message})`);
    blockingFailures += 1;
  }

  if (await Bun.file(join(targetRoot, ".harness/AGENT_STATE.md")).exists()) {
    console.log("  [PASS] L1 hot state (.harness/AGENT_STATE.md present)");
  } else {
    console.log("  [WARN] .harness/AGENT_STATE.md missing (run `dev-harness install`)");
  }

  const configAudit = await checkStrictConfigs(targetRoot, profile, strict);
  for (const fail of configAudit.failures) {
    console.log(`  [FAIL] ${fail}`);
    blockingFailures += 1;
  }
  if (configAudit.warnings.length === 0 && configAudit.failures.length === 0) {
    console.log(`  [PASS] Static config baseline (${profile})`);
  } else {
    for (const warn of configAudit.warnings) {
      console.log(`  [WARN] ${warn}`);
    }
  }

  if (blockingFailures > 0) {
    console.error(`\nDoctor Result: FAIL (${blockingFailures} blocking environment issue(s)).`);
    return 1;
  }
  console.log("\nDoctor Result: PASS (environment ready).");
  return 0;
}
