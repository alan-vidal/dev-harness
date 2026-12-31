import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchitectureBoundaries } from "../bin/lib/arch-scan.ts";
import { runAstGrepScan } from "../bin/lib/ast-grep.ts";
import { runCheck } from "../bin/lib/check.ts";
import { runInstall } from "../bin/lib/fs-ops.ts";
import { runScaffoldGate2B } from "../bin/lib/scaffold.ts";
import { checkPostgresRlsAndIndexes } from "../bin/lib/scan-sql-secrets.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("Stage 1 — Core AppSec engine hardening", () => {
  test("debt-budget.json NEVER masks security ast-grep rules even when debt decreases", async () => {
    const dir = await makeTempDir("dh-s1-ratchet-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/legacy/application"), { recursive: true });
    await Bun.write(
      join(dir, "modules/legacy/application/service.ts"),
      "export function a() { console.log('debt1'); }\nexport function b() { console.log('debt2'); }\n",
    );

    expect(await runCheck(dir, "1.5.2", { arch: true, snapshotDebt: true })).toBe(0);

    // Fix non-security debt while introducing critical ast-grep security findings
    await Bun.write(
      join(dir, "modules/legacy/application/service.ts"),
      [
        "export const run = (s: string) => eval(s);",
        "export const tok = (v: string) => localStorage.setItem('auth_token', v);",
        "export const ck = () => ({ httpOnly: false, secure: false });",
        "export const leak = (err: Error) => Response.json({ s: err.stack });",
        "export const env = import.meta.env.JWT_SECRET;",
        "export const dyn = process.env['API_SECRET'];",
        "export const badCast = (x: unknown) => x as any;",
      ].join("\n"),
    );

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const secOut = (sg.securityIssues ?? []).join("\n");
    expect(secOut).toContain("no-dynamic-code-exec");
    expect(secOut).toContain("no-client-token-storage");
    expect(secOut).toContain("no-insecure-cookie-flags");
    expect(secOut).toContain("no-response-stack-leak");
    expect(secOut).toContain("no-import-meta-env-secret");
    expect(secOut).toContain("no-bracket-process-env");
    expect(sg.issues.join("\n")).toContain("no-explicit-any-cast");
    expect(await runCheck(dir, "1.5.2", { arch: true, strict: true })).toBe(1);
  });

  test("RLS enforcement blocks tables missing ENABLE/FORCE/POLICY and passes scaffolded migrations", async () => {
    const dir = await makeTempDir("dh-s1-rls-");
    await runInstall(dir, "1.5.2", { level: "full", databaseEngine: "postgresql", ides: [] });
    await runScaffoldGate2B(dir, { level: "ts" });

    const auditSql = await Bun.file(
      join(dir, "shared/database/migrations/0000_audit_logs_partitioned.sql"),
    ).text();
    const rolesSql = await Bun.file(
      join(dir, "shared/database/migrations/0000_roles_least_privilege.sql"),
    ).text();
    expect(auditSql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(auditSql).toContain("FORCE ROW LEVEL SECURITY");
    expect(auditSql).toContain("CREATE POLICY");
    expect(rolesSql).toContain("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
    expect(rolesSql).toContain("NOBYPASSRLS");
    expect(checkPostgresRlsAndIndexes(auditSql, true)).toEqual([]);

    const missingRls =
      "CREATE TABLE schema_orders.orders (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, user_id uuid REFERENCES schema_orders.users(id));\n";
    const findings = checkPostgresRlsAndIndexes(missingRls, false);
    expect(findings.some((f) => f.includes("missing mandatory RLS"))).toBe(true);
    expect(findings.some((f) => f.includes("FOREIGN KEY REFERENCES without CREATE INDEX"))).toBe(
      true,
    );

    const base64Sql = "CREATE TABLE schema_media.files (id uuid PRIMARY KEY, image_base64 text);\n";
    expect(checkPostgresRlsAndIndexes(base64Sql, false).some((f) => f.includes("base64"))).toBe(
      true,
    );

    // MySQL scaffold includes append-only triggers
    const mysqlDir = await makeTempDir("dh-s1-mysql-");
    await runInstall(mysqlDir, "1.5.2", { level: "full", databaseEngine: "mysql", ides: [] });
    await runScaffoldGate2B(mysqlDir, { level: "ts" });
    const mysqlSql = await Bun.file(
      join(mysqlDir, "shared/database/migrations/0000_audit_logs.sql"),
    ).text();
    expect(mysqlSql).toContain("trg_audit_logs_no_update");
    expect(mysqlSql).toContain("trg_audit_logs_no_delete");
    expect(mysqlSql).toContain("SIGNAL SQLSTATE '45000'");
  });

  test("enforces endpoint authz, strict Zod input validation, client secret isolation & server-only pricing", async () => {
    const dir = await makeTempDir("dh-s1-authz-");
    await mkdir(join(dir, "src/routes/api/orders"), { recursive: true });
    await mkdir(join(dir, "src/routes/api/public-login"), { recursive: true });
    await mkdir(join(dir, "modules/billing/contracts"), { recursive: true });
    await mkdir(join(dir, "internal/transport/http"), { recursive: true });

    await Bun.write(
      join(dir, "src/routes/api/orders/+server.ts"),
      "export async function POST({ request }: { request: Request }) { const body = await request.json(); return Response.json(body); }\n",
    );
    await Bun.write(
      join(dir, "src/routes/api/public-login/+server.ts"),
      "// @public-route: login endpoint\nexport async function POST({ request }: { request: Request }) { const raw = await request.json(); return Response.json(LoginSchema.parse(raw)); }\n",
    );
    await Bun.write(
      join(dir, "modules/billing/contracts/schemas.ts"),
      "export const createOrderInputSchema = z.object({ amount: z.number() });\n",
    );
    await Bun.write(
      join(dir, "modules/billing/client.ts"),
      'import { env } from "../../shared/config/env.ts";\nexport function calculatePrice(x: number) { return x * env.NODE_ENV.length; }\n',
    );
    await Bun.write(
      join(dir, "modules/orders/index.ts"),
      'import { svc } from "$modules/billing/service";\nexport const x = svc;\n',
    );
    await Bun.write(join(dir, ".env.example"), "PUBLIC_API_SECRET=bad\n");
    await Bun.write(
      join(dir, "internal/transport/http/orders.go"),
      'package http\nimport "net/http"\nfunc HandleOrders(w http.ResponseWriter, r *http.Request) {}\n',
    );
    await Bun.write(
      join(dir, "internal/transport/http/stripe_webhook.go"),
      'package http\nimport "net/http"\nfunc HandleWebhook(w http.ResponseWriter, r *http.Request) {}\n',
    );

    const arch = await checkArchitectureBoundaries(dir);
    const out = arch.issues.join("\n");
    expect(out).toContain(
      "src/routes/api/orders/+server.ts: endpoint/action missing authorization",
    );
    expect(out).toContain("without strict runtime validator");
    expect(out).not.toContain("public-login/+server.ts: endpoint/action missing authorization");
    expect(out).toContain("without .strict()");
    expect(out).toContain("must not import private env module");
    expect(out).toContain(
      "pricing/discount/paywall/quota logic must reside exclusively on the server",
    );
    expect(out).toContain("forbidden deep import into module 'billing/service'");
    expect(out).toContain(".env.example: secret variable 'PUBLIC_API_SECRET'");
    expect(out).toContain("Go HTTP handler missing authorization check");
    expect(out).toContain("Go webhook handler missing constant-time HMAC");
  });

  test("new ast-grep rules catch PUBLIC_SECRET, raw stdout, @ts-expect-error without reason, AI token cap & unclosed WebSocket", async () => {
    const dir = await makeTempDir("dh-s1-ast2-");
    await runInstall(dir, "1.5.2", { level: "full", ides: [] });
    await mkdir(join(dir, "modules/ai/infrastructure"), { recursive: true });
    await mkdir(join(dir, "src/lib"), { recursive: true });
    await Bun.write(
      join(dir, "modules/ai/infrastructure/llm.ts"),
      [
        "export const PUBLIC_STRIPE_SECRET = 'x';",
        "// @ts-expect-error",
        "export const out = () => process.stdout.write('leak');",
        "export const ask = () => generateText({ model: 'm', prompt: 'hi' });",
      ].join("\n"),
    );
    await Bun.write(
      join(dir, "src/lib/ws.ts"),
      "export function open(u: string) { return new WebSocket(u); }\n",
    );

    const sg = await runAstGrepScan(dir, { strict: true });
    expect(sg.status).toBe("fail");
    const joined = sg.issues.join("\n");
    expect(joined).toContain("no-public-env-secret-name");
    expect(joined).toContain("no-unjustified-suppression");
    expect(joined).toContain("no-raw-stdout-write");
    expect(joined).toContain("no-unbounded-ai-call");
    expect(joined).toContain("no-websocket-without-close");
  });
});
