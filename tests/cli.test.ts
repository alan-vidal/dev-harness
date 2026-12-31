import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI_PATH = resolve(import.meta.dir, "../bin/cli.ts");
const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `dev-harness-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

async function runCli(
  args: string[],
  cwd: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["bun", CLI_PATH, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("dev-harness CLI", () => {
  test("install creates governance, memory, and ast-grep files and passes check", async () => {
    const dir = await createTempDir("install");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n.env\n");

    const installRes = await runCli(["install"], dir);
    expect(installRes.exitCode).toBe(0);
    expect(await Bun.file(join(dir, "AGENTS.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/AGENT_STATE.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/prompts/SA_BUILDER.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/prompts/SA_AUDITOR.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/manifest.lock.json")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "CLAUDE.md")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".harness/sgconfig.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, "lefthook.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".github/workflows/ci.yml")).exists()).toBe(true);
    expect(await Bun.file(join(dir, ".github/CODEOWNERS")).exists()).toBe(true);

    const checkRes = await runCli(["check"], dir);
    expect(checkRes.exitCode).toBe(0);
    expect(checkRes.stdout).toContain("Result: PASS");
  });

  test("update --local refreshes governance files while preserving project & memory files", async () => {
    const dir = await createTempDir("update");
    await runCli(["install"], dir);

    const customState = "---\nname: custom-state\n---\n# Custom State\n";
    await Bun.write(join(dir, ".harness/AGENT_STATE.md"), customState);
    await Bun.write(join(dir, ".harness/memory/DECISIONS.md"), "# Kept Decision\n");
    await Bun.write(join(dir, "AGENTS.md"), "# Corrupted\n");

    const updateRes = await runCli(["update", "--local"], dir);
    expect(updateRes.exitCode).toBe(0);
    expect(await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text()).toBe(customState);
    expect(await Bun.file(join(dir, ".harness/memory/DECISIONS.md")).text()).toBe(
      "# Kept Decision\n",
    );
    expect(await Bun.file(join(dir, "AGENTS.md")).text()).toContain("Layer-Aware Triage Gate");
  });

  test("check fails on line budget overflow and forbidden .gitignore rule", async () => {
    const dir = await createTempDir("budget");
    await runCli(["install"], dir);
    await Bun.write(join(dir, ".gitignore"), ".harness/\n");
    const bloatedAgents = `---\nname: test\n---\n${"line\n".repeat(70)}`;
    await Bun.write(join(dir, "AGENTS.md"), bloatedAgents);

    const checkRes = await runCli(["check"], dir);
    expect(checkRes.exitCode).toBe(1);
    expect(checkRes.stdout).toContain("exceeds budget of 60 lines");
    expect(checkRes.stdout).toContain(".gitignore excludes `.harness/`");
  });

  test("check --arch passes on clean modular monolith and generates repo_map via map", async () => {
    const dir = await createTempDir("arch-clean");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await runCli(["install"], dir);

    await mkdir(join(dir, "modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "modules/billing/ui"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await mkdir(join(dir, "src/routes"), { recursive: true });

    await Bun.write(
      join(dir, "modules/billing/domain/model.ts"),
      "export interface Invoice { id: string; amount: number; }\n",
    );
    await Bun.write(
      join(dir, "modules/billing/index.ts"),
      "export function getInvoiceById(id: string) { return { id }; }\n",
    );
    await Bun.write(
      join(dir, "modules/billing/client.ts"),
      "export const InvoiceBadge = 'InvoiceBadge';\n",
    );
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import { getInvoiceById } from "$modules/billing";\nexport function getOrder() { return getInvoiceById("1"); }\n',
    );
    await Bun.write(
      join(dir, "src/routes/+page.server.ts"),
      'import { getOrder } from "$modules/orders";\nexport const load = () => getOrder();\n',
    );

    const archRes = await runCli(["check", "--arch"], dir);
    expect(archRes.exitCode).toBe(0);
    expect(archRes.stdout).toContain("[PASS] Architecture boundaries (--arch)");

    const mapRes = await runCli(["map"], dir);
    expect(mapRes.exitCode).toBe(0);
    const repoMap = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(repoMap).toContain("`billing`");
    expect(repoMap).toContain("getInvoiceById");
    expect(repoMap).toContain("InvoiceBadge");
    expect(repoMap).toContain("src/routes/+page.server.ts");
  });

  test("check --arch catches deep imports, ORM in src/, domain leaks, cycles, and empty catch", async () => {
    const dir = await createTempDir("arch-dirty");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await runCli(["install"], dir);

    await mkdir(join(dir, "modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "modules/billing/ui"), { recursive: true });
    await mkdir(join(dir, "modules/orders"), { recursive: true });
    await mkdir(join(dir, "src/routes"), { recursive: true });

    await Bun.write(
      join(dir, "src/routes/+server.ts"),
      'import { eq } from "drizzle-orm";\nimport { repo } from "$modules/billing/infrastructure/repo";\nexport const GET = () => ({ eq, repo });\n',
    );
    await Bun.write(
      join(dir, "modules/billing/domain/model.ts"),
      'import { db } from "../infrastructure/db";\nexport const secret = process.env.SECRET;\nexport const x = db;\n',
    );
    await Bun.write(
      join(dir, "modules/billing/ui/Widget.ts"),
      'import { useCase } from "../application/pay";\nexport const w = useCase;\n',
    );
    await Bun.write(
      join(dir, "modules/billing/index.ts"),
      'import { getOrder } from "$modules/orders";\nexport function b() { try { return getOrder(); } catch (e) {} }\n',
    );
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import { b } from "$modules/billing";\nexport function getOrder() { return b(); }\n',
    );

    const archRes = await runCli(["check", "--arch"], dir);
    expect(archRes.exitCode).toBe(1);
    expect(archRes.stdout).toContain("forbidden ORM import in src/");
    expect(archRes.stdout).toContain("forbidden deep import into module 'billing/infrastructure'");
    expect(archRes.stdout).toContain(
      "domain layer must not import infrastructure/ORM/src/framework",
    );
    expect(archRes.stdout).toContain("domain layer must not access process.env/Bun.env directly");
    expect(archRes.stdout).toContain(
      "client/UI layer must not import application or infrastructure",
    );
    expect(archRes.stdout).toContain("empty catch block detected");
    expect(archRes.stdout).toContain("Circular module dependency");
  });

  test("check --arch enforces Level 2 security guardrails (svelte barrel, RBAC, console, secrets) and LOC warnings", async () => {
    const dir = await createTempDir("l2-guardrails");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await runCli(["install"], dir);

    await mkdir(join(dir, "modules/billing/application"), { recursive: true });
    await mkdir(join(dir, "modules/core/domain"), { recursive: true });
    await mkdir(join(dir, "shared/crypto"), { recursive: true });
    await mkdir(join(dir, "shared/logger"), { recursive: true });
    await mkdir(join(dir, "src/routes"), { recursive: true });

    // Allowed exceptions: rbac.ts and shared/logger
    await Bun.write(
      join(dir, "modules/core/domain/rbac.ts"),
      'export const isSuper = (roles: string[]) => roles.includes("super_admin");\n',
    );
    await Bun.write(
      join(dir, "shared/logger/index.ts"),
      "export const logInfo = (msg: string) => console.log(msg);\n",
    );

    // Violations
    await Bun.write(
      join(dir, "src/routes/+page.svelte"),
      '<script lang="ts">\nimport { getInvoice } from "$modules/billing";\nconsole.log(getInvoice);\n</script>\n',
    );
    await Bun.write(
      join(dir, "modules/billing/application/service.ts"),
      'export function pay(roles: string[]) { if (roles.includes("admin")) return true; return false; }\n' +
        "// pad\n".repeat(510),
    );
    await Bun.write(
      join(dir, "shared/crypto/cipher.ts"),
      'export const key = process.env.APP_ENCRYPTION_KEY || "dev-local-secret";\n',
    );

    const archRes = await runCli(["check", "--arch"], dir);
    expect(archRes.exitCode).toBe(1);
    expect(archRes.stdout).toContain(
      "must import from '$modules/billing/client', not server barrel '$modules/billing'",
    );
    expect(archRes.stdout).toContain("direct console.* call in production code");
    expect(archRes.stdout).toContain("hardcoded role check detected");
    expect(archRes.stdout).toContain("hardcoded secret fallback detected");
    expect(archRes.stdout).toContain("exceeds soft service ceiling (500 LOC)");
    expect(archRes.stdout).not.toContain("modules/core/domain/rbac.ts");
    expect(archRes.stdout).not.toContain("shared/logger/index.ts");
  });

  test("doctor warns on missing strict tsconfig.json and biome.json rules", async () => {
    const dir = await createTempDir("doctor-configs");
    await runCli(["install"], dir);
    await Bun.write(join(dir, "tsconfig.json"), '{"compilerOptions":{"strict":true}}\n');
    await Bun.write(join(dir, "biome.json"), '{"linter":{"rules":{}}}\n');

    const doctorRes = await runCli(["doctor"], dir);
    expect(doctorRes.exitCode).toBe(0);
    expect(doctorRes.stdout).toContain(
      "tsconfig.json missing strict flags: noUncheckedIndexedAccess",
    );
    expect(doctorRes.stdout).toContain("biome.json missing recommended rules: noExplicitAny");
  });

  test("doctor enforces vite-plus XOR rule (fails if biome.json coexists)", async () => {
    const dir = await createTempDir("doctor-vite-plus");
    await runCli(["install"], dir);
    const state = (await Bun.file(join(dir, ".harness/AGENT_STATE.md")).text()).replace(
      'toolchain_profile: "[bun-biome | vite-plus]"',
      'toolchain_profile: "vite-plus"',
    );
    await Bun.write(join(dir, ".harness/AGENT_STATE.md"), state);
    await Bun.write(join(dir, "vite.config.ts"), "export default {};\n");
    await Bun.write(join(dir, "biome.json"), "{}\n");

    const failRes = await runCli(["doctor"], dir);
    expect(failRes.exitCode).toBe(1);
    expect(failRes.stdout).toContain("Active toolchain profile (vite-plus");
    expect(failRes.stdout).toContain("XOR rule: remove biome.json");

    await rm(join(dir, "biome.json"));
    const passRes = await runCli(["doctor"], dir);
    expect(passRes.exitCode).toBe(0);
    expect(passRes.stdout).toContain("Static config baseline (vite-plus)");
  });

  test("check validates docs/wiki links, scans secrets, and guards docs/raw/private", async () => {
    const dir = await createTempDir("wiki-check");
    await runCli(["install"], dir);
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");

    await mkdir(join(dir, "docs/wiki/payroll"), { recursive: true });
    await mkdir(join(dir, "docs/raw/private"), { recursive: true });
    await Bun.write(
      join(dir, "docs/wiki/index.md"),
      "---\nname: domain-wiki-index\n---\n| Topic | Article |\n| :--- | :--- |\n| payroll | [Rules](./payroll/missing.md) |\n",
    );
    await Bun.write(
      join(dir, "docs/wiki/payroll/leaked.md"),
      "# Leak\nConnection: postgres://admin:supersecret@db.internal:5432/prod\n",
    );
    await Bun.write(join(dir, "docs/raw/private/client-pii.txt"), "private data\n");

    const failRes = await runCli(["check"], dir);
    expect(failRes.exitCode).toBe(1);
    expect(failRes.stdout).toContain("broken wiki link './payroll/missing.md'");
    expect(failRes.stdout).toContain("potential literal Postgres credential URI detected");
    expect(failRes.stdout).toContain(".gitignore must exclude `docs/raw/private/`");
  });

  test("check --arch catches unsanitized {@html}, sql.raw interpolation, literal secrets, and unignored .env", async () => {
    const dir = await createTempDir("shift-left-sec");
    await runCli(["install"], dir);
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await Bun.write(join(dir, ".env"), "SECRET=abc\n");

    await mkdir(join(dir, "src/routes"), { recursive: true });
    await mkdir(join(dir, "modules/users/infrastructure"), { recursive: true });

    await Bun.write(join(dir, "src/routes/Safe.svelte"), "<div>{@html sanitizeHtml(bio)}</div>\n");
    await Bun.write(join(dir, "src/routes/Unsafe.svelte"), "<div>{@html userBio}</div>\n");
    await Bun.write(
      join(dir, "modules/users/infrastructure/repository.ts"),
      `export const q = (id: string) => sql.raw(\`SELECT * FROM users WHERE id = \${"$"}{id}\`);\n`,
    );
    const fakeKey = `${"sk"}-1234567890abcdefghijklmnop`;
    await Bun.write(join(dir, "src/routes/leak.ts"), `export const apiKey = "${fakeKey}";\n`);

    const res = await runCli(["check", "--arch"], dir);
    expect(res.exitCode).toBe(1);
    expect(res.stdout).toContain("unsanitized {@html} detected");
    expect(res.stdout).not.toContain("Safe.svelte");
    expect(res.stdout).toContain("interpolated template inside sql.raw() detected");
    expect(res.stdout).toContain("potential literal OpenAI/API key detected in source code");
    expect(res.stdout).toContain(".gitignore must exclude `.env`");
  });

  test("check --arch catches wildcard cache KEYS * and warns on public Cache-Control in auth routes", async () => {
    const dir = await createTempDir("cache-guardrails");
    await runCli(["install"], dir);
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");

    await mkdir(join(dir, "shared/cache"), { recursive: true });
    await mkdir(join(dir, "src/routes/admin"), { recursive: true });

    await Bun.write(
      join(dir, "shared/cache/valkey.ts"),
      'export async function clearAll(client: { keys: (p: string) => Promise<string[]> }) { return client.keys("t:*"); }\n',
    );
    await Bun.write(
      join(dir, "src/routes/admin/+server.ts"),
      'export function GET(actor: ActorContext) { requirePermission(actor, "admin:read"); return new Response("ok", { headers: { "Cache-Control": "public, max-age=60" } }); }\n',
    );

    const res = await runCli(["check", "--arch"], dir);
    expect(res.exitCode).toBe(1);
    expect(res.stdout).toContain("wildcard cache KEYS * / .keys('*') detected");
    expect(res.stdout).toContain("Cache-Control 'public' detected alongside auth/RBAC context");
  });

  test("doctor validates .env parity and learn detects promotion candidates", async () => {
    const dir = await createTempDir("doctor-learn");
    await runCli(["install"], dir);

    await Bun.write(join(dir, ".env.example"), "DATABASE_URL=\nJWT_SECRET=\n");
    await Bun.write(join(dir, ".env"), "DATABASE_URL=postgres://localhost/db\n");

    const doctorFail = await runCli(["doctor"], dir);
    expect(doctorFail.exitCode).toBe(1);
    expect(doctorFail.stdout).toContain("JWT_SECRET");

    await Bun.write(join(dir, ".env"), "DATABASE_URL=postgres://localhost/db\nJWT_SECRET=abc\n");
    const doctorPass = await runCli(["doctor"], dir);
    expect(doctorPass.exitCode).toBe(0);
    expect(doctorPass.stdout).toContain("Doctor Result: PASS");

    await Bun.write(
      join(dir, ".harness/memory/lessons.jsonl"),
      `${JSON.stringify({
        id: "L-001",
        layer: "persistence",
        trigger: "missing-batch",
        anti_pattern: "N+1 facade calls in loop",
        pattern: "Use getByIds batch query",
        count: 3,
        status: "active",
        promotion_target: "scoped-rule",
      })}\n`,
    );

    const learnRes = await runCli(["learn"], dir);
    expect(learnRes.exitCode).toBe(0);
    expect(learnRes.stdout).toContain("Ready to promote (count >= 2): 1");
    expect(learnRes.stdout).toContain("[L-001]");
  });

  test("check --arch and map support clean Go Level 3 modular monolith", async () => {
    const dir = await createTempDir("go-l3-clean");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await runCli(["install"], dir);

    await mkdir(join(dir, "internal/modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders"), { recursive: true });
    await mkdir(join(dir, "internal/transport/http"), { recursive: true });

    await Bun.write(
      join(dir, "internal/modules/billing/domain/invoice.go"),
      "package domain\n\ntype Invoice struct { ID string }\n",
    );
    await Bun.write(
      join(dir, "internal/modules/billing/facade.go"),
      "package billing\n\nfunc GetInvoiceByID(id string) string { return id }\n",
    );
    await Bun.write(
      join(dir, "internal/modules/orders/facade.go"),
      'package orders\n\nimport "app/internal/modules/billing"\n\nfunc CreateOrder() string { return billing.GetInvoiceByID("1") }\n',
    );
    await Bun.write(
      join(dir, "internal/transport/http/orders_handler.go"),
      'package http\n\nimport "app/internal/modules/orders"\n\nfunc HandleOrder() string { return orders.CreateOrder() }\n',
    );

    const archRes = await runCli(["check", "--arch"], dir);
    expect(archRes.exitCode).toBe(0);
    expect(archRes.stdout).toContain("[PASS] Architecture boundaries (--arch)");
    expect(archRes.stdout).toMatch(/ast-grep YAML rules/);

    const mapRes = await runCli(["map"], dir);
    expect(mapRes.exitCode).toBe(0);
    const repoMap = await Bun.file(join(dir, ".agents/repo_map.md")).text();
    expect(repoMap).toContain("## Go Modules (Level 3");
    expect(repoMap).toContain("GetInvoiceByID");
    expect(repoMap).toContain("CreateOrder");
    expect(repoMap).toContain("internal/transport/http/orders_handler.go");
  });

  test("check --arch catches Go Level 3 deep imports, DB in transport, domain leaks, and cycles", async () => {
    const dir = await createTempDir("go-l3-dirty");
    await Bun.write(join(dir, ".gitignore"), ".agents/\n");
    await runCli(["install"], dir);

    await mkdir(join(dir, "internal/modules/billing/domain"), { recursive: true });
    await mkdir(join(dir, "internal/modules/orders"), { recursive: true });
    await mkdir(join(dir, "internal/transport/http"), { recursive: true });

    await Bun.write(
      join(dir, "internal/transport/http/bad_handler.go"),
      'package http\n\nimport (\n\t"database/sql"\n\t"app/internal/modules/billing/infrastructure"\n)\n',
    );
    await Bun.write(
      join(dir, "internal/modules/billing/domain/bad_model.go"),
      'package domain\n\nimport (\n\t"os"\n\t"app/internal/modules/billing/infrastructure"\n)\n\nvar s = os.Getenv("SECRET")\n',
    );
    await Bun.write(
      join(dir, "internal/modules/billing/facade.go"),
      'package billing\n\nimport "app/internal/modules/orders"\n',
    );
    await Bun.write(
      join(dir, "internal/modules/orders/facade.go"),
      'package orders\n\nimport "app/internal/modules/billing"\n',
    );

    const archRes = await runCli(["check", "--arch"], dir);
    expect(archRes.exitCode).toBe(1);
    expect(archRes.stdout).toContain("forbidden DB driver import in internal/transport/");
    expect(archRes.stdout).toContain(
      "forbidden Go deep import into module 'billing/infrastructure'",
    );
    expect(archRes.stdout).toContain("Go domain layer must not import infrastructure/DB/transport");
    expect(archRes.stdout).toContain("Go domain layer must not call os.Getenv directly");
    expect(archRes.stdout).toContain(
      "Circular module dependency: go:billing -> go:orders -> go:billing",
    );
  });

  test("map --harness generates compact .agents/harness_map.md (<=700 tokens) without breaking cold-start budget", async () => {
    const dir = await createTempDir("harness-map-cli");
    await runCli(["install"], dir);

    const mapRes = await runCli(["map", "--harness"], dir);
    expect(mapRes.exitCode).toBe(0);
    expect(mapRes.stdout).toContain("Generated .agents/harness_map.md");

    const mapFile = Bun.file(join(dir, ".agents/harness_map.md"));
    expect(await mapFile.exists()).toBe(true);
    const content = await mapFile.text();
    expect(Math.ceil(content.length / 4)).toBeLessThanOrEqual(700);
    expect(content).toContain("c/ARCHITECTURE.md");
    expect(content).toContain("SA_BUILDER");
    expect(content).toMatch(/\b[5-9]\d ast-grep/);

    const agentsLines = (await Bun.file(join(dir, "AGENTS.md")).text()).split("\n").length;
    expect(agentsLines).toBeLessThanOrEqual(60);

    const checkRes = await runCli(["check", "--arch", "--strict"], dir);
    expect(checkRes.exitCode).toBe(0);
    expect(checkRes.stdout).toContain("Result: PASS");
  });
});
