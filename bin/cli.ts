#!/usr/bin/env bun

import { resolve } from "node:path";
import { runCheck } from "./lib/check.ts";
import { runDoctor } from "./lib/doctor.ts";
import { runInstall, runUpdate } from "./lib/fs-ops.ts";
import { runLearn } from "./lib/learn.ts";
import { parseIdeList, runUninstall } from "./lib/lifecycle.ts";
import { type InstallLevel, readManifest } from "./lib/manifest.ts";
import { runMap } from "./lib/map.ts";
import { runScaffoldGate2B } from "./lib/scaffold.ts";
import { runGenerateSbom } from "./lib/supply-chain.ts";
import { runVerifyDiff } from "./lib/verify-diff.ts";

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  install [--level l1|full] [--ides claude,gemini,copilot|all|none]   Install governance, lockfile & IDE shims
  update [--local] [--ref <tag|sha>] [--dry-run] [--ides ...]         Refresh governance, backup customizations, migrate & prune orphans
  uninstall [dir] [--dry-run] [--include-memory]                      Remove tracked harness files safely via manifest.lock.json
  check [dir] [--arch] [--strict] [--changed] [--snapshot-debt] [--licenses]  Validate SHA-256 integrity, arch, AST & OSS licenses
  sbom [dir] [--out <path>]                                           Generate offline CycloneDX 1.5 SBOM JSON
  map [dir] [--wiki] [--harness] [--self] [--scope <slug>]            Generate .agents/repo_map.md & L3 .agents/harness_map.md jump index
  doctor [dir] [--strict]                                             Zero-token environment preflight (Bun, git, linter, ast-grep)
  learn [dir] [--prune]                                               Analyze lessons & archive promoted lessons
  scaffold --gate2b [dir] [--level ts|go] [--force]                   Generate Day-0 L2 (TS) or L3 (Go) foundations (logger, errors, resilience, shutdown)
  verify-diff [dir] --agent <ID> [--modules a,b] [--approved-escalation <TICKET> --reason "..."]  Enforce scope, SQL & audit escalations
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

function parseScaffoldLevel(raw: string | undefined): "ts" | "go" {
  if (!raw) return "ts";
  const lower = raw.toLowerCase();
  if (lower === "go" || lower === "l3") return "go";
  if (lower === "ts" || lower === "l2" || lower === "full") return "ts";
  throw new Error(`Invalid scaffold --level '${raw}'. Expected ts, l2, go, or l3.`);
}

function parseModulesFlag(args: string[]): string[] | undefined {
  const raw = getFlagValue(args, "--modules") ?? getFlagValue(args, "--module");
  if (!raw) return undefined;
  return raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
}

function resolveTargetDir(args: string[], command: string): string {
  const valueFlags = new Set([
    "--ref",
    "--agent",
    "--files",
    "--module",
    "--modules",
    "--level",
    "--ides",
    "--out",
    "--scope",
    "--approved-escalation",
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
  const agent = getFlagValue(args, "--agent");
  if (!agent) {
    console.error("Error: verify-diff requires --agent <SA_BUILDER|SA3_DESIGN|SA_QA|...>");
    return 1;
  }
  const hasEscalationFlag = args.includes("--approved-escalation");
  const escalationTicket = hasEscalationFlag
    ? (getFlagValue(args, "--approved-escalation") ?? "")
    : undefined;
  const filesRaw = getFlagValue(args, "--files");
  return runVerifyDiff(resolveTargetDir(args, "verify-diff"), {
    agent,
    modules: parseModulesFlag(args),
    files: filesRaw ? filesRaw.split(",").filter((f) => f.length > 0) : undefined,
    approvedEscalation: escalationTicket,
    reason: getFlagValue(args, "--reason"),
  });
}

async function dispatchLifecycle(
  command: string,
  args: string[],
  version: string,
  repoUrl: string,
): Promise<number | null> {
  const target = resolveTargetDir(args, command);
  const idesFlag = getFlagValue(args, "--ides");
  if (command === "install") {
    await runInstall(target, version, {
      level: parseLevel(getFlagValue(args, "--level")),
      ides: idesFlag !== undefined ? parseIdeList(idesFlag) : undefined,
    });
    return 0;
  }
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
      return runDoctor(target, version, { strict: args.includes("--strict") });
    case "learn":
      return runLearn(target, { prune: args.includes("--prune") });
    case "scaffold":
      if (!args.includes("--gate2b")) {
        console.error("Error: scaffold currently supports `--gate2b`");
        return 1;
      }
      return runScaffoldGate2B(target, {
        force: args.includes("--force"),
        level: parseScaffoldLevel(getFlagValue(args, "--level")),
      });
    case "verify-diff":
      return dispatchVerifyDiff(args);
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
