import { join } from "node:path";
import { checkArchitectureBoundaries } from "./arch-scan.ts";
import { type AstGrepResult, runAstGrepScan } from "./ast-grep.ts";
import {
  checkFrontmatterIntegrity,
  checkGitignorePolicy,
  checkLessonsInbox,
  checkRequiredFiles,
  checkTokenBudgets,
  checkWikiIntegrity,
} from "./check-integrity.ts";
import { runDbPolicyScan } from "./db-policy.ts";
import {
  checkExemplarsIntegrity,
  checkHarnessVersionDrift,
  checkMemoryFreshness,
  checkSunsetDates,
  evaluateDebtRatchet,
} from "./debt.ts";
import { type DatabaseEngine, readAgentStateMeta } from "./frontmatter.ts";
import { pathExists } from "./fs-ops.ts";
import { verifyGovernanceIntegrity } from "./lifecycle.ts";
import { COLD_START_MAX_TOKENS, getFilesForLevel, type InstallLevel } from "./manifest.ts";
import { checkGate2BFoundations, checkGoGate2BFoundations } from "./scan-sql-secrets.ts";
import { auditInstalledSkills } from "./skill-audit.ts";
import { checkTransitiveLicenses } from "./supply-chain.ts";
import { readGitChangedAndUntrackedFiles } from "./verify-diff.ts";

export interface CheckOptions {
  arch: boolean;
  strict?: boolean;
  changed?: boolean;
  snapshotDebt?: boolean;
  licenses?: boolean;
  dbPolicy?: boolean;
  prod?: boolean;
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

function reportAstGrepResult(
  sgResult: AstGrepResult,
  ratchetActive: boolean,
  failures: string[],
): void {
  if (sgResult.status === "pass") {
    console.log("  [PASS] ast-grep YAML rules (.harness/sgconfig.yml)");
  } else if (sgResult.status === "fail") {
    if (ratchetActive && !sgResult.missingBinary) {
      const count = sgResult.issueCount ?? sgResult.issues.length;
      console.log(
        `  [WARN] ast-grep YAML rules (${count} baseline finding(s) tracked by debt-budget.json)`,
      );
      return;
    }
    reportSection("ast-grep YAML rules", "", sgResult.issues, failures);
  } else {
    console.log(`  [WARN] ast-grep YAML rules skipped (${sgResult.reason})`);
  }
}

async function reportBoundariesOrRatchet(params: {
  ratchetActive: boolean;
  changed: boolean;
  arch: { issues: string[]; scannedFiles: number };
  ratchet: { issues: string[]; message: string | null };
  failures: string[];
}): Promise<void> {
  const { ratchetActive, changed, arch, ratchet, failures } = params;
  if (ratchetActive) {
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
  stackLevel: "L1" | "L2" | "L3" | "uninitialized";
  databaseEngine: DatabaseEngine;
  multitenancy: boolean;
  i18nEnabled: boolean;
  options: CheckOptions;
  changedList?: string[];
  failures: string[];
}): Promise<void> {
  const {
    targetRoot,
    level,
    stackLevel,
    databaseEngine,
    multitenancy,
    i18nEnabled,
    options,
    changedList,
    failures,
  } = params;
  const changed = Boolean(options.changed);
  const arch = await checkArchitectureBoundaries(targetRoot, {
    changedFiles: changedList ? new Set(changedList) : undefined,
    multitenancy,
    i18nEnabled,
    databaseEngine,
  });
  const archDebtCount = Math.max(0, arch.issues.length - arch.securityIssues.length);
  const gate2bWarnings: string[] = [];
  if (level === "full" && (await Bun.file(join(targetRoot, "src/hooks.server.ts")).exists())) {
    gate2bWarnings.push(...(await checkGate2BFoundations(targetRoot)));
  }
  if (level === "full" && stackLevel === "L3" && (await pathExists(join(targetRoot, "internal")))) {
    gate2bWarnings.push(...(await checkGoGate2BFoundations(targetRoot)));
  }
  const allWarnings = [...arch.warnings, ...gate2bWarnings];
  const sgResult = await runAstGrepScan(targetRoot, {
    strict: Boolean(options.strict),
    changedFiles: changedList,
  });
  const astGrepIssues =
    sgResult.status === "fail" && !sgResult.missingBinary
      ? (sgResult.issueCount ?? sgResult.issues.length)
      : 0;
  const ratchet = await evaluateDebtRatchet(
    targetRoot,
    { archIssues: archDebtCount, softWarnings: allWarnings.length, astGrepIssues },
    { snapshotDebt: Boolean(options.snapshotDebt) },
  );
  const hasBudgetFile = await Bun.file(join(targetRoot, ".harness/debt-budget.json")).exists();
  const ratchetActive = hasBudgetFile && !changed;
  if (arch.securityIssues.length > 0) {
    reportSection(
      "Security & schema blockers (never ratcheted)",
      "0 critical blockers",
      arch.securityIssues,
      failures,
    );
  }
  await reportBoundariesOrRatchet({
    ratchetActive,
    changed,
    arch: {
      issues: arch.issues.filter((i) => !arch.securityIssues.includes(i)),
      scannedFiles: arch.scannedFiles,
    },
    ratchet,
    failures,
  });

  if (allWarnings.length > 0) {
    console.log(
      `  [WARN] Soft architecture, Gate 2B & caching warnings (${allWarnings.length} item(s))`,
    );
    for (const warn of allWarnings) console.log(`         - ${warn}`);
  }
  reportAstGrepResult(sgResult, ratchetActive, failures);
}

async function runMemoryAndWikiChecks(
  targetRoot: string,
  version: string,
  strict: boolean,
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
  if (await pathExists(join(targetRoot, ".agents/skills"))) {
    const skillAudit = await auditInstalledSkills(targetRoot, { strict });
    if (skillAudit.skills.length > 0) {
      reportSection(
        "Installed skills security gate (.agents/skills/)",
        `${skillAudit.skills.length} skill(s) scanned, 0 critical security blockers`,
        skillAudit.blockers,
        failures,
      );
      if (skillAudit.warnings.length > 0) {
        console.log(
          `  [WARN] Installed skill admission & friction advisories (${skillAudit.warnings.length} item(s))`,
        );
        for (const warn of skillAudit.warnings) console.log(`         - ${warn}`);
      }
    }
  }
}

async function runCoreIntegrityChecks(
  targetRoot: string,
  level: InstallLevel,
  databaseEngine: DatabaseEngine,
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
      ".agents/, docs/raw/private/, .env, backup files ignored; .harness/ tracked",
      await checkGitignorePolicy(targetRoot, databaseEngine),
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

async function runDbPolicySection(
  targetRoot: string,
  databaseEngine: DatabaseEngine,
  options: CheckOptions,
  failures: string[],
): Promise<void> {
  const res = await runDbPolicyScan(targetRoot, databaseEngine, { prod: Boolean(options.prod) });
  if (res.skipped) {
    console.log("  [PASS] Database backup & security policy (database_engine=none; skipped)");
    return;
  }
  reportSection(
    `Database policy Layer A (${res.engine})`,
    `${res.scannedConfigs} config/IaC file(s) inspected`,
    res.issues,
    failures,
  );
  if (res.warnings.length > 0) {
    console.log(`  [WARN] Database policy advisories (${res.warnings.length} item(s))`);
    for (const w of res.warnings) console.log(`         - ${w}`);
  }
  if (options.prod) {
    reportSection(
      `Production readiness attestation Layer B (${res.engine})`,
      "prod-readiness.json verified & fresh (<=90d)",
      res.prodAttestationIssues,
      failures,
    );
  } else {
    for (const notice of res.prodOnlyNotices) console.log(`  [INFO] ${notice}`);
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

  await runCoreIntegrityChecks(targetRoot, level, meta.databaseEngine, changedSet, failures);
  if (!changedSet) {
    await runMemoryAndWikiChecks(targetRoot, version, Boolean(options.strict), failures);
  }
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
      stackLevel: meta.stackLevel,
      databaseEngine: meta.databaseEngine,
      multitenancy: meta.multitenancy,
      i18nEnabled: meta.i18nEnabled,
      options,
      changedList,
      failures,
    });
  }
  if (options.dbPolicy || options.prod) {
    await runDbPolicySection(targetRoot, meta.databaseEngine, options, failures);
  }

  if (failures.length > 0) {
    console.error(`\nResult: FAIL (${failures.length} issue(s) detected).`);
    return 1;
  }
  console.log("\nResult: PASS (all harness checks green).");
  return 0;
}
