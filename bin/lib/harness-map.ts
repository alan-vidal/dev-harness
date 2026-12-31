import { mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { extractFrontmatterReferences, extractPromptWriteLists } from "./frontmatter.ts";
import { extractMarkdownSectionRanges, parseAstGrepRuleSummaries } from "./harness-map-parse.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

interface SubAgentSummary {
  id: string;
  phase: string;
  tier: string;
  writes: string[];
  denies: string[];
  refs: string[];
}

export interface HarnessMapResult {
  outputPath: string;
  tokens: number;
  sections: number;
  subagents: number;
  rules: number;
  selfMode: boolean;
}

const DEEP_SUBHEADING_FILES = new Set([
  ".harness/AGENT.md",
  ".harness/contracts/ARCHITECTURE.md",
  ".harness/contracts/WIKI_MEMORY.md",
]);

const CONTRACT_FILES = [
  ".harness/AGENT.md",
  ".harness/contracts/ARCHITECTURE.md",
  ".harness/contracts/DATABASE_BACKUP.md",
  ".harness/contracts/STACK.md",
  ".harness/contracts/DESIGN_CURATOR.md",
  ".harness/contracts/PRD_MODULO.md",
  ".harness/contracts/PRD_TASKS.md",
  ".harness/contracts/WIKI_MEMORY.md",
  "DESIGN.md",
  "docs/PRD.md",
] as const;

function compactPath(raw: string): string {
  return raw
    .replace(/^\.\//, "")
    .replace(/^\.agents\//, ".ag/")
    .replace("design-reports/inspector_report.md", "inspector.md")
    .replace("qa-reports/{{TARGET_SCOPE}}_audit_report.md", "qa/*_audit.md")
    .replace("qa-reports/skill_{{SKILL}}_audit.md", "qa/skill_*.md")
    .replace("design/proposal_{{LENS}}.md", "design/prop_<l>.md")
    .replaceAll("{{TARGET_SCOPE}}", "*")
    .replaceAll("{{MODULE}}", "<m>")
    .replaceAll("{{SKILL}}", "<s>")
    .replaceAll("{{LENS}}", "<l>")
    .replace(/\/\*\*$/, "");
}

function compactRefName(name: string): string {
  const map: Record<string, string> = {
    ARCHITECTURE: "ARCH",
    DATABASE_BACKUP: "DB_BAK",
    DESIGN_CURATOR: "CURATOR",
    DESIGN_BRIEF: "BRIEF",
    STACK_ADJUSTMENT: "STACK_ADJ",
  };
  return map[name] ?? name;
}

function summarizeList(items: string[], maxItems: number): string {
  const clean = items.map(compactPath);
  if (clean.length === 0) return "-";
  if (clean.length <= maxItems) return clean.join(",");
  return `${clean.slice(0, maxItems).join(",")}+${clean.length - maxItems}`;
}

function parsePromptSummary(markdown: string, relPath: string): SubAgentSummary {
  const { writePermissions, forbiddenWrites } = extractPromptWriteLists(markdown);
  const { references } = extractFrontmatterReferences(markdown);
  const phase = markdown.match(/^phase:\s*["']?([^\n"']+)["']?/m)?.[1]?.trim() ?? "-";
  const rawTier =
    markdown.match(/^recommended_model_tier:\s*["']?([^\n"']+)["']?/m)?.[1]?.trim() ?? "-";
  const tier = rawTier === "reasoning" ? "reason" : rawTier === "balanced" ? "bal" : rawTier;
  const defaultDenies = new Set(["./AGENTS.md", "./DESIGN.md", "./.harness/**"]);
  const specificDenies = forbiddenWrites.filter((p) => !defaultDenies.has(p));
  const refNames = [
    ...new Set(
      references
        .map((r) => basename((r.rawPath.split(/\s+\(/)[0] ?? "").trim()))
        .filter((name) => name.endsWith(".md") && name !== "AGENT.md" && name !== "AGENT_STATE.md"),
    ),
  ].map((name) => compactRefName(name.replace(/\.md$/, "")));
  return {
    id: basename(relPath, ".md"),
    phase,
    tier,
    writes: writePermissions,
    denies: specificDenies,
    refs: refNames,
  };
}

function compactScopeLabel(files: string[]): string {
  if (files.length === 0) return "*";
  const aliases: Record<string, string> = {
    cmd: "c",
    frontend: "fe",
    internal: "i",
    modules: "m",
    shared: "sh",
    src: "s",
  };
  const roots = [
    ...new Set(files.map((f) => aliases[f.split("/")[0] ?? ""] ?? f.split("/")[0] ?? "*")),
  ].sort();
  return roots.join(",");
}

async function collectContractRows(
  harnessRoot: string,
): Promise<{ rows: string[]; count: number }> {
  const rows: string[] = [];
  let count = 0;
  for (const rel of CONTRACT_FILES) {
    const file = Bun.file(join(harnessRoot, rel));
    if (!(await file.exists())) continue;
    const includeH3 = DEEP_SUBHEADING_FILES.has(rel);
    const sections = extractMarkdownSectionRanges(await file.text(), includeH3);
    const filtered = includeH3
      ? sections.filter((s, idx) => s.level === 3 || sections[idx + 1]?.level !== 3)
      : sections;
    count += filtered.length;
    const label = rel
      .replace(/^\.harness\/contracts\/DATABASE_BACKUP\.md$/, "c/DB_BAK.md")
      .replace(/^\.harness\/contracts\//, "c/")
      .replace(/^\.harness\//, ".h/");
    const compact = filtered.map((s) => `${s.shortTitle}:${s.startLine}-${s.endLine}`).join(",");
    rows.push(`|${label}|${compact || "-"}|`);
  }
  return { rows, count };
}

async function collectPromptRows(harnessRoot: string): Promise<string[]> {
  const rows: string[] = [];
  for (const rel of await listSortedGlob(".harness/prompts/*.md", harnessRoot)) {
    const sa = parsePromptSummary(await Bun.file(join(harnessRoot, rel)).text(), rel);
    rows.push(
      `|${sa.id}|P${sa.phase}/${sa.tier}|${summarizeList(sa.writes, 2)}|${summarizeList(sa.denies, 1)}|${summarizeList(sa.refs, 2)}|`,
    );
  }
  return rows;
}

function compactRuleId(id: string): string {
  return id
    .replace(/^(?:go-)?no-/, "")
    .replace("unjustified-", "unj-")
    .replace("unbounded-", "unb-")
    .replace("unsafe-", "unsf-")
    .replace("server-global-mutable-", "glob-")
    .replace("layout-thrash-animation", "layout")
    .replace("promise-all-map", "prom-map")
    .replace("default-http-client", "def-http")
    .replace("naked-listen-and-serve", "listen")
    .replace("unscoped-goroutine", "goroutine")
    .replace("fetch-without-signal", "no-sig")
    .replace("websocket-without-close", "ws-close")
    .replace("cache-keys-wildcard", "keys*")
    .replace("cache-set-without-ttl", "no-ttl")
    .replace("svelte-server-barrel", "srv-brl")
    .replace("hardcoded-role-check", "role-chk")
    .replace("command-injection", "cmdi")
    .replace("dynamic-code-exec", "dyn-exec")
    .replace("global-process-escape", "proc-esc")
    .replace("raw-process-env", "proc-env")
    .replace("import-meta-env-secret", "meta-sec")
    .replace("bracket-process-env", "brk-env")
    .replace("public-env-secret-name", "pub-sec")
    .replace("sql-string-interp", "sqli")
    .replace("sql-string-plus", "sql+")
    .replace("sql-concat", "sqlc")
    .replace("shell-exec", "shell")
    .replace("client-token-storage", "tok-stor")
    .replace("insecure-cookie-flags", "cookie")
    .replace("response-stack-leak", "stk-leak")
    .replace("raw-stdout-write", "stdout")
    .replace("explicit-any-cast", "as-any")
    .replace("double-cast", "dbl-cast")
    .replace("unticketed-todo", "todo")
    .replace("n-plus-one-loop-await", "n+1")
    .replace("fetch-retry-in-db-transaction", "tx-retry")
    .replace("io-in-db-transaction", "tx-io")
    .replace("ai-sdk-outside-layer10", "ai-l10")
    .replace("raw-error-in-domain", "dom-err")
    .replace("io-in-domain", "dom-io")
    .replace("console-prod", "console")
    .replace("empty-catch", "empty-cat")
    .replace("deep-module-import", "deep-imp")
    .replace("skipped-tests", "skip-tst")
    .replace("playwright-wait-for-timeout", "wait-to")
    .replace("ts-ignore-everywhere", "ts-ign")
    .replace("unstrict-zod-input", "zod-str");
}

async function collectSensorLines(
  harnessRoot: string,
): Promise<{ lines: string[]; ruleCount: number }> {
  const grouped = new Map<string, string[]>();
  let ruleCount = 0;
  for (const rel of await listSortedGlob(".harness/rules/*.yml", harnessRoot)) {
    const parsedList = parseAstGrepRuleSummaries(await Bun.file(join(harnessRoot, rel)).text());
    for (const parsed of parsedList) {
      ruleCount += 1;
      const lang = parsed.language === "typescript" ? "ts" : parsed.language;
      const key = `${lang}[${compactScopeLabel(parsed.files)}]`;
      const bucket = grouped.get(key) ?? [];
      bucket.push(compactRuleId(parsed.id));
      grouped.set(key, bucket);
    }
  }
  const lines = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, ids]) => `- \`${key}\`: ${ids.join(",")}`);

  const scoped: string[] = [];
  for (const rel of await listSortedGlob(".harness/memory/rules/*.md", harnessRoot)) {
    const lineCount = (await Bun.file(join(harnessRoot, rel)).text()).split("\n").length;
    scoped.push(`${basename(rel, ".md")}(${lineCount}L)`);
  }
  if (scoped.length > 0) lines.push(`- \`mem/\`: ${scoped.join(",")}`);
  return { lines, ruleCount };
}

async function collectSelfMetaSection(repoRoot: string): Promise<string[]> {
  const rows: string[] = [];
  const targetRe =
    /(?:\.harness\/[A-Za-z0-9_/*.-]+|AGENTS\.md|DESIGN\.md|lefthook\.yml|manifest\.json|docs\/wiki|shared\/flags)/g;
  for (const rel of await listSortedGlob("bin/lib/*.ts", repoRoot)) {
    const text = await Bun.file(join(repoRoot, rel)).text();
    const refs = [...new Set([...text.matchAll(targetRe)].map((m) => m[0]))].sort();
    if (refs.length === 0) continue;
    rows.push(`| \`${basename(rel)}\` | ${summarizeList(refs, 3)} |`);
  }
  if (rows.length === 0) return [];
  return [
    "",
    "## 4. Meta-Repo CLI Graph (`--self`)",
    "| `bin/lib/` | Template Targets |",
    "| :--- | :--- |",
    ...rows,
  ];
}

export async function generateHarnessMap(
  targetRoot: string,
  options: { now?: Date; selfMode?: boolean } = {},
): Promise<HarnessMapResult> {
  const now = options.now ?? new Date();
  const isMetaRepo =
    (await Bun.file(join(targetRoot, "bin/lib/manifest.ts")).exists()) &&
    (await Bun.file(join(targetRoot, "template/.harness/AGENT.md")).exists());
  const selfMode = Boolean(options.selfMode || isMetaRepo);
  const harnessRoot =
    selfMode && (await Bun.file(join(targetRoot, "template/.harness/AGENT.md")).exists())
      ? join(targetRoot, "template")
      : targetRoot;

  const contracts = await collectContractRows(harnessRoot);
  const prompts = await collectPromptRows(harnessRoot);
  const sensors = await collectSensorLines(harnessRoot);
  const metaLines = selfMode ? await collectSelfMetaSection(targetRoot) : [];

  const md = [
    `# Harness Map (\`.agents/harness_map.md\`, ${now.toISOString().slice(0, 10)})`,
    "> L3 on-demand (`0` cold). `.h/`=`.harness/`, `c/`=`.h/contracts/`; all deny `AGENTS,DESIGN,.h/**`.",
    "",
    "## 1. Contracts (`Topic:Start-End`)",
    "|File|Sections|",
    "|---|---|",
    ...(contracts.rows.length > 0 ? contracts.rows : ["|*(none)*|-|"]),
    "",
    "## 2. Sub-Agents & Perms",
    "|SA|Ph/Tier|Write|Deny|Refs|",
    "|---|---|---|---|---|",
    ...(prompts.length > 0 ? prompts : ["|*(none)*|-|-|-|-|"]),
    "",
    `## 3. Sensors (${sensors.ruleCount} ast-grep)`,
    ...(sensors.lines.length > 0 ? sensors.lines : ["- *(none)*"]),
    ...metaLines,
    "",
  ].join("\n");

  const outputPath = join(targetRoot, ".agents/harness_map.md");
  await mkdir(dirname(outputPath), { recursive: true });
  await Bun.write(outputPath, md);
  return {
    outputPath,
    tokens: Math.ceil(md.length / 4),
    sections: contracts.count,
    subagents: prompts.length,
    rules: sensors.ruleCount,
    selfMode,
  };
}
