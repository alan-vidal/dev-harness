import { join } from "node:path";
import { runProcess } from "./exec.ts";
import { PACKAGE_ROOT } from "./manifest.ts";

export interface AstGrepResult {
  status: "pass" | "fail" | "skipped";
  issues: string[];
  reason?: string;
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
  const localCandidates = [
    join(targetRoot, "node_modules/.bin/ast-grep"),
    join(PACKAGE_ROOT, "node_modules/.bin/ast-grep"),
  ];
  for (const candidate of localCandidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }

  const astGrepPath = Bun.which("ast-grep");
  if (astGrepPath) return astGrepPath;

  // On Linux, /usr/bin/sg is shadow's switch-group binary, not ast-grep.
  const sgPath = Bun.which("sg");
  if (sgPath && (await isRealAstGrepBinary(sgPath))) return sgPath;
  return null;
}

async function filterExistingScanTargets(targetRoot: string, targets: string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const rel of targets) {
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
    if (options.strict || process.env.CI === "true") return { status: "fail", issues: [msg] };
    return { status: "skipped", issues: [], reason: msg };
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

  const lines = `${res.stdout}\n${res.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("[warn]"))
    .slice(0, 40);
  return {
    status: "fail",
    issues: lines.length > 0 ? lines : [`ast-grep exited with code ${res.exitCode}`],
  };
}
