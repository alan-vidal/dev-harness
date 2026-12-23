import { join } from "node:path";
import { checkArchitectureBoundaries } from "./arch-scan.ts";
import { runAstGrepScan } from "./ast-grep.ts";
import {
  checkFrontmatterIntegrity,
  checkGitignorePolicy,
  checkLessonsInbox,
  checkRequiredFiles,
  checkTokenBudgets,
  checkWikiIntegrity,
} from "./check-integrity.ts";
import {
  checkExemplarsIntegrity,
  checkHarnessVersionDrift,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "./debt.ts";
import { readAgentStateMeta } from "./frontmatter.ts";
import { pathExists } from "./fs-ops.ts";
import { verifyGovernanceIntegrity } from "./lifecycle.ts";
import { COLD_START_MAX_TOKENS, getFilesForLevel, type InstallLevel } from "./manifest.ts";
import { checkGate2BFoundations } from "./scan-sql-secrets.ts";
import { checkTransitiveLicenses } from "./supply-chain.ts";
import { readGitChangedAndUntrackedFiles } from "./verify-diff.ts";

export interface CheckOptions {
  arch: boolean;
  strict?: boolean;
  changed?: boolean;
  snapshotDebt?: boolean;
  licenses?: boolean;
}

function reportSection(label: string, passMsg: string, issues: string[], failures: string[]): void {
  if (issues.length === 0) {
    console.log(`  [PASS] ${label} (${passMsg})`);
    return;
  }
  console.log(`  [FAIL] ${label} (${issues.length} issue(s))`);
  for (const issue of issues) {
    console.log(`         - ${issue}`);
    failures.push(issue);
  }
}

async function reportAstGrepSection(
  targetRoot: string,
  options: CheckOptions,
  changedList: string[] | undefined,
  failures: string[],
): Promise<void> {
  const sgResult = await runAstGrepScan(targetRoot, {
    strict: Boolean(options.strict),
    changedFiles: changedList,
  });
  if (sgResult.status === "pass") {
    console.log("  [PASS] ast-grep YAML rules (.harness/sgconfig.yml)");
  } else if (sgResult.status === "fail") {
    reportSection("ast-grep YAML rules", "", sgResult.issues, failures);
  } else {
    console.log(`  [WARN] ast-grep YAML rules skipped (${sgResult.reason})`);
  }
}

async function reportBoundariesOrRatchet(params: {
  targetRoot: string;
  changed: boolean;
  arch: { issues: string[]; scannedFiles: number };
  ratchet: { issues: string[]; message: string | null };
  failures: string[];
}): Promise<void> {
  const { targetRoot, changed, arch, ratchet, failures } = params;
  const hasBudgetFile = await Bun.file(join(targetRoot, ".harness/debt-budget.json")).exists();
  if (hasBudgetFile && !changed) {
    reportSection(
      "Debt ratchet (.harness/debt-budget.json)",
      ratchet.message ?? "active",
      ratchet.issues,
      failures,
    );
    return;
  }
  const label = changed
    ? "Architecture boundaries (--arch --changed)"
    : "Architecture boundaries (--arch)";
  reportSection(
    label,
    `${arch.scannedFiles} source file(s) verified, DAG acyclic`,
    arch.issues,
    failures,
  );
}

async function runArchSection(params: {
  targetRoot: string;
  level: InstallLevel;
  multitenancy: boolean;
  options: CheckOptions;
  changedList?: string[];
  failures: string[];
}): Promise<void> {
  const { targetRoot, level, multitenancy, options, changedList, failures } = params;
  const changed = Boolean(options.changed);
  const arch = await checkArchitectureBoundaries(targetRoot, {
    changedFiles: changedList ? new Set(changedList) : undefined,
    multitenancy,
  });
  const gate2bWarnings =
    level === "full" && (await Bun.file(join(targetRoot, "src/hooks.server.ts")).exists())
      ? await checkGate2BFoundations(targetRoot)
      : [];
  const allWarnings = [...arch.warnings, ...gate2bWarnings];
  const ratchet = await evaluateDebtRatchet(
    targetRoot,
    { archIssues: arch.issues.length, softWarnings: allWarnings.length },
    { snapshotDebt: Boolean(options.snapshotDebt) },
  );
  await reportBoundariesOrRatchet({ targetRoot, changed, arch, ratchet, failures });

  if (allWarnings.length > 0) {
    console.log(
      `  [WARN] Soft architecture, Gate 2B & caching warnings (${allWarnings.length} item(s))`,
    );
    for (const warn of allWarnings) console.log(`         - ${warn}`);
  }
  await reportAstGrepSection(targetRoot, options, changedList, failures);
}

async function runMemoryAndWikiChecks(
  targetRoot: string,
  version: string,
  failures: string[],
): Promise<void> {
  const antiRotIssues = [
    ...(await checkExemplarsIntegrity(targetRoot)),
    ...(await checkSunsetDates(targetRoot)),
    ...(await checkHarnessVersionDrift(targetRoot, version)),
  ];
  reportSection(
    "Anti-context-rot, sunset dates & version drift",
    "EXEMPLARS valid, 0 expired exceptions/flags, pins aligned",
    antiRotIssues,
    failures,
  );
  const freshnessWarnings = await checkMemoryFreshness(targetRoot);
  if (freshnessWarnings.length > 0) {
    console.log(
      `  [WARN] Memory freshness & archive advisories (${freshnessWarnings.length} item(s))`,
    );
    for (const warn of freshnessWarnings) console.log(`         - ${warn}`);
  }
  if (await pathExists(join(targetRoot, "docs/wiki"))) {
    const wiki = await checkWikiIntegrity(targetRoot);
    reportSection(
      "Domain wiki integrity (L3)",
      `${wiki.checkedLinks} link(s) and ${wiki.scannedFiles} file(s) scanned, 0 secrets`,
      wiki.issues,
      failures,
    );
  }
}

async function runCoreIntegrityChecks(
  targetRoot: string,
  level: InstallLevel,
  changedSet: Set<string> | undefined,
  failures: string[],
): Promise<void> {
  const fileSet = getFilesForLevel(level);
  if (!changedSet) {
    reportSection(
      "Required files",
      `${fileSet.governance.length} governance + ${fileSet.project.length} project/memory anchors`,
      await checkRequiredFiles(targetRoot, level),
      failures,
    );
  }
  reportSection(
    "Governance SHA-256 integrity",
    "manifest.lock.json checksums verified",
    await verifyGovernanceIntegrity(targetRoot, changedSet),
    failures,
  );
  const fm = await checkFrontmatterIntegrity(targetRoot, level, changedSet);
  reportSection(
    "Frontmatter path integrity",
    `${fm.verified} static references verified across ${fm.audited} files`,
    fm.issues,
    failures,
  );
  if (!changedSet) {
    const budgets = await checkTokenBudgets(targetRoot);
    reportSection(
      "Token & line budgets",
      `cold-start ~${budgets.coldStartTokens}/${COLD_START_MAX_TOKENS} tokens`,
      budgets.issues,
      failures,
    );
    reportSection(
      ".gitignore policy",
      ".agents/, docs/raw/private/, .env ignored; .harness/ tracked",
      await checkGitignorePolicy(targetRoot),
      failures,
    );
    reportSection(
      "Self-learning inbox (lessons)",
      "valid JSON/JSONL schema",
      await checkLessonsInbox(targetRoot),
      failures,
    );
  }
}

export async function runCheck(
  targetRoot: string,
  version: string,
  options: CheckOptions,
): Promise<number> {
  const meta = await readAgentStateMeta(targetRoot);
  const level = meta.installLevel;
  const changedList = options.changed
    ? await readGitChangedAndUntrackedFiles(targetRoot)
    : undefined;
  const changedSet = changedList ? new Set(changedList) : undefined;
  console.log(`Checking dev-harness v${version} (${level}) integrity in ${targetRoot}\n`);
  const failures: string[] = [];

  await runCoreIntegrityChecks(targetRoot, level, changedSet, failures);
  if (!changedSet) await runMemoryAndWikiChecks(targetRoot, version, failures);
  if (options.licenses) {
    const lic = await checkTransitiveLicenses(targetRoot);
    reportSection(
      "Transitive OSS license policy",
      `${lic.scanned} package(s) compliant`,
      lic.issues,
      failures,
    );
  }

  const hasModules =
    (await pathExists(join(targetRoot, "modules"))) ||
    (await pathExists(join(targetRoot, "internal/modules")));
  if (options.arch || hasModules || options.snapshotDebt) {
    await runArchSection({
      targetRoot,
      level,
      multitenancy: meta.multitenancy,
      options,
      changedList,
      failures,
    });
  }

  if (failures.length > 0) {
    console.error(`\nResult: FAIL (${failures.length} issue(s) detected).`);
    return 1;
  }
  console.log("\nResult: PASS (all harness checks green).");
  return 0;
}
