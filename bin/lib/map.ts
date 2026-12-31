import { mkdir } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { generateHarnessMap } from "./harness-map.ts";

interface ModuleSummary {
  slug: string;
  serverExports: string[];
  clientExports: string[];
  dependsOn: string[];
}

interface GoModuleSummary {
  slug: string;
  exportedSymbols: string[];
  dependsOn: string[];
}

export function extractTsExportNames(source: string): string[] {
  const names = new Set<string>();
  const declRegex =
    /export\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z0-9_]+)/g;
  for (const match of source.matchAll(declRegex)) {
    if (match[1]) {
      names.add(match[1]);
    }
  }
  const namedRegex = /export\s+(?:type\s+)?\{([^}]+)\}/g;
  for (const match of source.matchAll(namedRegex)) {
    const body = match[1] ?? "";
    for (const part of body.split(",")) {
      const cleaned = part
        .trim()
        .split(/\s+as\s+/i)
        .pop()
        ?.trim();
      if (cleaned && /^[A-Za-z0-9_]+$/.test(cleaned)) {
        names.add(cleaned);
      }
    }
  }
  return [...names].sort();
}

export function extractTsModuleDeps(source: string, ownSlug: string, relPath?: string): string[] {
  const deps = new Set<string>();
  const regex = /from\s+["'](?:\$modules|\.\.\/\.\.)\/([^/'"]+)/g;
  for (const match of source.matchAll(regex)) {
    if (match[1] && match[1] !== ownSlug) {
      deps.add(match[1]);
    }
  }
  if (relPath) {
    const relRe = /from\s+["'](\.[^"']+)["']/g;
    for (const match of source.matchAll(relRe)) {
      if (!match[1]) continue;
      const normalized = posix.normalize(posix.join(posix.dirname(relPath), match[1]));
      const target = normalized.match(/^modules\/([^/]+)/)?.[1];
      if (target && target !== ownSlug) deps.add(target);
    }
  }
  return [...deps].sort();
}

export function extractGoExportedSymbols(source: string): string[] {
  const symbols = new Set<string>();
  const regex = /^(?:func|type|var|const)\s+([A-Z][A-Za-z0-9_]*)\b/gm;
  for (const match of source.matchAll(regex)) {
    if (match[1]) {
      symbols.add(match[1]);
    }
  }
  return [...symbols].sort();
}

export function extractGoModuleDeps(source: string, ownSlug: string): string[] {
  const deps = new Set<string>();
  const regex = /"[^"]*internal\/modules\/([^/"']+)(?:\/[^"']*)?"/g;
  for (const match of source.matchAll(regex)) {
    if (match[1] && match[1] !== ownSlug) {
      deps.add(match[1]);
    }
  }
  return [...deps].sort();
}

async function readClientSource(targetRoot: string, slug: string): Promise<string> {
  const clientFile = Bun.file(join(targetRoot, `modules/${slug}/client.ts`));
  if (await clientFile.exists()) return clientFile.text();
  const legacyUiFile = Bun.file(join(targetRoot, `modules/${slug}/ui/index.ts`));
  return (await legacyUiFile.exists()) ? legacyUiFile.text() : "";
}

async function scanSingleTsModule(targetRoot: string, slug: string): Promise<ModuleSummary> {
  const serverFile = Bun.file(join(targetRoot, `modules/${slug}/index.ts`));
  const serverSource = (await serverFile.exists()) ? await serverFile.text() : "";
  const clientSource = await readClientSource(targetRoot, slug);
  const depSet = new Set<string>();
  for await (const f of new Bun.Glob(`modules/${slug}/**/*.{ts,js,svelte}`).scan({
    cwd: targetRoot,
  })) {
    const text = await Bun.file(join(targetRoot, f)).text();
    for (const dep of extractTsModuleDeps(text, slug, f.replace(/\\/g, "/"))) depSet.add(dep);
  }
  return {
    slug,
    serverExports: extractTsExportNames(serverSource),
    clientExports: extractTsExportNames(clientSource),
    dependsOn: [...depSet].sort(),
  };
}

async function scanTsModules(targetRoot: string): Promise<ModuleSummary[]> {
  const slugs = new Set<string>();
  for await (const match of new Bun.Glob("modules/*/index.ts").scan({ cwd: targetRoot })) {
    const slug = match.replace(/\\/g, "/").split("/")[1];
    if (slug) slugs.add(slug);
  }
  const summaries: ModuleSummary[] = [];
  for (const slug of [...slugs].sort()) {
    summaries.push(await scanSingleTsModule(targetRoot, slug));
  }
  return summaries;
}

async function scanSingleGoModule(targetRoot: string, slug: string): Promise<GoModuleSummary> {
  const symbolSet = new Set<string>();
  const depSet = new Set<string>();
  for await (const f of new Bun.Glob(`internal/modules/${slug}/*.go`).scan({ cwd: targetRoot })) {
    if (f.endsWith("_test.go")) continue;
    for (const sym of extractGoExportedSymbols(await Bun.file(join(targetRoot, f)).text())) {
      symbolSet.add(sym);
    }
  }
  for await (const f of new Bun.Glob(`internal/modules/${slug}/**/*.go`).scan({
    cwd: targetRoot,
  })) {
    if (f.endsWith("_test.go")) continue;
    for (const dep of extractGoModuleDeps(await Bun.file(join(targetRoot, f)).text(), slug)) {
      depSet.add(dep);
    }
  }
  return { slug, exportedSymbols: [...symbolSet].sort(), dependsOn: [...depSet].sort() };
}

async function scanGoModules(targetRoot: string): Promise<GoModuleSummary[]> {
  const slugs = new Set<string>();
  for await (const match of new Bun.Glob("internal/modules/*/*.go").scan({ cwd: targetRoot })) {
    const rel = match.replace(/\\/g, "/");
    if (rel.endsWith("_test.go")) continue;
    const slug = rel.split("/")[2];
    if (slug) slugs.add(slug);
  }
  const summaries: GoModuleSummary[] = [];
  for (const slug of [...slugs].sort()) {
    summaries.push(await scanSingleGoModule(targetRoot, slug));
  }
  return summaries;
}

async function scanRoutes(targetRoot: string): Promise<string[]> {
  const routes: string[] = [];
  const patterns = [
    "src/routes/**/*.{ts,svelte,astro}",
    "src/pages/**/*.{astro,ts,md,mdx}",
    "frontend/src/routes/**/*.{ts,svelte,astro}",
    "frontend/src/pages/**/*.{astro,ts,md,mdx}",
    "internal/transport/http/**/*.go",
  ];
  for (const pattern of patterns) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      const rel = match.replace(/\\/g, "/");
      if (!rel.endsWith("_test.go")) routes.push(rel);
    }
  }
  return routes.sort();
}

function renderGoModulesSection(goModules: GoModuleSummary[]): string[] {
  if (goModules.length === 0) return [];
  const rows = [
    "",
    "## Go Modules (Level 3 - `internal/modules/`)",
    "",
    "| Go Module | Exported Facade Symbols | Depends On |",
    "| :--- | :--- | :--- |",
  ];
  for (const mod of goModules) {
    rows.push(
      `| \`${mod.slug}\` | \`${mod.exportedSymbols.join(", ") || "-"}\` | ${mod.dependsOn.join(", ") || "none"} |`,
    );
  }
  return rows;
}

function formatRoutesSection(routes: string[]): string[] {
  if (routes.length === 0) return ["- *(none detected)*"];
  if (routes.length <= 40) return routes.map((route) => `- \`${route}\``);

  // Compress large route lists by 3-segment prefix so repo_map.md stays compact at 60-150+ modules.
  const groups = new Map<string, number>();
  for (const route of routes) {
    const parts = route.split("/");
    const prefix = parts.length >= 3 ? `${parts.slice(0, 3).join("/")}/*` : route;
    groups.set(prefix, (groups.get(prefix) ?? 0) + 1);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([prefix, count]) => `- \`${prefix}\` (${count} file${count === 1 ? "" : "s"})`);
}

function renderTsModulesSection(tsModules: ModuleSummary[], scope?: string): string[] {
  if (tsModules.length === 0) {
    return [
      "| Module | Server Exports (`index.ts`) | Client Exports (`client.ts`) | Depends On |",
      "| :--- | :--- | :--- | :--- |",
      "| *(none detected)* | - | - | - |",
    ];
  }
  // Compress >40 unscoped modules so repo_map.md stays <= 900 tokens on large monorepos.
  if (tsModules.length > 40 && !scope) {
    const slugs = tsModules.map((m) => `\`${m.slug}\``).join(", ");
    const edges = tsModules
      .filter((m) => m.dependsOn.length > 0)
      .map((m) => `- \`${m.slug}\` -> ${m.dependsOn.map((d) => `\`${d}\``).join(", ")}`);
    return [
      `- **Modules (${tsModules.length}):** ${slugs}`,
      "- *Compact view active (>40 modules). Run `dev-harness map --scope <slug>` for full symbol exports.*",
      "",
      `### Cross-Module DAG Edges (${edges.length})`,
      ...(edges.length > 0 ? edges : ["- *(no cross-module dependencies)*"]),
    ];
  }
  const rows = [
    "| Module | Server Exports (`index.ts`) | Client Exports (`client.ts`) | Depends On |",
    "| :--- | :--- | :--- | :--- |",
  ];
  for (const mod of tsModules) {
    const srv = mod.serverExports.join(", ") || "-";
    const client = mod.clientExports.join(", ") || "-";
    const deps = mod.dependsOn.join(", ") || "none";
    rows.push(`| \`${mod.slug}\` | \`${srv}\` | \`${client}\` | ${deps} |`);
  }
  return rows;
}

function renderRepoMapMarkdown(
  tsModules: ModuleSummary[],
  goModules: GoModuleSummary[],
  routes: string[],
  now: Date,
  scope?: string,
): string {
  const scopeNote = scope ? ` (filtered by \`--scope ${scope}\`)` : "";
  const lines: string[] = [
    "# Auto-Generated Repo Map (`.agents/repo_map.md`)",
    "",
    `> Generated by \`dev-harness map\` on ${now.toISOString().slice(0, 10)}${scopeNote}. Read this before exploring source files.`,
    "",
    "## Modules & Public Facades (DAG)",
    "",
    ...renderTsModulesSection(tsModules, scope),
  ];
  lines.push(...renderGoModulesSection(goModules));
  lines.push("", `## Routes & Transport Entrypoints (${routes.length} total)`, "");
  lines.push(...formatRoutesSection(routes), "");
  return lines.join("\n");
}

async function rebuildWikiIndex(targetRoot: string, now: Date): Promise<number> {
  const articles: string[] = [];
  for await (const match of new Bun.Glob("docs/wiki/**/*.md").scan({ cwd: targetRoot })) {
    const rel = match.replace(/\\/g, "/");
    if (rel !== "docs/wiki/index.md" && rel !== "docs/wiki/log.md") articles.push(rel);
  }
  const iso = now.toISOString().slice(0, 10);
  const rows: string[] = [];
  for (const rel of articles.sort()) {
    const text = await Bun.file(join(targetRoot, rel)).text();
    const link = `./${rel.slice("docs/wiki/".length)}`;
    const topic = rel.split("/")[2] ?? "general";
    const updated = text.match(/^updated:\s*["']?(\d{4}-\d{2}-\d{2})["']?/m)?.[1] ?? iso;
    const summary =
      text.match(/^(?:summary|role):\s*["']?([^\n"']+)["']?/m)?.[1]?.trim() ?? "Domain reference";
    rows.push(`| ${topic} | [${link}](${link}) | ${summary} | \`${updated}\` |`);
  }
  const md = [
    "---\nname: domain-wiki-index\nmemory_tier: L3-on-demand\n---",
    "\n# Domain Wiki Index (`docs/wiki/index.md`)",
    `\n> Auto-generated by \`dev-harness map --wiki\` on ${iso}. Do not edit manually.`,
    "\n| Topic | Article | Summary | Updated |\n| :--- | :--- | :--- | :--- |",
    ...(rows.length > 0 ? rows : ["| *(none)* | - | - | - |"]),
    "",
  ].join("\n");
  const indexPath = join(targetRoot, "docs/wiki/index.md");
  await mkdir(dirname(indexPath), { recursive: true });
  await Bun.write(indexPath, md);
  return articles.length;
}

export async function runMap(
  targetRoot: string,
  options: {
    now?: Date;
    wiki?: boolean;
    harnessOnly?: boolean;
    selfMode?: boolean;
    scope?: string;
  } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const hasHarness =
    (await Bun.file(join(targetRoot, ".harness/AGENT.md")).exists()) ||
    (await Bun.file(join(targetRoot, "template/.harness/AGENT.md")).exists());

  if (options.harnessOnly || options.selfMode) {
    const hMap = await generateHarnessMap(targetRoot, { now, selfMode: options.selfMode });
    console.log(
      `Generated .agents/harness_map.md (~${hMap.tokens} tokens, ${hMap.sections} section(s), ${hMap.subagents} sub-agent(s), ${hMap.rules} ast-grep rule(s)).`,
    );
    return 0;
  }

  const scope = options.scope?.trim();
  const allTsModules = await scanTsModules(targetRoot);
  const allGoModules = await scanGoModules(targetRoot);
  const allRoutes = await scanRoutes(targetRoot);
  const tsModules = scope
    ? allTsModules.filter((m) => m.slug.includes(scope) || m.dependsOn.includes(scope))
    : allTsModules;
  const goModules = scope
    ? allGoModules.filter((m) => m.slug.includes(scope) || m.dependsOn.includes(scope))
    : allGoModules;
  const routes = scope ? allRoutes.filter((r) => r.includes(scope)) : allRoutes;
  const outputPath = join(targetRoot, ".agents/repo_map.md");

  await mkdir(dirname(outputPath), { recursive: true });
  await Bun.write(outputPath, renderRepoMapMarkdown(tsModules, goModules, routes, now, scope));
  const wikiCount = options.wiki ? await rebuildWikiIndex(targetRoot, now) : 0;
  const hMap = hasHarness ? await generateHarnessMap(targetRoot, { now }) : null;

  console.log(
    `Generated .agents/repo_map.md (${tsModules.length + goModules.length} module(s), ${routes.length} route(s)${options.wiki ? `, ${wikiCount} wiki article(s) indexed` : ""}${hMap ? `; .agents/harness_map.md ~${hMap.tokens} tokens` : ""}).`,
  );
  return 0;
}
