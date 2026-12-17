#!/usr/bin/env bun

import { resolve } from "node:path";
import { runCheck } from "./lib/check.ts";
import { runDoctor } from "./lib/doctor.ts";
import { runInstall, runUpdate } from "./lib/fs-ops.ts";
import { runLearn } from "./lib/learn.ts";
import { readManifest } from "./lib/manifest.ts";
import { runMap } from "./lib/map.ts";

function printHelp(version: string): void {
  console.log(`dev-harness v${version} (Bun-exclusive CLI)

Usage:
  bunx github:alan-vidal/dev-harness <command> [options]

Commands:
  install                Install governance engine, root anchors, memory hierarchy, and ast-grep rules
  update [--local]       Refresh governance files & rules while preserving DESIGN.md, docs/*, AGENT_STATE.md, and .harness/memory/*
  check [dir] [--arch]   Validate integrity, YAML frontmatter, token budgets, .gitignore, and architecture boundaries
  map [dir]              Generate compact .agents/repo_map.md (module facades, routes, DAG)
  doctor [dir]           Zero-token environment preflight (Bun, git, Biome, ast-grep, Docker, .env parity)
  learn [dir]            Analyze .harness/memory/lessons.jsonl for promotion candidates and rule pruning
  --version, -v          Show CLI version
  --help, -h             Show this help message
`);
}

function resolveTargetDir(args: string[], command: string): string {
  const dirArg = args.find((arg) => arg !== command && !arg.startsWith("-"));
  return dirArg ? resolve(process.cwd(), dirArg) : process.cwd();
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
  if (command === "install") {
    await runInstall(process.cwd(), version);
    return;
  }
  if (command === "update") {
    await runUpdate(process.cwd(), version, repoUrl, args.includes("--local"));
    return;
  }
  if (command === "check") {
    const targetRoot = resolveTargetDir(args, "check");
    const exitCode = await runCheck(targetRoot, version, { arch: args.includes("--arch") });
    process.exit(exitCode);
  }
  if (command === "map") {
    process.exit(await runMap(resolveTargetDir(args, "map")));
  }
  if (command === "doctor") {
    process.exit(await runDoctor(resolveTargetDir(args, "doctor"), version));
  }
  if (command === "learn") {
    process.exit(await runLearn(resolveTargetDir(args, "learn")));
  }

  console.error(`Unknown command: ${command}\n`);
  printHelp(version);
  process.exit(1);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exit(1);
});
