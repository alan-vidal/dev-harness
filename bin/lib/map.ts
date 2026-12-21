import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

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

function extractTsExportNames(source: string): string[] {
  const names = new Set<string>();
  const declRegex = /export\s+(?:async\s+)?(?:function|const|let|class|type|interface|enum)\s+([A-Za-z0-9_]+)/g;
  for (const match of source.matchAll(declRegex)) {
    names.add(match[1]);
  }
  const namedRegex = /export\s+(?:type\s+)?\{([^}]+)\}/g;
  for (const match of source.matchAll(namedRegex)) {
    for (const part of match[1].split(",")) {
      const cleaned = part.trim().split(/\s+as\s+/i).pop()?.trim();
      if (cleaned && /^[A-Za-z0-9_]+$/.test(cleaned)) {
        names.add(cleaned);
      }
    }
  }
  return [...names].sort();
}

function extractTsModuleDeps(source: string, ownSlug: string): string[] {
  const deps = new Set<string>();
  const regex = /from\s+["'](?:\$modules|\.\.\/\.\.)\/([^/'"]+)/g;
  for (const match of source.matchAll(regex)) {
    if (match[1] !== ownSlug) {
      deps.add(match[1]);
    }
  }
  return [...deps].sort();
}

function extractGoExportedSymbols(source: string): string[] {
  const symbols = new Set<string>();
  const regex = /^(?:func|type|var|const)\s+([A-Z][A-Za-z0-9_]*)\b/gm;
  for (const match of source.matchAll(regex)) {
    symbols.add(match[1]);
  }
  return [...symbols].sort();
}

function extractGoModuleDeps(source: string, ownSlug: string): string[] {
  const deps = new Set<string>();
  const regex = /"[^"]*internal\/modules\/([^/"']+)(?:\/[^"']*)?"/g;
  for (const match of source.matchAll(regex)) {
    if (match[1] !== ownSlug) {
      deps.add(match[1]);
    }
  }
  return [...deps].sort();
}

async function scanTsModules(targetRoot: string): Promise<ModuleSummary[]> {
  const slugs = new Set<string>();
  for await (const match of new Bun.Glob("modules/*/index.ts").scan({ cwd: targetRoot })) {
    const slug = match.replace(/\\/g, "/").split("/")[1];
    if (slug) {
      slugs.add(slug);
    }
  }

  const summaries: ModuleSummary[] = [];
  for (const slug of [...slugs].sort()) {
    const serverFile = Bun.file(join(targetRoot, `modules/${slug}/index.ts`));
    const clientFile = Bun.file(join(targetRoot, `modules/${slug}/client.ts`));
    const legacyUiFile = Bun.file(join(targetRoot, `modules/${slug}/ui/index.ts`));
    const serverSource = (await serverFile.exists()) ? await serverFile.text() : "";
    const clientSource = (await clientFile.exists())
      ? await clientFile.text()
      : (await legacyUiFile.exists())
        ? await legacyUiFile.text()
        : "";

    const depSet = new Set<string>();
    for await (const f of new Bun.Glob(`modules/${slug}/**/*.{ts,js,svelte}`).scan({
      cwd: targetRoot,
    })) {
      const text = await Bun.file(join(targetRoot, f)).text();
      for (const dep of extractTsModuleDeps(text, slug)) {
        depSet.add(dep);
      }
    }

    summaries.push({
      slug,
      serverExports: extractTsExportNames(serverSource),
      clientExports: extractTsExportNames(clientSource),
      dependsOn: [...depSet].sort(),
    });
  }

  return summaries;
}

async function scanGoModules(targetRoot: string): Promise<GoModuleSummary[]> {
  const slugs = new Set<string>();
  for await (const match of new Bun.Glob("internal/modules/*/*.go").scan({ cwd: targetRoot })) {
    const rel = match.replace(/\\/g, "/");
    if (rel.endsWith("_test.go")) {
      continue;
    }
    const slug = rel.split("/")[2];
    if (slug) {
      slugs.add(slug);
    }
  }

  const summaries: GoModuleSummary[] = [];
  for (const slug of [...slugs].sort()) {
    const symbolSet = new Set<string>();
    const depSet = new Set<string>();

    for await (const f of new Bun.Glob(`internal/modules/${slug}/*.go`).scan({ cwd: targetRoot })) {
      if (f.endsWith("_test.go")) {
        continue;
      }
      const text = await Bun.file(join(targetRoot, f)).text();
      for (const sym of extractGoExportedSymbols(text)) {
        symbolSet.add(sym);
      }
    }

    for await (const f of new Bun.Glob(`internal/modules/${slug}/**/*.go`).scan({ cwd: targetRoot })) {
      if (f.endsWith("_test.go")) {
        continue;
      }
      const text = await Bun.file(join(targetRoot, f)).text();
      for (const dep of extractGoModuleDeps(text, slug)) {
        depSet.add(dep);
      }
    }

    summaries.push({
      slug,
      exportedSymbols: [...symbolSet].sort(),
      dependsOn: [...depSet].sort(),
    });
  }

  return summaries;
}

async function scanRoutes(targetRoot: string): Promise<string[]> {
  const routes: string[] = [];
  for (const pattern of ["src/routes/**/*.{ts,svelte,astro}", "internal/transport/http/**/*.go"]) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      const rel = match.replace(/\\/g, "/");
      if (!rel.endsWith("_test.go")) {
        routes.push(rel);
      }
    }
  }
  return routes.sort();
}

export async function runMap(targetRoot: string): Promise<number> {
  const tsModules = await scanTsModules(targetRoot);
  const goModules = await scanGoModules(targetRoot);
  const routes = await scanRoutes(targetRoot);
  const outputPath = join(targetRoot, ".agents/repo_map.md");

  const lines: string[] = [
    "# Auto-Generated Repo Map (`.agents/repo_map.md`)",
    "",
    `> Generated by \`dev-harness map\` on ${new Date().toISOString().slice(0, 10)}. Read this before exploring source files.`,
    "",
    "## Modules & Public Facades (DAG)",
    "",
    "| Module | Server Exports (`index.ts`) | Client Exports (`client.ts`) | Depends On |",
    "| :--- | :--- | :--- | :--- |",
  ];

  if (tsModules.length === 0) {
    lines.push("| *(none detected)* | - | - | - |");
  } else {
    for (const mod of tsModules) {
      const srv = mod.serverExports.length > 0 ? mod.serverExports.join(", ") : "-";
      const client = mod.clientExports.length > 0 ? mod.clientExports.join(", ") : "-";
      const deps = mod.dependsOn.length > 0 ? mod.dependsOn.join(", ") : "none";
      lines.push(`| \`${mod.slug}\` | \`${srv}\` | \`${client}\` | ${deps} |`);
    }
  }

  if (goModules.length > 0) {
    lines.push(
      "",
      "## Go Modules (Level 3 — `internal/modules/`)",
      "",
      "| Go Module | Exported Facade Symbols | Depends On |",
      "| :--- | :--- | :--- |",
    );
    for (const mod of goModules) {
      const syms = mod.exportedSymbols.length > 0 ? mod.exportedSymbols.join(", ") : "-";
      const deps = mod.dependsOn.length > 0 ? mod.dependsOn.join(", ") : "none";
      lines.push(`| \`${mod.slug}\` | \`${syms}\` | ${deps} |`);
    }
  }

  lines.push("", "## Routes & Transport Entrypoints");
  if (routes.length === 0) {
    lines.push("", "- *(none detected)*");
  } else {
    lines.push("");
    for (const route of routes) {
      lines.push(`- \`${route}\``);
    }
  }
  lines.push("");

  await mkdir(dirname(outputPath), { recursive: true });
  await Bun.write(outputPath, lines.join("\n"));

  const totalModules = tsModules.length + goModules.length;
  console.log(
    `Generated .agents/repo_map.md (${totalModules} module(s), ${routes.length} route(s)).`,
  );
  return 0;
}
