import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { PACKAGE_ROOT, resolveLocalBin } from "./manifest.ts";

export interface AstGrepResult {
  status: "pass" | "fail" | "skipped";
  issues: string[];
  issueCount?: number;
  reason?: string;
  missingBinary?: boolean;
}

export interface AstGrepScanOptions {
  strict?: boolean;
  changedFiles?: string[];
}

async function isRealAstGrepBinary(binPath: string): Promise<boolean> {
  try {
    const res = await runProcess([binPath, "--version"], { timeoutMs: 5_000 });
    return res.exitCode === 0 && /ast-grep/i.test(`${res.stdout}\n${res.stderr}`);
  } catch {
    return false;
  }
}

export async function resolveAstGrepBinary(targetRoot: string): Promise<string | null> {
  const targetLocal = await resolveLocalBin(targetRoot, "ast-grep");
  if (targetLocal) return targetLocal;
  const packageLocal = await resolveLocalBin(PACKAGE_ROOT, "ast-grep");
  if (packageLocal) return packageLocal;

  const astGrepPath = Bun.which("ast-grep");
  if (astGrepPath) return astGrepPath;

  // On Linux, /usr/bin/sg is shadow's switch-group binary, not ast-grep.
  const sgPath = Bun.which("sg");
  if (sgPath && (await isRealAstGrepBinary(sgPath))) return sgPath;
  return null;
}

const SCANNABLE_CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|svelte|astro|css|html|go)$/i;

async function filterExistingScanTargets(targetRoot: string, targets: string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const rel of targets) {
    if (!SCANNABLE_CODE_EXT_RE.test(rel)) continue;
    if (await Bun.file(join(targetRoot, rel)).exists()) existing.push(rel);
  }
  return existing;
}

export async function runAstGrepScan(
  targetRoot: string,
  options: AstGrepScanOptions = {},
): Promise<AstGrepResult> {
  const sgConfigRel = (await Bun.file(join(targetRoot, ".harness/sgconfig.yml")).exists())
    ? ".harness/sgconfig.yml"
    : ".harness/rules/sgconfig.yml";

  if (!(await Bun.file(join(targetRoot, sgConfigRel)).exists())) {
    return { status: "skipped", issues: [], reason: "no .harness/sgconfig.yml" };
  }

  const astGrepBin = await resolveAstGrepBinary(targetRoot);
  if (!astGrepBin) {
    const msg = "ast-grep binary not found (install @ast-grep/cli; never invoke Linux /usr/bin/sg)";
    if (options.strict || process.env.CI === "true") {
      return { status: "fail", issues: [msg], missingBinary: true };
    }
    return { status: "skipped", issues: [], reason: msg, missingBinary: true };
  }

  const scanTargets = options.changedFiles
    ? await filterExistingScanTargets(targetRoot, options.changedFiles)
    : ["."];
  if (options.changedFiles && scanTargets.length === 0) {
    return { status: "pass", issues: [] };
  }

  const res = await runProcess([astGrepBin, "scan", "--config", sgConfigRel, ...scanTargets], {
    cwd: targetRoot,
    timeoutMs: 30_000,
  });
  if (res.exitCode === 0) return { status: "pass", issues: [] };

  const allLines = `${res.stdout}\n${res.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("[warn]"));
  const ruleHeaders = allLines.filter((line) => /^(?:error|warning)\[/.test(line)).length;
  const lines = allLines.slice(0, 40);
  const issueCount = ruleHeaders > 0 ? ruleHeaders : Math.max(allLines.length, 1);
  return {
    status: "fail",
    issues: lines.length > 0 ? lines : [`ast-grep exited with code ${res.exitCode}`],
    issueCount,
  };
}
