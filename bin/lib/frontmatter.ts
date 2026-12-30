import { join } from "node:path";
import { CHECKED_FRONTMATTER_KEYS, type InstallLevel } from "./manifest.ts";

export interface FrontmatterReference {
  key: string;
  rawPath: string;
}

export type DatabaseEngine = "postgresql" | "mysql" | "sqlite" | "mongodb" | "none";

export interface AgentStateMeta {
  profile: "bun-biome" | "vite-plus";
  stackLevel: "L1" | "L2" | "L3" | "uninitialized";
  installLevel: InstallLevel;
  databaseEngine: DatabaseEngine;
  multitenancy: boolean;
  i18nEnabled: boolean;
  ciFirstRunPending: boolean;
  frontendRoot: string;
}

function stripYamlValue(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  } else {
    const commentIdx = cleaned.indexOf(" #");
    if (commentIdx !== -1) cleaned = cleaned.slice(0, commentIdx).trim();
  }
  return cleaned;
}

function extractFrontmatterBlock(markdown: string): string[] | null {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const endMarkerIdx = normalized.indexOf("\n---", 4);
  if (endMarkerIdx === -1) return null;
  return normalized.slice(4, endMarkerIdx).split("\n");
}

function parseIndentedRef(
  line: string,
  activeTopKey: string,
  references: FrontmatterReference[],
): void {
  const listMatch = line.match(/^\s+-\s+(.+)$/);
  if (listMatch?.[1]) {
    const val = stripYamlValue(listMatch[1]);
    if (val.length > 0) references.push({ key: activeTopKey, rawPath: val });
    return;
  }
  const mapMatch = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
  if (mapMatch?.[1] && mapMatch[2]) {
    const val = stripYamlValue(mapMatch[2]);
    if (val.length > 0) references.push({ key: `${activeTopKey}.${mapMatch[1]}`, rawPath: val });
  }
}

function parseTopRef(
  line: string,
  activeTopKey: string | null,
  references: FrontmatterReference[],
): string | null {
  const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
  if (topMatch?.[1]) {
    const key = topMatch[1];
    if (!CHECKED_FRONTMATTER_KEYS.has(key)) return null;
    const inlineValue = stripYamlValue(topMatch[2] ?? "");
    if (inlineValue.length > 0) {
      references.push({ key, rawPath: inlineValue });
      return null;
    }
    return key;
  }
  if (activeTopKey && /^\s+/.test(line)) {
    parseIndentedRef(line, activeTopKey, references);
  }
  return activeTopKey;
}

export function extractFrontmatterReferences(markdown: string): {
  hasFrontmatter: boolean;
  references: FrontmatterReference[];
} {
  const lines = extractFrontmatterBlock(markdown);
  if (!lines) return { hasFrontmatter: false, references: [] };
  const references: FrontmatterReference[] = [];
  let activeTopKey: string | null = null;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    activeTopKey = parseTopRef(line, activeTopKey, references);
  }
  return { hasFrontmatter: true, references };
}

function detectListSection(
  line: string,
  current: "write" | "forbidden" | null,
): "write" | "forbidden" | null {
  if (/^write_permissions\s*:/.test(line)) return "write";
  if (/^forbidden_writes\s*:/.test(line)) return "forbidden";
  if (/^[A-Za-z0-9_-]+\s*:/.test(line)) return null;
  return current;
}

export function extractPromptWriteLists(markdown: string): {
  writePermissions: string[];
  forbiddenWrites: string[];
} {
  const lines = extractFrontmatterBlock(markdown);
  if (!lines) return { writePermissions: [], forbiddenWrites: [] };
  const writePermissions: string[] = [];
  const forbiddenWrites: string[] = [];
  let active: "write" | "forbidden" | null = null;

  for (const line of lines) {
    const next = detectListSection(line, active);
    if (next !== active) {
      active = next;
      continue;
    }
    const item = line
      .match(/^\s+-\s+(.+)$/)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "");
    if (!item || !active) continue;
    (active === "write" ? writePermissions : forbiddenWrites).push(item);
  }
  return { writePermissions, forbiddenWrites };
}

function parseStackLevel(raw: string | undefined): AgentStateMeta["stackLevel"] {
  if (raw === "L1" || raw === "L2" || raw === "L3") return raw;
  return "uninitialized";
}

async function resolveFrontendRoot(
  targetRoot: string,
  stackLevel: AgentStateMeta["stackLevel"],
  explicitRoot?: string,
): Promise<string> {
  if (explicitRoot && !explicitRoot.startsWith("[")) {
    return explicitRoot.replace(/^\.\//, "").replace(/\/$/, "") || ".";
  }
  if (stackLevel === "L3" && (await Bun.file(join(targetRoot, "frontend/package.json")).exists())) {
    return "frontend";
  }
  return ".";
}

function parseDatabaseEngine(
  raw: string | undefined,
  stackLevel: AgentStateMeta["stackLevel"],
): DatabaseEngine {
  if (
    raw === "postgresql" ||
    raw === "mysql" ||
    raw === "sqlite" ||
    raw === "mongodb" ||
    raw === "none"
  ) {
    return raw;
  }
  return stackLevel === "L1" ? "none" : "postgresql";
}

export async function readAgentStateMeta(targetRoot: string): Promise<AgentStateMeta> {
  const stateFile = Bun.file(join(targetRoot, ".harness/AGENT_STATE.md"));
  if (!(await stateFile.exists())) {
    return {
      profile: "bun-biome",
      stackLevel: "uninitialized",
      installLevel: "full",
      databaseEngine: "postgresql",
      multitenancy: false,
      i18nEnabled: false,
      ciFirstRunPending: false,
      frontendRoot: ".",
    };
  }
  const text = await stateFile.text();
  const profileMatch = text.match(/^toolchain_profile:\s*["']?(vite-plus|bun-biome)["']?/m);
  const levelMatch = text.match(/^stack_level:\s*["']?(L1|L2|L3|uninitialized)["']?/m);
  const feMatch = text.match(/^frontend_root:\s*["']?([^\n"']+)["']?/m);
  const dbMatch = text.match(
    /^database_engine:\s*["']?(postgresql|mysql|sqlite|mongodb|none)["']?/m,
  );
  const stackLevel = parseStackLevel(levelMatch?.[1]);
  const frontendRoot = await resolveFrontendRoot(targetRoot, stackLevel, feMatch?.[1]?.trim());
  return {
    profile: profileMatch?.[1] === "vite-plus" ? "vite-plus" : "bun-biome",
    stackLevel,
    installLevel: stackLevel === "L1" ? "l1" : "full",
    databaseEngine: parseDatabaseEngine(dbMatch?.[1], stackLevel),
    multitenancy: /^multitenancy:\s*true\b/m.test(text),
    i18nEnabled: /^i18n_enabled:\s*true\b/m.test(text),
    ciFirstRunPending: /^\s*gate_ci_first_run:\s*pending\b/m.test(text),
    frontendRoot,
  };
}
