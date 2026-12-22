import { basename, join, relative, resolve } from "node:path";
import { evaluateGitignoreDirectoryStatus, pathExists } from "./fs-ops.ts";
import {
  CHECKED_FRONTMATTER_KEYS,
  COLD_START_MAX_TOKENS,
  GOVERNANCE_FILES,
  LINE_BUDGETS,
  OPTIONAL_RUNTIME_ARTIFACTS,
  PROJECT_FILES,
  SCOPED_RULE_MAX_LINES,
  SERVICE_MAX_LOC,
  SVELTE_MAX_LOC,
} from "./manifest.ts";

interface FrontmatterReference {
  key: string;
  rawPath: string;
}

export interface CheckOptions {
  arch: boolean;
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
    if (commentIdx !== -1) {
      cleaned = cleaned.slice(0, commentIdx).trim();
    }
  }
  return cleaned;
}

function extractFrontmatterReferences(
  markdown: string,
): { hasFrontmatter: boolean; references: FrontmatterReference[] } {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { hasFrontmatter: false, references: [] };
  }
  const endMarkerIdx = normalized.indexOf("\n---", 4);
  if (endMarkerIdx === -1) {
    return { hasFrontmatter: false, references: [] };
  }

  const lines = normalized.slice(4, endMarkerIdx).split("\n");
  const references: FrontmatterReference[] = [];
  let activeTopKey: string | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }
    const topMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (topMatch) {
      const key = topMatch[1];
      const inlineValue = stripYamlValue(topMatch[2]);
      if (CHECKED_FRONTMATTER_KEYS.has(key)) {
        if (inlineValue.length > 0) {
          references.push({ key, rawPath: inlineValue });
          activeTopKey = null;
        } else {
          activeTopKey = key;
        }
      } else {
        activeTopKey = null;
      }
      continue;
    }

    if (activeTopKey && /^\s+/.test(line)) {
      const listMatch = line.match(/^\s+-\s+(.+)$/);
      if (listMatch) {
        const val = stripYamlValue(listMatch[1]);
        if (val.length > 0) {
          references.push({ key: activeTopKey, rawPath: val });
        }
        continue;
      }
      const mapMatch = line.match(/^\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
      if (mapMatch) {
        const val = stripYamlValue(mapMatch[2]);
        if (val.length > 0) {
          references.push({ key: `${activeTopKey}.${mapMatch[1]}`, rawPath: val });
        }
      }
    }
  }

  return { hasFrontmatter: true, references };
}

function shouldSkipReference(rawPath: string): boolean {
  if (!rawPath || /^(?:none|true|false|null|~)\b/i.test(rawPath)) {
    return true;
  }
  if (rawPath.includes("{{") || rawPath.includes("[")) {
    return true;
  }
  const candidate = rawPath.split(/\s+\(/)[0].trim();
  return OPTIONAL_RUNTIME_ARTIFACTS.has(basename(candidate));
}

async function checkRequiredFiles(targetRoot: string): Promise<string[]> {
  const missing: string[] = [];
  for (const relPath of [...GOVERNANCE_FILES, ...PROJECT_FILES]) {
    if (!(await Bun.file(join(targetRoot, relPath)).exists())) {
      missing.push(`Missing required file: ${relPath}`);
    }
  }
  return missing;
}

async function checkFrontmatterIntegrity(
  targetRoot: string,
): Promise<{ issues: string[]; audited: number; verified: number }> {
  const filesToAudit = new Set<string>([
    "AGENTS.md",
    "DESIGN.md",
    "docs/PRD.md",
    ".harness/AGENT.md",
    ".harness/AGENT_STATE.md",
    ".harness/memory/CURRENT_HANDOFF.md",
  ]);

  for (const pattern of [
    ".harness/contracts/*.md",
    ".harness/prompts/*.md",
    ".harness/memory/rules/*.md",
  ]) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      filesToAudit.add(match.replace(/\\/g, "/"));
    }
  }

  const issues: string[] = [];
  let audited = 0;
  let verified = 0;

  for (const relFile of [...filesToAudit].sort()) {
    const file = Bun.file(join(targetRoot, relFile));
    if (!(await file.exists())) {
      continue;
    }
    audited += 1;
    const { hasFrontmatter, references } = extractFrontmatterReferences(await file.text());
    if (!hasFrontmatter) {
      issues.push(`${relFile}: missing or malformed YAML frontmatter`);
      continue;
    }
    for (const ref of references) {
      if (shouldSkipReference(ref.rawPath)) {
        continue;
      }
      const cleanPath = ref.rawPath.split(/\s+\(/)[0].trim();
      const resolvedRef = resolve(targetRoot, cleanPath);
      if (relative(targetRoot, resolvedRef).startsWith("..")) {
        issues.push(`${relFile}: ${ref.key} -> ${ref.rawPath} escapes project root`);
        continue;
      }
      verified += 1;
      if (!(await pathExists(resolvedRef))) {
        issues.push(`${relFile}: ${ref.key} -> ${ref.rawPath} (target does not exist)`);
      }
    }
  }

  return { issues, audited, verified };
}

async function checkTokenBudgets(
  targetRoot: string,
): Promise<{ issues: string[]; coldStartTokens: number }> {
  const issues: string[] = [];
  let coldStartChars = 0;

  for (const [relPath, maxLines] of Object.entries(LINE_BUDGETS)) {
    const file = Bun.file(join(targetRoot, relPath));
    if (!(await file.exists())) {
      continue;
    }
    const text = await file.text();
    const lines = text.replace(/\r\n/g, "\n").split("\n").length;
    if (lines > maxLines) {
      issues.push(`${relPath}: ${lines} lines exceeds budget of ${maxLines} lines`);
    }
    if (relPath === "AGENTS.md" || relPath === ".harness/AGENT_STATE.md") {
      coldStartChars += text.length;
    }
  }

  for await (const match of new Bun.Glob(".harness/memory/rules/*.md").scan({ cwd: targetRoot })) {
    const relPath = match.replace(/\\/g, "/");
    const text = await Bun.file(join(targetRoot, relPath)).text();
    const lines = text.replace(/\r\n/g, "\n").split("\n").length;
    if (lines > SCOPED_RULE_MAX_LINES) {
      issues.push(`${relPath}: ${lines} lines exceeds scoped rule budget (${SCOPED_RULE_MAX_LINES})`);
    }
  }

  const coldStartTokens = Math.ceil(coldStartChars / 4);
  if (coldStartTokens > COLD_START_MAX_TOKENS) {
    issues.push(
      `Cold-start estimate (${coldStartTokens} tokens) exceeds ceiling of ${COLD_START_MAX_TOKENS} tokens`,
    );
  }

  return { issues, coldStartTokens };
}

function extractTsImports(source: string): string[] {
  const specifiers: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+["']([^"']+)["']/g;
  for (const match of source.matchAll(regex)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function extractGoImports(source: string): string[] {
  const imports: string[] = [];
  const singleRegex = /^\s*import\s+(?:[A-Za-z0-9_.]+\s+)?"([^"]+)"/gm;
  for (const match of source.matchAll(singleRegex)) {
    imports.push(match[1]);
  }
  const blockRegex = /import\s*\(([\s\S]*?)\)/g;
  for (const block of source.matchAll(blockRegex)) {
    for (const line of block[1].split("\n")) {
      const m = line.match(/"([^"]+)"/);
      if (m) {
        imports.push(m[1]);
      }
    }
  }
  return imports;
}

function detectModuleCycles(graph: Map<string, Set<string>>): string[] {
  const visited = new Set<string>();
  const stack = new Set<string>();
  const cycles: string[] = [];

  function dfs(node: string, path: string[]): void {
    visited.add(node);
    stack.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!visited.has(next)) {
        dfs(next, [...path, next]);
      } else if (stack.has(next)) {
        cycles.push(`Circular module dependency: ${[...path, next].join(" -> ")}`);
      }
    }
    stack.delete(node);
  }

  for (const mod of graph.keys()) {
    if (!visited.has(mod)) {
      dfs(mod, [mod]);
    }
  }
  return cycles;
}

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "OpenAI/API key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: "GitHub token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "Postgres credential URI", regex: /\bpostgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/ },
  { label: "Private key block", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

async function scanTypeScriptBoundaries(
  targetRoot: string,
  issues: string[],
  warnings: string[],
  graph: Map<string, Set<string>>,
): Promise<number> {
  let scanned = 0;

  for (const pattern of [
    "src/**/*.{ts,js,svelte}",
    "modules/**/*.{ts,js,svelte}",
    "shared/**/*.{ts,js}",
  ]) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      const relPath = match.replace(/\\/g, "/");
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) {
        continue;
      }
      scanned += 1;
      const content = await Bun.file(join(targetRoot, relPath)).text();
      const lineCount = content.replace(/\r\n/g, "\n").split("\n").length;
      const imports = extractTsImports(content);
      const ownerMatch = relPath.match(/^modules\/([^/]+)\//);
      const ownerModule = ownerMatch ? ownerMatch[1] : null;
      const isClientFile =
        relPath.endsWith(".svelte") ||
        (ownerModule !== null &&
          (relPath === `modules/${ownerModule}/client.ts` ||
            relPath.startsWith(`modules/${ownerModule}/ui/`)));

      if (ownerModule && !graph.has(ownerModule)) {
        graph.set(ownerModule, new Set());
      }

      for (const spec of imports) {
        const deepMatch = spec.match(/(?:\$?modules|\.\.)\/([^/]+)\/(domain|application|infrastructure)(?:\/|$)/);
        if (deepMatch && deepMatch[1] !== ownerModule) {
          issues.push(`${relPath}: forbidden deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`);
        }
        const targetModMatch = spec.match(/(?:\$modules|\.\.\/\.\.)\/([^/'"]+)/);
        if (ownerModule && targetModMatch && targetModMatch[1] !== ownerModule) {
          graph.get(ownerModule)?.add(targetModMatch[1]);
        }
        if (relPath.startsWith("src/") && /^drizzle-orm(?:\/|$)/.test(spec)) {
          issues.push(`${relPath}: forbidden ORM import in src/ delivery layer (${spec})`);
        }
        if (
          ownerModule &&
          relPath.startsWith(`modules/${ownerModule}/domain/`) &&
          /(?:infrastructure|drizzle-orm|\$src|src\/|\$app\/|\$env\/)/.test(spec)
        ) {
          issues.push(`${relPath}: domain layer must not import infrastructure/ORM/src/framework (${spec})`);
        }
        if (isClientFile && /(?:\/application\/|\/infrastructure\/)/.test(spec)) {
          issues.push(`${relPath}: client/UI layer must not import application or infrastructure (${spec})`);
        }
        if (isClientFile && /^\$modules\/[^/'"]+$/.test(spec)) {
          issues.push(`${relPath}: client/UI file must import from '${spec}/client', not server barrel '${spec}'`);
        }
      }

      if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(content)) {
        issues.push(`${relPath}: empty catch block detected (use structured logger or typed error)`);
      }
      if (
        ownerModule &&
        relPath.startsWith(`modules/${ownerModule}/domain/`) &&
        /\bprocess\.env\b/.test(content)
      ) {
        issues.push(`${relPath}: domain layer must not access process.env directly`);
      }
      if (
        !relPath.startsWith("shared/logger/") &&
        !relPath.endsWith("/seed.ts") &&
        /\bconsole\.(?:log|error|warn|debug|info)\s*\(/.test(content)
      ) {
        issues.push(`${relPath}: direct console.* call in production code (use shared/logger/)`);
      }
      if (
        relPath !== "modules/core/domain/rbac.ts" &&
        /\broles\.includes\s*\(\s*["'](?:admin|super_admin|superadmin|root)["']\s*\)/.test(content)
      ) {
        issues.push(`${relPath}: hardcoded role check detected (use requirePermission/hasPermission)`);
      }
      if (
        /\bprocess\.env\.[A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN|DATABASE_URL)\s*(?:\|\||\?\?)\s*["'][^"']+["']/.test(
          content,
        )
      ) {
        issues.push(`${relPath}: hardcoded secret fallback detected (validate fail-fast in shared/config/env.ts)`);
      }
      if (relPath.endsWith(".svelte") && /\{@html\s+(?![^}]*(?:sanitize|DOMPurify))/.test(content)) {
        issues.push(`${relPath}: unsanitized {@html} detected (potential XSS; sanitize explicitly)`);
      }
      if (/sql\.raw\s*\(\s*`[^`]*\$\{/.test(content)) {
        issues.push(`${relPath}: interpolated template inside sql.raw() detected (use parameterized SQL)`);
      }
      if (/\.keys\s*\(\s*["'][^"']*\*[^"']*["']\s*\)|\bKEYS\s+\*/.test(content)) {
        issues.push(`${relPath}: wildcard cache KEYS * / .keys('*') detected (blocks Valkey; use namespace versioning)`);
      }
      if (
        /\b(?:requirePermission|ActorContext)\b/.test(content) &&
        /Cache-Control["']?\s*[:,]\s*["'][^"']*\bpublic\b/i.test(content)
      ) {
        warnings.push(`${relPath}: Cache-Control 'public' detected alongside auth/RBAC context (use 'private, no-store')`);
      }
      for (const secret of SECRET_PATTERNS) {
        if (secret.regex.test(content)) {
          issues.push(`${relPath}: potential literal ${secret.label} detected in source code`);
        }
      }

      if (
        ownerModule &&
        relPath.startsWith(`modules/${ownerModule}/application/`) &&
        relPath.endsWith(".ts") &&
        lineCount > SERVICE_MAX_LOC
      ) {
        warnings.push(`${relPath}: ${lineCount} LOC exceeds soft service ceiling (${SERVICE_MAX_LOC} LOC)`);
      }
      if (relPath.endsWith(".svelte") && lineCount > SVELTE_MAX_LOC) {
        warnings.push(`${relPath}: ${lineCount} LOC exceeds soft Svelte ceiling (${SVELTE_MAX_LOC} LOC)`);
      }
    }
  }

  return scanned;
}

async function scanGoBoundaries(
  targetRoot: string,
  issues: string[],
  graph: Map<string, Set<string>>,
): Promise<number> {
  let scanned = 0;

  for (const pattern of ["internal/modules/**/*.go", "internal/transport/**/*.go"]) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      const relPath = match.replace(/\\/g, "/");
      if (relPath.endsWith("_test.go")) {
        continue;
      }
      scanned += 1;
      const content = await Bun.file(join(targetRoot, relPath)).text();
      const imports = extractGoImports(content);
      const ownerMatch = relPath.match(/^internal\/modules\/([^/]+)\//);
      const ownerModule = ownerMatch ? ownerMatch[1] : null;
      const graphKey = ownerModule ? `go:${ownerModule}` : null;

      if (graphKey && !graph.has(graphKey)) {
        graph.set(graphKey, new Set());
      }

      for (const spec of imports) {
        const deepMatch = spec.match(/internal\/modules\/([^/]+)\/(domain|application|infrastructure)(?:\/|$)/);
        if (deepMatch && deepMatch[1] !== ownerModule) {
          issues.push(`${relPath}: forbidden Go deep import into module '${deepMatch[1]}/${deepMatch[2]}' (${spec})`);
        }
        const targetModMatch = spec.match(/internal\/modules\/([^/]+)(?:\/|$)/);
        if (graphKey && targetModMatch && targetModMatch[1] !== ownerModule) {
          graph.get(graphKey)?.add(`go:${targetModMatch[1]}`);
        }
        if (
          relPath.startsWith("internal/transport/") &&
          /(?:github\.com\/jackc\/pgx|^database\/sql$)/.test(spec)
        ) {
          issues.push(`${relPath}: forbidden DB driver import in internal/transport/ (${spec})`);
        }
        if (
          ownerModule &&
          relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
          /(?:\/infrastructure(?:\/|$)|internal\/transport|github\.com\/jackc\/pgx|^database\/sql$)/.test(spec)
        ) {
          issues.push(`${relPath}: Go domain layer must not import infrastructure/DB/transport (${spec})`);
        }
      }

      if (
        ownerModule &&
        relPath.startsWith(`internal/modules/${ownerModule}/domain/`) &&
        /\bos\.Getenv\s*\(/.test(content)
      ) {
        issues.push(`${relPath}: Go domain layer must not call os.Getenv directly`);
      }
    }
  }

  return scanned;
}

async function runAstGrepScan(
  targetRoot: string,
): Promise<{ status: "pass" | "fail" | "skipped"; issues: string[]; reason?: string }> {
  const sgConfigPath = join(targetRoot, ".harness/rules/sgconfig.yml");
  if (!(await Bun.file(sgConfigPath).exists())) {
    return { status: "skipped", issues: [], reason: "no .harness/rules/sgconfig.yml" };
  }

  const sgBin = Bun.which("sg");
  if (!sgBin) {
    return {
      status: "skipped",
      issues: [],
      reason: "ast-grep (sg) not in PATH; install or run via `bunx @ast-grep/cli`",
    };
  }

  const proc = Bun.spawn([sgBin, "scan", "--config", sgConfigPath, targetRoot], {
    cwd: targetRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode === 0) {
    return { status: "pass", issues: [] };
  }

  const output = `${stdout}\n${stderr}`.trim();
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 20);
  return {
    status: "fail",
    issues: lines.length > 0 ? lines : [`ast-grep exited with code ${exitCode}`],
  };
}

async function checkArchitectureBoundaries(
  targetRoot: string,
): Promise<{ issues: string[]; warnings: string[]; scannedFiles: number }> {
  const issues: string[] = [];
  const warnings: string[] = [];
  const moduleGraph = new Map<string, Set<string>>();

  const tsCount = await scanTypeScriptBoundaries(targetRoot, issues, warnings, moduleGraph);
  const goCount = await scanGoBoundaries(targetRoot, issues, moduleGraph);
  issues.push(...detectModuleCycles(moduleGraph));

  return { issues, warnings, scannedFiles: tsCount + goCount };
}

async function checkWikiIntegrity(
  targetRoot: string,
): Promise<{ issues: string[]; checkedLinks: number; scannedFiles: number }> {
  const issues: string[] = [];
  let checkedLinks = 0;
  let scannedFiles = 0;

  const wikiIndexFile = Bun.file(join(targetRoot, "docs/wiki/index.md"));
  if (await wikiIndexFile.exists()) {
    const indexText = await wikiIndexFile.text();
    const linkRegex = /\[[^\]]+\]\((\.?\/?[^)#\s]+\.md)\)/g;
    for (const match of indexText.matchAll(linkRegex)) {
      const linkTarget = match[1];
      if (/^https?:\/\//i.test(linkTarget)) {
        continue;
      }
      checkedLinks += 1;
      const resolvedLink = resolve(join(targetRoot, "docs/wiki"), linkTarget);
      if (relative(targetRoot, resolvedLink).startsWith("..")) {
        issues.push(`docs/wiki/index.md: link '${linkTarget}' escapes project root`);
      } else if (!(await pathExists(resolvedLink))) {
        issues.push(`docs/wiki/index.md: broken wiki link '${linkTarget}'`);
      }
    }
  }

  for (const pattern of ["docs/wiki/**/*.md", "docs/raw/public/**/*"]) {
    for await (const match of new Bun.Glob(pattern).scan({ cwd: targetRoot })) {
      const relPath = match.replace(/\\/g, "/");
      const file = Bun.file(join(targetRoot, relPath));
      if (!(await file.exists())) {
        continue;
      }
      scannedFiles += 1;
      const content = await file.text();
      for (const secret of SECRET_PATTERNS) {
        if (secret.regex.test(content)) {
          issues.push(`${relPath}: potential ${secret.label} detected in Git-tracked wiki/raw file`);
        }
      }
    }
  }

  return { issues, checkedLinks, scannedFiles };
}

function reportSection(label: string, passMsg: string, issues: string[], failures: string[]): void {
  if (issues.length === 0) {
    console.log(`  [PASS] ${label} (${passMsg})`);
    return;
  }
  console.log(`  [FAIL] ${label} (${issues.length} issue(s))`);
  for (const issue of issues) {
    console.log(`         - ${issue}`);
    failures.push(issue);
  }
}

export async function runCheck(
  targetRoot: string,
  version: string,
  options: CheckOptions,
): Promise<number> {
  console.log(`Checking dev-harness v${version} integrity in ${targetRoot}\n`);
  const failures: string[] = [];

  const missingFiles = await checkRequiredFiles(targetRoot);
  reportSection(
    "Required files",
    `${GOVERNANCE_FILES.length} governance + ${PROJECT_FILES.length} project/memory anchors`,
    missingFiles,
    failures,
  );

  const fm = await checkFrontmatterIntegrity(targetRoot);
  reportSection(
    "Frontmatter path integrity",
    `${fm.verified} static references verified across ${fm.audited} files`,
    fm.issues,
    failures,
  );

  const budgets = await checkTokenBudgets(targetRoot);
  reportSection(
    "Token & line budgets",
    `cold-start ~${budgets.coldStartTokens}/${COLD_START_MAX_TOKENS} tokens`,
    budgets.issues,
    failures,
  );

  const gitignoreFile = Bun.file(join(targetRoot, ".gitignore"));
  if (await gitignoreFile.exists()) {
    const text = await gitignoreFile.text();
    const giIssues: string[] = [];
    if (!evaluateGitignoreDirectoryStatus(text, ".agents")) {
      giIssues.push(".gitignore must exclude `.agents/`");
    }
    if (evaluateGitignoreDirectoryStatus(text, ".harness")) {
      giIssues.push(".gitignore excludes `.harness/`, which must stay tracked in Git");
    }
    const hasPrivateRawFiles =
      (await Array.fromAsync(new Bun.Glob("docs/raw/private/**/*").scan({ cwd: targetRoot }))).length > 0;
    if (hasPrivateRawFiles && !evaluateGitignoreDirectoryStatus(text, "docs/raw/private")) {
      giIssues.push(".gitignore must exclude `docs/raw/private/` (contains private/PII raw sources)");
    }
    if (
      (await Bun.file(join(targetRoot, ".env")).exists()) &&
      !evaluateGitignoreDirectoryStatus(text, ".env")
    ) {
      giIssues.push(".gitignore must exclude `.env` (never commit environment secrets)");
    }
    reportSection(".gitignore policy", ".agents/ ignored, .harness/ tracked", giIssues, failures);
  } else {
    console.log("  [WARN] .gitignore not found (ensure `.agents/` and `docs/raw/private/` are ignored and `.harness/` tracked)");
  }

  if (await pathExists(join(targetRoot, "docs/wiki"))) {
    const wiki = await checkWikiIntegrity(targetRoot);
    reportSection(
      "Domain wiki integrity (L3)",
      `${wiki.checkedLinks} link(s) and ${wiki.scannedFiles} file(s) scanned, 0 secrets`,
      wiki.issues,
      failures,
    );
  }

  const hasModules =
    (await pathExists(join(targetRoot, "modules"))) ||
    (await pathExists(join(targetRoot, "internal/modules")));

  if (options.arch || hasModules) {
    const arch = await checkArchitectureBoundaries(targetRoot);
    reportSection(
      "Architecture boundaries (--arch)",
      `${arch.scannedFiles} source file(s) verified, DAG acyclic`,
      arch.issues,
      failures,
    );
    if (arch.warnings.length > 0) {
      console.log(`  [WARN] Soft architecture & caching warnings (${arch.warnings.length} item(s))`);
      for (const warn of arch.warnings) {
        console.log(`         - ${warn}`);
      }
    }

    const sgResult = await runAstGrepScan(targetRoot);
    if (sgResult.status === "pass") {
      console.log("  [PASS] ast-grep YAML rules (.harness/rules/sgconfig.yml)");
    } else if (sgResult.status === "fail") {
      reportSection("ast-grep YAML rules", "", sgResult.issues, failures);
    } else {
      console.log(`  [WARN] ast-grep YAML rules skipped (${sgResult.reason})`);
    }
  }

  if (failures.length > 0) {
    console.error(`\nResult: FAIL (${failures.length} issue(s) detected).`);
    return 1;
  }

  console.log("\nResult: PASS (all harness checks green).");
  return 0;
}
