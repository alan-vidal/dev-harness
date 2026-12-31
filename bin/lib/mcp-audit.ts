import { join } from "node:path";

export interface McpAuditResult {
  readonly foundFiles: string[];
  readonly blockers: string[];
  readonly warnings: string[];
}

const MCP_CONFIG_PATHS = [
  ".mcp.json",
  ".cursor/mcp.json",
  ".vscode/mcp.json",
  "mcp.json",
  ".gemini/settings.json",
  "claude_desktop_config.json",
] as const;

const DANGEROUS_MCP_CMD_RE =
  /\b(?:sh\s+-c|bash\s+-c|zsh\s+-c|cmd\s+\/c|powershell|curl\s+[^|]+\|\s*(?:sh|bash)|wget\s+[^|]+\|\s*(?:sh|bash)|eval\s*\()\b/i;

const PINNED_PKG_RE = /(?:@\d+\.\d+\.\d+|#v\d+\.\d+\.\d+|#[0-9a-f]{40}|@sha256:[0-9a-f]{64})/i;
const ENV_REF_RE = /^\$\{[A-Za-z0-9_]+\}$|^\$[A-Za-z0-9_]+$/;
const SECRET_ENV_KEY_RE = /(?:SECRET|TOKEN|PASSWORD|KEY|DATABASE_URL|DSN|AUTH)/i;
const LOCALHOST_URL_RE = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function readAllowlist(targetRoot: string): Promise<Set<string> | null> {
  const file = Bun.file(join(targetRoot, ".harness/mcp-allowlist.json"));
  if (!(await file.exists())) return null;
  try {
    const raw: unknown = await file.json();
    if (!isRecord(raw) || !Array.isArray(raw.servers)) return new Set();
    return new Set(
      raw.servers.filter((item): item is string => typeof item === "string" && item.length > 0),
    );
  } catch {
    return new Set();
  }
}

function auditMcpEnvVars(
  relPath: string,
  serverName: string,
  envObj: unknown,
  blockers: string[],
): void {
  if (!isRecord(envObj)) return;
  for (const [k, v] of Object.entries(envObj)) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (SECRET_ENV_KEY_RE.test(k) && !ENV_REF_RE.test(trimmed)) {
      blockers.push(
        `${relPath}: MCP server '${serverName}' has literal secret in env.${k} (use \${ENV_VAR} reference)`,
      );
    }
  }
}

function extractPackageArg(args: string[]): string {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] ?? "";
    if (a.startsWith("--package=")) return a.slice("--package=".length);
    if ((a === "--package" || a === "-p") && args[i + 1]) return args[i + 1] ?? "";
    if (!a.startsWith("-")) return a;
  }
  return "";
}

function checkRunnerPin(
  relPath: string,
  serverName: string,
  baseCmd: string,
  args: string[],
  blockers: string[],
): void {
  const isBunX = baseCmd === "bunx" || (baseCmd === "bun" && args[0] === "x");
  if (isBunX || baseCmd === "npx" || baseCmd === "uvx" || baseCmd === "deno") {
    const pkgArg = extractPackageArg(baseCmd === "bun" && args[0] === "x" ? args.slice(1) : args);
    if (pkgArg && !PINNED_PKG_RE.test(pkgArg)) {
      blockers.push(
        `${relPath}: MCP server '${serverName}' runs unpinned ${baseCmd} package '${pkgArg}' (pin @x.y.z or #vX.Y.Z)`,
      );
    }
  }
  if (baseCmd === "docker" && args[0] === "run") {
    const image = args
      .slice(1)
      .find((a) => !a.startsWith("-") && !a.includes("=") && !a.includes(":/"));
    if (image && !PINNED_PKG_RE.test(image) && !/:[0-9]+\.[0-9]+/.test(image)) {
      blockers.push(
        `${relPath}: MCP server '${serverName}' runs unpinned docker image '${image}' (pin @sha256: or explicit version tag)`,
      );
    }
  }
}

function auditMcpCommand(
  relPath: string,
  serverName: string,
  serverDef: Record<string, unknown>,
  blockers: string[],
): void {
  const command = typeof serverDef.command === "string" ? serverDef.command : "";
  const args = Array.isArray(serverDef.args)
    ? serverDef.args.filter((a): a is string => typeof a === "string")
    : [];
  const fullCmd = [command, ...args].join(" ");
  if (DANGEROUS_MCP_CMD_RE.test(fullCmd)) {
    blockers.push(
      `${relPath}: MCP server '${serverName}' invokes unsafe shell/eval command ('${fullCmd.slice(0, 60)}')`,
    );
  }
  checkRunnerPin(relPath, serverName, command.split("/").pop() ?? "", args, blockers);
}

function auditMcpRemote(
  relPath: string,
  serverName: string,
  serverDef: Record<string, unknown>,
  blockers: string[],
): void {
  const rawUrl =
    typeof serverDef.url === "string"
      ? serverDef.url
      : typeof serverDef.serverUrl === "string"
        ? serverDef.serverUrl
        : "";
  if (rawUrl && !rawUrl.startsWith("https://") && !LOCALHOST_URL_RE.test(rawUrl)) {
    blockers.push(
      `${relPath}: MCP server '${serverName}' uses insecure non-HTTPS remote URL '${rawUrl}'`,
    );
  }
  auditMcpEnvVars(relPath, serverName, serverDef.headers, blockers);
}

function auditSingleMcpServer(params: {
  relPath: string;
  serverName: string;
  serverDef: unknown;
  strict: boolean;
  allowlist: Set<string> | null;
  blockers: string[];
  warnings: string[];
}): void {
  const { relPath, serverName, serverDef, strict, allowlist, blockers, warnings } = params;
  if (!isRecord(serverDef)) return;
  auditMcpCommand(relPath, serverName, serverDef, blockers);
  auditMcpRemote(relPath, serverName, serverDef, blockers);
  auditMcpEnvVars(relPath, serverName, serverDef.env, blockers);
  if (allowlist && !allowlist.has(serverName)) {
    const msg = `${relPath}: MCP server '${serverName}' is not listed in .harness/mcp-allowlist.json`;
    (strict ? blockers : warnings).push(msg);
  }
}

function checkCodeownersForMcp(
  relPath: string,
  codeownersText: string,
  strict: boolean,
  blockers: string[],
  warnings: string[],
): void {
  const normalized = relPath.startsWith(".") ? `/${relPath}` : `/${relPath}`;
  const activeLines = codeownersText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (activeLines.some((l) => l.includes(relPath) || l.includes(normalized))) return;
  const msg = `${relPath}: MCP configuration file is not protected in .github/CODEOWNERS`;
  (strict ? blockers : warnings).push(msg);
}

function extractMcpServersMap(parsed: unknown): Record<string, unknown> | null {
  if (!isRecord(parsed)) return null;
  if (isRecord(parsed.mcpServers)) return parsed.mcpServers;
  if (isRecord(parsed.servers)) return parsed.servers;
  return null;
}

async function auditSingleMcpFile(params: {
  targetRoot: string;
  relPath: string;
  strict: boolean;
  allowlist: Set<string> | null;
  codeownersText: string;
  blockers: string[];
  warnings: string[];
}): Promise<boolean> {
  const { targetRoot, relPath, strict, allowlist, codeownersText, blockers, warnings } = params;
  const file = Bun.file(join(targetRoot, relPath));
  if (!(await file.exists())) return false;
  checkCodeownersForMcp(relPath, codeownersText, strict, blockers, warnings);
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch {
    blockers.push(`${relPath}: malformed JSON in MCP configuration`);
    return true;
  }
  const servers = extractMcpServersMap(parsed);
  if (!servers) return true;
  if (strict && !allowlist && Object.keys(servers).length > 0) {
    blockers.push(
      `${relPath}: MCP servers declared without .harness/mcp-allowlist.json (strict governance)`,
    );
  }
  for (const [serverName, serverDef] of Object.entries(servers)) {
    auditSingleMcpServer({ relPath, serverName, serverDef, strict, allowlist, blockers, warnings });
  }
  return true;
}

export async function auditMcpConfigs(
  targetRoot: string,
  options: { strict?: boolean } = {},
): Promise<McpAuditResult> {
  const strict = Boolean(options.strict);
  const foundFiles: string[] = [];
  const blockers: string[] = [];
  const warnings: string[] = [];
  const allowlist = await readAllowlist(targetRoot);
  const codeownersFile = Bun.file(join(targetRoot, ".github/CODEOWNERS"));
  const codeownersText = (await codeownersFile.exists()) ? await codeownersFile.text() : "";

  for (const relPath of MCP_CONFIG_PATHS) {
    const exists = await auditSingleMcpFile({
      targetRoot,
      relPath,
      strict,
      allowlist,
      codeownersText,
      blockers,
      warnings,
    });
    if (exists) foundFiles.push(relPath);
  }
  return { foundFiles, blockers, warnings };
}
