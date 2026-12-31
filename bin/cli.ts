#!/usr/bin/env bun

import { resolve } from "node:path";
import { runCheck } from "./lib/check.ts";
import { runCiWatch } from "./lib/ci-watch.ts";
import { runDoctor } from "./lib/doctor.ts";
import type { DatabaseEngine } from "./lib/frontmatter.ts";
import { pathExists, runInstall, runUpdate } from "./lib/fs-ops.ts";
import { runIdes } from "./lib/ides.ts";
import { runKickoff } from "./lib/kickoff.ts";
import { runLearn } from "./lib/learn.ts";
import { parseIdeList, runUninstall } from "./lib/lifecycle.ts";
import { type InstallLevel, readManifest } from "./lib/manifest.ts";
import { runMap } from "./lib/map.ts";
import { runScaffoldBackup, runScaffoldCutover, runScaffoldGate2B } from "./lib/scaffold.ts";
import type { CloudProvider } from "./lib/scaffold-cutover.ts";
import { runSkillAudit, type SkillApprovalStatus } from "./lib/skill-audit.ts";
import { runGenerateSbom } from "./lib/supply-chain.ts";
import { runVerifyDiff } from "./lib/verify-diff.ts";
import {
  isInteractiveTerminal,
  parseCodeownerChoice,
  promptInstallWizard,
  type SelectedStackLevel,
} from "./lib/wizard.ts";

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Quick Start (1 command — latest version, interactive wizard):
  bunx github:alan-vidal/dev-harness init

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  init / install [dir] [--level l1|l2|l3|full] [--db <engine>] [--ides ...] [--codeowner @org/team] [--yes]  Interactive setup
  ides [dir] [claude,gemini,copilot,cursor,windsurf|all|none]         Add, switch, or remove IDE shims anytime after install (interactive in TTY)
  update [--local] [--ref <tag|sha>] [--dry-run] [--ides ...]         Refresh governance, backup customizations, migrate & prune orphans
  uninstall [dir] [--dry-run] [--include-memory]                      Remove tracked harness files safely via manifest.lock.json
  check [dir] [--arch] [--strict] [--changed] [--snapshot-debt] [--licenses] [--db-policy] [--prod]  Validate SHA-256, arch, AST, licenses & DB policy
  sbom [dir] [--out <path>]                                           Generate offline CycloneDX 1.5 SBOM JSON
  map [dir] [--wiki] [--harness] [--self] [--scope <slug>]            Generate .agents/repo_map.md & L3 .agents/harness_map.md jump index
  doctor [dir] [--strict] [--offline]                                 Zero-token environment preflight (Bun, git, linter, ast-grep)
  skill-audit [dir] [--path <path>] [--approve <slug>] [--status approved|adapted|quarantined]  Audit external skills & manage SHA-256 adapters
  learn [dir] [--prune]                                               Analyze lessons & archive promoted lessons
  scaffold --gate2b [dir] [--level l1|ts|go] [--force]                Generate Day-0 L2 (TS), L3 (Go) or L1 foundations
  scaffold --visual-audit [dir] [--force]                             Generate scripts/visual-audit.ts (Playwright + axe-core + CWV) for any level
  scaffold --backup [dir] [--force]                                   Generate backup verifier, DR drill workflow & prod-readiness ledger
  scaffold --cutover [dir] [--provider aws|gcp|generic] [--force]     Generate GitHub protection script, escalation workflow, cloud verifier & runbook
  kickoff [dir] [--level l1|l2|l3] [--write] [--force]                Print or regenerate level-specific .harness/kickoff/KICKOFF.md prompt
  verify-diff [dir] (--agent <ID> | --pr-gate) [--base <ref>] [--modules a,b] [--approved-escalation <scope>:<TICKET>] [--escalation-scope <s1,s2>] [--reason "..."]  Scopes: sensitive,sql,deps,hooks,harness,public-route,all
  ci-watch [dir] [--workflow <name>] [--run-id <id>] [--branch <name>] [--wait] [--no-lesson]  Watch CI run, sanitize feedback & record lesson
  --version, -v                                                       Show CLI version
  --help, -h                                                          Show this help message
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  return val && !val.startsWith("-") ? val : undefined;
}

function parseLevel(raw: string | undefined): InstallLevel | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === "l1") return "l1";
  if (lower === "l2" || lower === "l3" || lower === "full") return "full";
  throw new Error(`Invalid --level '${raw}'. Expected l1, l2, l3, or full.`);
}

function parseDatabaseEngineFlag(raw: string | undefined): DatabaseEngine | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (
    lower === "postgresql" ||
    lower === "mysql" ||
    lower === "sqlite" ||
    lower === "mongodb" ||
    lower === "none"
  ) {
    return lower;
  }
  throw new Error(`Invalid --db '${raw}'. Expected postgresql, mysql, sqlite, mongodb, or none.`);
}

function parseStackLevelHint(raw: string | undefined): SelectedStackLevel | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === "l1") return "L1";
  if (lower === "l2") return "L2";
  if (lower === "l3") return "L3";
  return undefined;
}

function parseScaffoldLevel(raw: string | undefined): "ts" | "go" | "l1" {
  if (!raw) return "ts";
  const lower = raw.toLowerCase();
  if (lower === "l1" || lower === "astro") return "l1";
  if (lower === "go" || lower === "l3") return "go";
  if (lower === "ts" || lower === "l2" || lower === "full") return "ts";
  throw new Error(`Invalid scaffold --level '${raw}'. Expected l1, ts, l2, go, or l3.`);
}

function parseSkillStatus(raw: string | undefined): SkillApprovalStatus | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === "approved" || lower === "adapted" || lower === "quarantined") return lower;
  throw new Error(`Invalid --status '${raw}'. Expected approved, adapted, or quarantined.`);
}

function parseModulesFlag(args: string[]): string[] | undefined {
  const raw = getFlagValue(args, "--modules") ?? getFlagValue(args, "--module");
  if (!raw) return undefined;
  return raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
}

function parseCloudProvider(raw: string | undefined): CloudProvider {
  if (!raw) return "generic";
  const lower = raw.toLowerCase();
  if (lower === "aws" || lower === "gcp" || lower === "generic") return lower;
  throw new Error(`Invalid --provider '${raw}'. Expected aws, gcp, or generic.`);
}

function resolveTargetDir(args: string[], command: string): string {
  const valueFlags = new Set([
    "--ref",
    "--base",
    "--workflow",
    "--run-id",
    "--branch",
    "--agent",
    "--files",
    "--module",
    "--modules",
    "--level",
    "--db",
    "--ides",
    "--codeowner",
    "--provider",
    "--set",
    "--path",
    "--approve",
    "--status",
    "--out",
    "--scope",
    "--approved-escalation",
    "--escalation-scope",
    "--reason",
  ]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === command) continue;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (!arg.startsWith("-")) return resolve(process.cwd(), arg);
  }
  return process.cwd();
}

async function dispatchVerifyDiff(args: string[]): Promise<number> {
  const prGate = args.includes("--pr-gate");
  const agent = getFlagValue(args, "--agent");
  if (!prGate && !agent) {
    console.error(
      "Error: verify-diff requires --agent <SA_BUILDER|SA3_DESIGN|SA_QA|...> or --pr-gate",
    );
    return 1;
  }
  const hasEscalationFlag = args.includes("--approved-escalation");
  const escalationTicket = hasEscalationFlag
    ? (getFlagValue(args, "--approved-escalation") ?? "")
    : undefined;
  const scopesRaw = getFlagValue(args, "--escalation-scope");
  const filesRaw = getFlagValue(args, "--files");
  if (filesRaw !== undefined && process.env.CI === "true") {
    console.error("verify-diff FAIL: --files override is forbidden when CI=true");
    return 1;
  }
  return runVerifyDiff(resolveTargetDir(args, "verify-diff"), {
    agent,
    prGate,
    baseRef: getFlagValue(args, "--base"),
    modules: parseModulesFlag(args),
    files: filesRaw ? filesRaw.split(",").filter((f) => f.length > 0) : undefined,
    approvedEscalation: escalationTicket,
    escalationScopes: scopesRaw
      ? scopesRaw
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : undefined,
    reason: getFlagValue(args, "--reason"),
  });
}

async function dispatchInstallOrInit(
  command: "init" | "install",
  args: string[],
  version: string,
): Promise<number> {
  const target = resolveTargetDir(args, command);
  const rawLevel = getFlagValue(args, "--level");
  const databaseEngine = parseDatabaseEngineFlag(getFlagValue(args, "--db"));
  const idesFlag = getFlagValue(args, "--ides");
  const codeownerFlag = parseCodeownerChoice(getFlagValue(args, "--codeowner") ?? "");
  const nonInteractive =
    args.includes("--yes") ||
    args.includes("-y") ||
    rawLevel !== undefined ||
    databaseEngine !== undefined ||
    idesFlag !== undefined ||
    codeownerFlag !== undefined ||
    !isInteractiveTerminal();

  let level = parseLevel(rawLevel);
  let stackLevel = parseStackLevelHint(rawLevel);
  let ides = idesFlag !== undefined ? parseIdeList(idesFlag) : undefined;
  let codeowner = codeownerFlag;
  let runScaffold = args.includes("--scaffold");

  if (!nonInteractive) {
    const wizard = await promptInstallWizard();
    level = wizard.installLevel;
    stackLevel = wizard.stackLevel;
    ides = wizard.ides;
    codeowner = wizard.codeowner;
    runScaffold = wizard.runScaffold;
  }

  await runInstall(target, version, { level, stackLevel, databaseEngine, ides, codeowner });
  if (runScaffold) {
    console.log("");
    await runScaffoldGate2B(target, { level: stackLevel === "L3" ? "go" : "ts" });
  }
  if (command === "init" || !nonInteractive) {
    console.log("");
    await runMap(target);
    console.log("");
    await runDoctor(target, version, { strict: false });
  }
  return 0;
}

async function dispatchIdes(args: string[]): Promise<number> {
  const explicit = getFlagValue(args, "--set") ?? getFlagValue(args, "--ides");
  if (explicit !== undefined) {
    return runIdes(resolveTargetDir(args, "ides"), { selection: explicit });
  }
  const positionals = args.slice(1).filter((a) => !a.startsWith("-"));
  if (positionals.length >= 2) {
    return runIdes(resolve(process.cwd(), positionals[0] ?? "."), { selection: positionals[1] });
  }
  const first = positionals[0];
  if (!first) return runIdes(process.cwd());
  const maybeDir = resolve(process.cwd(), first);
  if (await pathExists(maybeDir)) return runIdes(maybeDir);
  return runIdes(process.cwd(), { selection: first });
}

async function dispatchLifecycle(
  command: string,
  args: string[],
  version: string,
  repoUrl: string,
): Promise<number | null> {
  if (command === "init" || command === "install") {
    return dispatchInstallOrInit(command, args, version);
  }
  if (command === "ides") return dispatchIdes(args);
  const target = resolveTargetDir(args, command);
  const idesFlag = getFlagValue(args, "--ides");
  if (command === "update") {
    await runUpdate(target, version, repoUrl, {
      forceLocal: args.includes("--local"),
      ref: getFlagValue(args, "--ref"),
      level: parseLevel(getFlagValue(args, "--level")),
      ides: idesFlag !== undefined ? parseIdeList(idesFlag) : undefined,
      dryRun: args.includes("--dry-run"),
    });
    return 0;
  }
  if (command === "uninstall") {
    return runUninstall(target, {
      dryRun: args.includes("--dry-run"),
      includeMemory: args.includes("--include-memory"),
    });
  }
  return null;
}

async function dispatch(
  command: string,
  args: string[],
  version: string,
  repoUrl: string,
): Promise<number> {
  const lifecycleExit = await dispatchLifecycle(command, args, version, repoUrl);
  if (lifecycleExit !== null) return lifecycleExit;
  const target = resolveTargetDir(args, command);
  switch (command) {
    case "check":
      return runCheck(target, version, {
        arch: args.includes("--arch"),
        strict: args.includes("--strict"),
        changed: args.includes("--changed"),
        snapshotDebt: args.includes("--snapshot-debt"),
        licenses: args.includes("--licenses"),
        dbPolicy: args.includes("--db-policy"),
        prod: args.includes("--prod"),
      });
    case "sbom":
      return runGenerateSbom(target, { outPath: getFlagValue(args, "--out") });
    case "map":
      return runMap(target, {
        wiki: args.includes("--wiki"),
        harnessOnly: args.includes("--harness"),
        selfMode: args.includes("--self"),
        scope: getFlagValue(args, "--scope"),
      });
    case "doctor":
      return runDoctor(target, version, {
        strict: args.includes("--strict"),
        offline: args.includes("--offline"),
      });
    case "skill-audit":
      return runSkillAudit(target, {
        targetPath: getFlagValue(args, "--path"),
        approveSlug: getFlagValue(args, "--approve"),
        status: parseSkillStatus(getFlagValue(args, "--status")),
      });
    case "learn":
      return runLearn(target, { prune: args.includes("--prune") });
    case "scaffold": {
      if (args.includes("--backup")) {
        return runScaffoldBackup(target, { force: args.includes("--force") });
      }
      if (args.includes("--cutover")) {
        return runScaffoldCutover(target, {
          force: args.includes("--force"),
          provider: parseCloudProvider(getFlagValue(args, "--provider")),
        });
      }
      const visualAuditOnly = args.includes("--visual-audit");
      if (!args.includes("--gate2b") && !visualAuditOnly) {
        console.error(
          "Error: scaffold supports `--gate2b`, `--visual-audit`, `--backup`, or `--cutover`",
        );
        return 1;
      }
      return runScaffoldGate2B(target, {
        force: args.includes("--force"),
        level: parseScaffoldLevel(getFlagValue(args, "--level")),
        visualAuditOnly,
      });
    }
    case "kickoff":
      return runKickoff(target, {
        level: parseStackLevelHint(getFlagValue(args, "--level")),
        write: args.includes("--write"),
        force: args.includes("--force"),
      });
    case "verify-diff":
      return dispatchVerifyDiff(args);
    case "ci-watch":
      return runCiWatch(resolveTargetDir(args, "ci-watch"), {
        workflow: getFlagValue(args, "--workflow"),
        runId: getFlagValue(args, "--run-id"),
        branch: getFlagValue(args, "--branch"),
        wait: args.includes("--wait"),
        recordLesson: !args.includes("--no-lesson"),
      });
    default:
      console.error(`Unknown command: ${command}\n`);
      printHelp(version);
      return 1;
  }
}

async function main(): Promise<void> {
  if (typeof Bun === "undefined") {
    console.error("Error: dev-harness requires the Bun runtime.");
    process.exit(1);
  }
  const { version, repoUrl } = await readManifest();
  const args = Bun.argv.slice(2);
  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp(version);
    return;
  }
  if (command === "--version" || command === "-v") {
    console.log(`dev-harness v${version}`);
    return;
  }
  process.exit(await dispatch(command, args, version, repoUrl));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exit(1);
});
