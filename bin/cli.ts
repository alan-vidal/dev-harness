#!/usr/bin/env bun

import { resolve } from "node:path";
import { runCheck } from "./lib/check.ts";
import { runDoctor } from "./lib/doctor.ts";
import { runInstall, runUpdate } from "./lib/fs-ops.ts";
import { runLearn } from "./lib/learn.ts";
import { type InstallLevel, readManifest } from "./lib/manifest.ts";
import { runMap } from "./lib/map.ts";
import { runScaffoldGate2B } from "./lib/scaffold.ts";
import { runVerifyDiff } from "./lib/verify-diff.ts";

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  install [--level l1|full]              Install governance engine (lightweight l1 or full L2/L3)
  update [--local] [--ref <tag|sha>]     Refresh governance files, sync hook/CI pins & prune deprecated rules
  check [dir] [--arch] [--strict] [--changed] [--snapshot-debt]  Validate integrity, anti-rot, ratchet & AST
  map [dir]                              Generate compact .agents/repo_map.md (facades, routes, DAG)
  doctor [dir] [--strict]                Zero-token environment preflight (Bun, git, linter, ast-grep)
  learn [dir] [--prune]                  Analyze lessons.jsonl & archive promoted lessons
  scaffold --gate2b [dir] [--force]      Generate Day-0 L2 foundations (ALS logger, Error.cause, flags, audit SQL)
  verify-diff [dir] --agent <ID> [--modules a,b] [--approved-escalation]  Enforce scope & zero-downtime SQL
  --version, -v                          Show CLI version
  --help, -h                             Show this help message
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

function parseModulesFlag(args: string[]): string[] | undefined {
  const multi = getFlagValue(args, "--modules");
  const single = getFlagValue(args, "--module");
  const raw = multi ?? single;
  if (!raw) return undefined;
  return raw
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m.length > 0);
}

function resolveTargetDir(args: string[], command: string): string {
  const valueFlags = new Set(["--ref", "--agent", "--files", "--module", "--modules", "--level"]);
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

async function dispatch(
  command: string,
  args: string[],
  version: string,
  repoUrl: string,
): Promise<number> {
  switch (command) {
    case "install":
      await runInstall(resolveTargetDir(args, "install"), version, {
        level: parseLevel(getFlagValue(args, "--level")),
      });
      return 0;
    case "update":
      await runUpdate(resolveTargetDir(args, "update"), version, repoUrl, {
        forceLocal: args.includes("--local"),
        ref: getFlagValue(args, "--ref"),
        level: parseLevel(getFlagValue(args, "--level")),
      });
      return 0;
    case "check":
      return runCheck(resolveTargetDir(args, "check"), version, {
        arch: args.includes("--arch"),
        strict: args.includes("--strict"),
        changed: args.includes("--changed"),
        snapshotDebt: args.includes("--snapshot-debt"),
      });
    case "map":
      return runMap(resolveTargetDir(args, "map"));
    case "doctor":
      return runDoctor(resolveTargetDir(args, "doctor"), version, {
        strict: args.includes("--strict"),
      });
    case "learn":
      return runLearn(resolveTargetDir(args, "learn"), { prune: args.includes("--prune") });
    case "scaffold":
      if (!args.includes("--gate2b")) {
        console.error("Error: scaffold currently supports `--gate2b`");
        return 1;
      }
      return runScaffoldGate2B(resolveTargetDir(args, "scaffold"), {
        force: args.includes("--force"),
      });
    case "verify-diff": {
      const agent = getFlagValue(args, "--agent");
      if (!agent) {
        console.error("Error: verify-diff requires --agent <SA_BUILDER|SA3_DESIGN|SA_QA|...>");
        return 1;
      }
      const filesRaw = getFlagValue(args, "--files");
      return runVerifyDiff(resolveTargetDir(args, "verify-diff"), {
        agent,
        modules: parseModulesFlag(args),
        files: filesRaw ? filesRaw.split(",").filter((f) => f.length > 0) : undefined,
        approvedEscalation: args.includes("--approved-escalation"),
      });
    }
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
