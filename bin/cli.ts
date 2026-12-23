#!/usr/bin/env bun

import { resolve } from "node:path";
import { runCheck } from "./lib/check.ts";
import { runDoctor } from "./lib/doctor.ts";
import { runInstall, runUpdate } from "./lib/fs-ops.ts";
import { runLearn } from "./lib/learn.ts";
import { readManifest } from "./lib/manifest.ts";
import { runMap } from "./lib/map.ts";
import { runVerifyDiff } from "./lib/verify-diff.ts";

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  install                          Install governance engine, root anchors, hooks/CI, and ast-grep rules
  update [--local] [--ref <ref>]   Refresh governance files from latest SemVer tag or pinned --ref <tag|sha>
  check [dir] [--arch] [--strict]  Validate integrity, budgets, .gitignore, lessons, and architecture/AST
  map [dir]                        Generate compact .agents/repo_map.md (module facades, routes, DAG)
  doctor [dir] [--strict]          Zero-token environment preflight (Bun, git, Biome, ast-grep, .env parity)
  learn [dir]                      Analyze .harness/memory/lessons.jsonl for promotion candidates
  verify-diff [dir] --agent <ID>   Enforce sub-agent write_permissions & block destructive SQL/auth edits
  --version, -v                    Show CLI version
  --help, -h                       Show this help message
`);
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  return val && !val.startsWith("-") ? val : undefined;
}

function resolveTargetDir(args: string[], command: string): string {
  const valueFlags = new Set(["--ref", "--agent", "--files"]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === command) continue;
    if (valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (!arg.startsWith("-")) {
      return resolve(process.cwd(), arg);
    }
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
      await runInstall(process.cwd(), version);
      return 0;
    case "update":
      await runUpdate(process.cwd(), version, repoUrl, {
        forceLocal: args.includes("--local"),
        ref: getFlagValue(args, "--ref"),
      });
      return 0;
    case "check":
      return runCheck(resolveTargetDir(args, "check"), version, {
        arch: args.includes("--arch"),
        strict: args.includes("--strict"),
      });
    case "map":
      return runMap(resolveTargetDir(args, "map"));
    case "doctor":
      return runDoctor(resolveTargetDir(args, "doctor"), version, {
        strict: args.includes("--strict"),
      });
    case "learn":
      return runLearn(resolveTargetDir(args, "learn"));
    case "verify-diff": {
      const agent = getFlagValue(args, "--agent");
      if (!agent) {
        console.error("Error: verify-diff requires --agent <SA_BUILDER|SA3_DESIGN|SA_QA|...>");
        return 1;
      }
      const filesRaw = getFlagValue(args, "--files");
      return runVerifyDiff(resolveTargetDir(args, "verify-diff"), {
        agent,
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
