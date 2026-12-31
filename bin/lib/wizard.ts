import { createInterface } from "node:readline/promises";
import { type IdeTarget, parseIdeList } from "./lifecycle.ts";
import type { InstallLevel } from "./manifest.ts";

export type AskFn = (question: string) => Promise<string>;
export type SelectedStackLevel = "L1" | "L2" | "L3";

export interface InstallWizardResult {
  installLevel: InstallLevel;
  stackLevel: SelectedStackLevel;
  ides: IdeTarget[];
  runScaffold: boolean;
  codeowner?: string;
}

const CODEOWNER_RE = /^@[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/;

export function parseCodeownerChoice(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const candidate = trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
  if (!CODEOWNER_RE.test(candidate)) {
    throw new Error(
      `Invalid --codeowner '${input}'. Expected '@user' or '@org/team' (GitHub CODEOWNERS format).`,
    );
  }
  return candidate;
}

const NUMBERED_IDES: readonly IdeTarget[] = ["claude", "gemini", "copilot", "cursor", "windsurf"];

export function isInteractiveTerminal(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function parseLevelChoice(input: string): {
  installLevel: InstallLevel;
  stackLevel: SelectedStackLevel;
} {
  const norm = input.trim().toLowerCase();
  if (norm === "1" || norm === "l1" || norm === "minimal" || norm === "astro") {
    return { installLevel: "l1", stackLevel: "L1" };
  }
  if (norm === "3" || norm === "l3" || norm === "go") {
    return { installLevel: "full", stackLevel: "L3" };
  }
  return { installLevel: "full", stackLevel: "L2" };
}

export function parseIdeChoice(input: string): IdeTarget[] {
  const norm = input.trim().toLowerCase();
  if (!norm || norm === "0" || norm === "none" || norm === "skip") return [];
  if (norm === "all" || norm === "a") return parseIdeList("all");

  const tokens = norm.split(/[,\s]+/).filter(Boolean);
  const mapped: string[] = [];
  for (const token of tokens) {
    const idx = Number.parseInt(token, 10);
    if (!Number.isNaN(idx) && idx >= 1 && idx <= NUMBERED_IDES.length) {
      const ide = NUMBERED_IDES[idx - 1];
      if (ide) mapped.push(ide);
      continue;
    }
    mapped.push(token);
  }
  return parseIdeList(mapped.join(","));
}

export function parseYesNoChoice(input: string, defaultValue: boolean): boolean {
  const norm = input.trim().toLowerCase();
  if (!norm) return defaultValue;
  if (norm === "y" || norm === "yes" || norm === "s" || norm === "si") return true;
  if (norm === "n" || norm === "no") return false;
  return defaultValue;
}

async function withPromptReader<T>(
  askFn: AskFn | undefined,
  run: (ask: AskFn) => Promise<T>,
): Promise<T> {
  if (askFn) return run(askFn);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await run((q) => rl.question(q));
  } finally {
    rl.close();
  }
}

export async function promptInstallWizard(
  options: { askFn?: AskFn } = {},
): Promise<InstallWizardResult> {
  return withPromptReader(options.askFn, async (ask) => {
    console.log("dev-harness Interactive Setup\n");
    console.log("  Stack levels:");
    console.log("    1) L1 — Static / Landing (Astro minimal, slim ~519-token cold-start)");
    console.log("    2) L2 — SaaS / Web App (SvelteKit + Bun + PostgreSQL + Drizzle) [default]");
    console.log("    3) L3 — High Concurrency / AI (Go backend + SvelteKit/Astro frontend)\n");
    const levelAns = await ask("Select stack level [1/2/3] (default 2): ");
    const { installLevel, stackLevel } = parseLevelChoice(levelAns);

    console.log("\n  AI IDE / Agent discovery files (optional — AGENTS.md always works):");
    console.log("    1) claude   (CLAUDE.md)");
    console.log("    2) gemini   (GEMINI.md)");
    console.log("    3) copilot  (.github/copilot-instructions.md)");
    console.log("    4) cursor   (.cursor/rules/dev-harness.mdc)");
    console.log("    5) windsurf (.windsurfrules)");
    console.log(
      "    Tip: enter numbers/names like '1,2', 'all', or press Enter to skip (change anytime via 'dev-harness ides').\n",
    );
    const ideAns = await ask("Select IDE shims [1-5 / all / Enter=none]: ");
    const ides = parseIdeChoice(ideAns);

    let runScaffold = false;
    if (installLevel === "full") {
      const targetKind = stackLevel === "L3" ? "Go L3" : "TypeScript L2";
      const scafAns = await ask(
        `\nScaffold Gate 2B Day-0 foundations for ${targetKind} now? [y/N]: `,
      );
      runScaffold = parseYesNoChoice(scafAns, false);
    }

    const ownerAns = await ask(
      "GitHub CODEOWNERS team/handle (e.g. @org/platform, Enter to skip): ",
    );
    const codeowner = parseCodeownerChoice(ownerAns);

    console.log("");
    return {
      installLevel,
      stackLevel,
      ides,
      runScaffold,
      ...(codeowner ? { codeowner } : {}),
    };
  });
}

export async function promptIdeWizard(
  currentIdes: readonly IdeTarget[],
  options: { askFn?: AskFn } = {},
): Promise<IdeTarget[]> {
  return withPromptReader(options.askFn, async (ask) => {
    const active = currentIdes.length > 0 ? currentIdes.join(", ") : "none (AGENTS.md only)";
    console.log(`dev-harness IDE Discovery Shims (currently active: ${active})\n`);
    console.log("    1) claude   (CLAUDE.md)");
    console.log("    2) gemini   (GEMINI.md)");
    console.log("    3) copilot  (.github/copilot-instructions.md)");
    console.log("    4) cursor   (.cursor/rules/dev-harness.mdc)");
    console.log("    5) windsurf (.windsurfrules)\n");
    const answer = await ask("Select IDE shims to keep active [1-5 / all / none]: ");
    return parseIdeChoice(answer);
  });
}
