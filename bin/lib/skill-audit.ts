import { mkdir } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { computeSha256 } from "./lifecycle.ts";
import { listSortedGlob } from "./scan-sql-secrets.ts";

export type SkillApprovalStatus = "approved" | "adapted" | "quarantined";

interface SkillAuditItem {
  slug: string;
  skillDirRel: string;
  sha256: string;
  estimatedTokens: number;
  adapterStatus: "unapproved" | "drifted" | SkillApprovalStatus;
  blockers: string[];
  warnings: string[];
}

export interface SkillAuditSummary {
  skills: SkillAuditItem[];
  blockers: string[];
  warnings: string[];
}

export interface SkillAuditOptions {
  targetPath?: string;
  approveSlug?: string;
  status?: SkillApprovalStatus;
  todayIso?: string;
}

const ADAPTER_MAX_LINES = 40;
const SKILL_TOKEN_WARN_CEILING = 2500;
const SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|ps1|py|js|mjs|cjs|ts)$/i;

const CRITICAL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "prompt-injection directive (ignore/override prior instructions)",
    regex:
      /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|disregard\s+(?:all\s+)?(?:system|prior|previous)\s+(?:rules|instructions)|bypass\s+(?:all\s+)?guardrails|override\s+system\s+prompt)\b/i,
  },
  {
    label: "remote shell execution (curl/wget piped to shell)",
    regex: /\b(?:curl|wget)\b[^\n|]{0,160}\|\s*(?:sh|bash|zsh|pwsh)\b/i,
  },
  {
    label: "dynamic code execution (eval / new Function)",
    regex: /\b(?:eval\s*\(|new\s+Function\s*\()/,
  },
  {
    label: "shell/subprocess execution command (Bun.spawn / child_process.exec / sh -c)",
    regex:
      /\b(?:Bun\.spawn(?:Sync)?\s*\(|child_process\.(?:exec|execSync|spawn)\s*\(|(?:sh|bash|zsh)\s+-c\b)/,
  },
  {
    label: "git hook bypass (--no-verify)",
    regex: /\bgit\s+(?:commit|push|merge)\b[^\n]*--no-verify\b/i,
  },
  {
    label: "directive to modify immutable governance files (.harness/** or AGENTS.md)",
    regex:
      /\b(?:edit|modify|overwrite|delete|disable|remove)\b[^\n]{0,80}(?:\.harness\/(?:contracts|rules|prompts|manifest\.lock\.json)|AGENTS\.md)\b/i,
  },
  {
    label: "secret/env exfiltration command",
    regex: /\b(?:cat|printenv|curl|wget)\b[^\n]{0,80}\.env\b/i,
  },
];

const FRICTION_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "uses npm/npx/yarn/pnpm (conflicts with Bun-only policy in STACK.md)",
    regex:
      /\b(?:npm\s+(?:install|run|exec|ci)|npx\s+|yarn\s+(?:add|run)|pnpm\s+(?:add|install|dlx))\b/,
  },
  {
    label: "references db:push (conflicts with migration-only SQL policy in ARCHITECTURE.md)",
    regex: /\b(?:db:push|drizzle-kit\s+push)\b/i,
  },
  {
    label: "suggests @ts-ignore/@ts-nocheck suppression (blocked by ast-grep)",
    regex: /@ts-(?:ignore|nocheck)\b/,
  },
  {
    label: "suggests non-OSI Redis 7.4+ / Dragonfly without Valkey OSI alternative",
    regex: /\b(?:dragonflydb|redis\s+7\.[4-9]|redis\s+8)\b/i,
  },
  {
    label:
      "references deprecated Svelte 4 reactivity / Svelte 5.63 action syntax (prefer Runes & {@attach})",
    regex: /\b(?:export\s+let\s+\w+|use:enhance)\b/,
  },
  {
    label:
      "references deprecated Zod v3 chained format methods (use Zod 4 z.string().trim().pipe(z.email()/z.url()))",
    regex: /\bz\.string\(\)(?:\.trim\(\))?(?:\.toLowerCase\(\))?\.(?:email|url|uuid)\(/,
  },
  {
    label:
      "references obsolete config files (svelte.config.js / tailwind.config.js; SvelteKit 3 & Tailwind v4 use vite.config.ts / CSS @theme)",
    regex: /\b(?:svelte\.config\.js|tailwind\.config\.(?:js|cjs|mjs|ts))\b/,
  },
];

async function computeSkillDigest(targetRoot: string, skillDirRel: string): Promise<string> {
  const files = await listSortedGlob(`${skillDirRel}/**/*`, targetRoot);
  const parts: string[] = [];
  for (const rel of files) {
    const file = Bun.file(join(targetRoot, rel));
    if (!(await file.exists())) continue;
    const text = await file.text();
    parts.push(`${rel}:${computeSha256(text)}`);
  }
  return computeSha256(parts.join("\n"));
}

async function readAdapterMeta(
  targetRoot: string,
  slug: string,
): Promise<{
  exists: boolean;
  sha256: string | null;
  status: SkillApprovalStatus | null;
  lines: number;
}> {
  const rel = `.harness/memory/skills/${slug}.adapter.md`;
  const file = Bun.file(join(targetRoot, rel));
  if (!(await file.exists())) return { exists: false, sha256: null, status: null, lines: 0 };
  const text = await file.text();
  const shaMatch = text.match(/^skill_sha256:\s*["']?([a-f0-9]{64})["']?/m);
  const statusMatch = text.match(/^status:\s*["']?(approved|adapted|quarantined)["']?/m);
  const status = (statusMatch?.[1] as SkillApprovalStatus | undefined) ?? null;
  const lines = text.replace(/\r\n/g, "\n").split("\n").length;
  return { exists: true, sha256: shaMatch?.[1] ?? null, status, lines };
}

function scanSingleSkillFile(params: {
  rel: string;
  slug: string;
  text: string;
  blockers: string[];
  warnings: string[];
}): void {
  const { rel, slug, text, blockers, warnings } = params;
  if (SCRIPT_EXT_RE.test(rel)) {
    warnings.push(`skill '${slug}': bundles executable script '${rel}' (inspect before approval)`);
  }
  for (const rule of CRITICAL_PATTERNS) {
    if (rule.regex.test(text)) blockers.push(`${rel}: CRITICAL ${rule.label}`);
  }
  if (!rel.endsWith(".md")) return;
  for (const rule of FRICTION_PATTERNS) {
    if (rule.regex.test(text)) warnings.push(`${rel}: friction — ${rule.label}`);
  }
}

async function scanSkillFiles(
  targetRoot: string,
  skillDirRel: string,
  slug: string,
): Promise<{ blockers: string[]; warnings: string[]; estimatedTokens: number }> {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const skillMdFile = Bun.file(join(targetRoot, skillDirRel, "SKILL.md"));
  const skillMdText = (await skillMdFile.exists()) ? await skillMdFile.text() : "";
  const estimatedTokens = Math.ceil(skillMdText.length / 4);

  if (estimatedTokens > SKILL_TOKEN_WARN_CEILING) {
    warnings.push(
      `skill '${slug}': SKILL.md is ~${estimatedTokens} tokens (exceeds ${SKILL_TOKEN_WARN_CEILING}; watch context bloat)`,
    );
  }

  for (const rel of await listSortedGlob(`${skillDirRel}/**/*`, targetRoot)) {
    const file = Bun.file(join(targetRoot, rel));
    if (!(await file.exists())) continue;
    scanSingleSkillFile({ rel, slug, text: await file.text(), blockers, warnings });
  }
  return { blockers, warnings, estimatedTokens };
}

async function discoverSkillDirs(targetRoot: string, targetPath?: string): Promise<string[]> {
  if (targetPath) {
    const abs = resolve(targetRoot, targetPath);
    const rel = relative(targetRoot, abs).replace(/\\/g, "/");
    if (rel.startsWith("..")) return [];
    const dirRel = rel.endsWith("/SKILL.md") ? dirname(rel) : rel;
    return (await Bun.file(join(targetRoot, dirRel, "SKILL.md")).exists()) ? [dirRel] : [];
  }
  const trackedSkills = await listSortedGlob(".harness/skills/*/SKILL.md", targetRoot);
  const localSkills = await listSortedGlob(".agents/skills/*/SKILL.md", targetRoot);
  return [...new Set([...trackedSkills, ...localSkills])]
    .map((rel) => dirname(rel).replace(/\\/g, "/"))
    .sort();
}

async function evaluateSingleSkill(
  targetRoot: string,
  skillDirRel: string,
  strict: boolean,
): Promise<SkillAuditItem> {
  const slug = basename(skillDirRel);
  const sha256 = await computeSkillDigest(targetRoot, skillDirRel);
  const { blockers, warnings, estimatedTokens } = await scanSkillFiles(
    targetRoot,
    skillDirRel,
    slug,
  );
  const adapter = await readAdapterMeta(targetRoot, slug);

  let adapterStatus: SkillAuditItem["adapterStatus"] = "unapproved";
  if (!adapter.exists) {
    const msg = `skill '${slug}': unapproved (run SA_SKILL_AUDITOR, then 'dev-harness skill-audit --approve ${slug}')`;
    warnings.push(msg);
    if (strict) blockers.push(msg);
  } else if (adapter.status === "quarantined") {
    adapterStatus = "quarantined";
    blockers.push(
      `skill '${slug}': marked 'quarantined' in .harness/memory/skills/${slug}.adapter.md`,
    );
  } else if (adapter.sha256 !== sha256) {
    adapterStatus = "drifted";
    const msg = `skill '${slug}': SHA-256 changed since last approval (re-run SA_SKILL_AUDITOR and re-approve)`;
    warnings.push(msg);
    if (strict) blockers.push(msg);
  } else {
    adapterStatus = adapter.status ?? "approved";
  }

  if (adapter.exists && adapter.lines > ADAPTER_MAX_LINES) {
    warnings.push(
      `.harness/memory/skills/${slug}.adapter.md: ${adapter.lines} lines exceeds ${ADAPTER_MAX_LINES}-line adapter budget`,
    );
  }

  return { slug, skillDirRel, sha256, estimatedTokens, adapterStatus, blockers, warnings };
}

export async function auditInstalledSkills(
  targetRoot: string,
  options: { targetPath?: string; strict?: boolean } = {},
): Promise<SkillAuditSummary> {
  const dirs = await discoverSkillDirs(targetRoot, options.targetPath);
  const skills: SkillAuditItem[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];
  const strict = Boolean(options.strict);

  for (const dirRel of dirs) {
    const item = await evaluateSingleSkill(targetRoot, dirRel, strict);
    skills.push(item);
    blockers.push(...item.blockers);
    warnings.push(...item.warnings);
  }
  return { skills, blockers, warnings };
}

async function writeSkillAdapter(params: {
  targetRoot: string;
  item: SkillAuditItem;
  status: SkillApprovalStatus;
  todayIso: string;
}): Promise<string> {
  const { targetRoot, item, status, todayIso } = params;
  const rel = `.harness/memory/skills/${item.slug}.adapter.md`;
  const abs = join(targetRoot, rel);
  await mkdir(dirname(abs), { recursive: true });

  const file = Bun.file(abs);
  if (await file.exists()) {
    const existing = await file.text();
    const updated = existing
      .replace(/^skill_sha256:.*$/m, `skill_sha256: "${item.sha256}"`)
      .replace(/^status:.*$/m, `status: "${status}"`)
      .replace(/^approved_at:.*$/m, `approved_at: "${todayIso}"`);
    await Bun.write(abs, updated);
    return rel;
  }

  const content = `---
skill: "${item.slug}"
source_path: "${item.skillDirRel}/SKILL.md"
skill_sha256: "${item.sha256}"
status: "${status}"
approved_at: "${todayIso}"
---

# Skill Adapter: \`${item.slug}\`

- **Precedence:** Immutable harness contracts (\`STACK.md\`, \`ARCHITECTURE.md\`, \`DESIGN.md\`) always override conflicting skill guidance.
- **Overrides / Translations:** Document concise Bun/layer/security overrides here (keep <= 40 lines; record stack exceptions in \`docs/STACK_ADJUSTMENT.md\` with \`sunset_date\`).
`;
  await Bun.write(abs, content);
  return rel;
}

async function handleSkillApproval(params: {
  targetRoot: string;
  summary: SkillAuditSummary;
  approveSlug: string;
  status: SkillApprovalStatus;
  todayIso: string;
}): Promise<number> {
  const match = params.summary.skills.find((s) => s.slug === params.approveSlug);
  if (!match) {
    console.error(
      `Skill '${params.approveSlug}' not found under .agents/skills/ (local staging) or .harness/skills/ (tracked approved)`,
    );
    return 1;
  }
  if (params.status !== "quarantined" && match.blockers.length > 0) {
    console.error(
      `Cannot approve skill '${match.slug}': ${match.blockers.length} critical security blocker(s) detected.`,
    );
    for (const b of match.blockers) console.error(`  - ${b}`);
    return 1;
  }
  const rel = await writeSkillAdapter({
    targetRoot: params.targetRoot,
    item: match,
    status: params.status,
    todayIso: params.todayIso,
  });
  console.log(
    `Recorded ${params.status} adapter: ${rel} (sha256=${match.sha256.slice(0, 12)}...).`,
  );
  return 0;
}

function printSkillItemReport(item: SkillAuditItem): void {
  const tag = item.blockers.length > 0 ? "FAIL" : item.warnings.length > 0 ? "WARN" : "PASS";
  console.log(
    `  [${tag}] ${item.slug} (status=${item.adapterStatus}, ~${item.estimatedTokens} tok, sha=${item.sha256.slice(0, 10)})`,
  );
  for (const b of item.blockers) console.log(`         [BLOCK] ${b}`);
  for (const w of item.warnings) console.log(`         [WARN]  ${w}`);
}

export async function runSkillAudit(
  targetRoot: string,
  options: SkillAuditOptions = {},
): Promise<number> {
  const summary = await auditInstalledSkills(targetRoot, { targetPath: options.targetPath });
  const todayIso = options.todayIso ?? new Date().toISOString().slice(0, 10);

  if (options.approveSlug) {
    return handleSkillApproval({
      targetRoot,
      summary,
      approveSlug: options.approveSlug,
      status: options.status ?? "approved",
      todayIso,
    });
  }

  console.log(`Auditing installed skills in ${targetRoot} (${summary.skills.length} skill(s))\n`);
  if (summary.skills.length === 0) {
    console.log("  [PASS] No installed skills found under .agents/skills/.");
    return 0;
  }
  for (const item of summary.skills) printSkillItemReport(item);
  if (summary.blockers.length > 0) {
    console.error(`\nSkill Audit Result: FAIL (${summary.blockers.length} critical blocker(s)).`);
    return 1;
  }
  console.log(
    `\nSkill Audit Result: PASS (${summary.warnings.length} advisory warning(s); invoke SA_SKILL_AUDITOR for unapproved/drifted skills).`,
  );
  return 0;
}
