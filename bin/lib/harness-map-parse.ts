export interface SectionRange {
  level: 2 | 3;
  title: string;
  shortTitle: string;
  startLine: number;
  endLine: number;
}

export interface AstRuleSummary {
  id: string;
  language: string;
  files: string[];
}

const BOILERPLATE_SUBHEADING_RE =
  /^(?:Mandatory questions|Project definition|Mandatory procedure|Conflict Precedence|Veto Power|Normative vs)/i;

const HEADING_ALIASES: ReadonlyArray<[RegExp, string]> = [
  [/^Lazy-Loading/i, "LazyLoad"],
  [/^INCIDENT_PATH/i, "INCIDENT"],
  [/^REFACTOR_PATH/i, "REFACTOR"],
  [/^Pre-Production/i, "PreProd"],
  [/^Sub-Agent/i, "SubAgents"],
  [/^Canonical 11-Layer/i, "11-Layers"],
  [/^Macro & Micro/i, "Deps"],
  [/^Deterministic Inter/i, "TieBreak"],
  [/^Cross-Cutting IAM/i, "IAM/Sec"],
  [/^Typed Error/i, "Errors"],
  [/^Caching/i, "Cache/CQRS"],
  [/^PostgreSQL/i, "Postgres"],
  [/^Two-Layer/i, "2Layers"],
  [/^Multi-Engine/i, "Engines"],
  [/^Strategy 3-2-1/i, "321/WORM"],
  [/^Schema, Secrets/i, "Hygiene"],
  [/^Automated Verification/i, "Verify"],
  [/^Initialization/i, "Init"],
  [/^Accessibility/i, "A11y"],
  [/^Non-Functional/i, "NFR"],
  [/^Three-Action/i, "Workflow"],
];

function compactHeadingTitle(raw: string): string {
  const cleaned = raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const phaseMatch = cleaned.match(/^Phase\s+(\d+[A-Z]?):/i);
  if (phaseMatch?.[1]) return `P${phaseMatch[1]}`;
  const withoutIndex = cleaned.replace(/^\d+(?:\.\d+)?\.?\s+/, "");
  const source = withoutIndex.length >= 3 ? withoutIndex : cleaned;
  for (const [re, short] of HEADING_ALIASES) {
    if (re.test(source)) return short;
  }
  const firstWord = source.split(/[\s,/&]+/).find((w) => w.length > 0) ?? source;
  const label = firstWord.replace(/[:,&]+$/, "");
  return label.length > 10 ? label.slice(0, 10) : label;
}

export function extractMarkdownSectionRanges(markdown: string, includeH3 = true): SectionRange[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const rawHeadings: Array<{ level: 2 | 3; title: string; startLine: number }> = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(/^(#{2,3})\s+(.+)$/);
    if (!match?.[1] || !match[2]) continue;
    const level = match[1].length === 2 ? 2 : 3;
    const title = match[2].trim();
    if (level === 3 && (!includeH3 || BOILERPLATE_SUBHEADING_RE.test(title))) continue;
    rawHeadings.push({ level, title, startLine: i + 1 });
  }

  return rawHeadings.map((heading, idx) => {
    let endLine = lines.length;
    for (let next = idx + 1; next < rawHeadings.length; next += 1) {
      const candidate = rawHeadings[next];
      if (candidate && candidate.level <= heading.level) {
        endLine = candidate.startLine - 1;
        break;
      }
    }
    return {
      level: heading.level,
      title: heading.title,
      shortTitle: compactHeadingTitle(heading.title),
      startLine: heading.startLine,
      endLine: Math.max(heading.startLine, endLine),
    };
  });
}

function parseSingleAstGrepDoc(doc: string): AstRuleSummary | null {
  const id = doc.match(/^id:\s*["']?([^\n"']+)["']?/m)?.[1]?.trim();
  const rawLang = doc.match(/^language:\s*["']?([^\n"']+)["']?/m)?.[1]?.trim();
  if (!id || !rawLang) return null;
  const language = rawLang === "typescript" ? "ts" : rawLang;
  const files: string[] = [];
  let inFiles = false;
  for (const line of doc.replace(/\r\n/g, "\n").split("\n")) {
    if (/^files\s*:/.test(line)) {
      inFiles = true;
      continue;
    }
    if (/^[A-Za-z0-9_-]+\s*:/.test(line)) {
      inFiles = false;
      continue;
    }
    if (inFiles) {
      const m = line.match(/^\s+-\s+["']?([^"'\n]+)["']?/);
      if (m?.[1]) files.push(m[1].trim());
    }
  }
  return { id, language, files };
}

export function parseAstGrepRuleSummaries(yaml: string): AstRuleSummary[] {
  const summaries: AstRuleSummary[] = [];
  for (const doc of yaml.replace(/\r\n/g, "\n").split(/^---$/m)) {
    const parsed = parseSingleAstGrepDoc(doc);
    if (parsed) summaries.push(parsed);
  }
  return summaries;
}

export function parseAstGrepRuleSummary(yaml: string): AstRuleSummary | null {
  return parseAstGrepRuleSummaries(yaml)[0] ?? null;
}
