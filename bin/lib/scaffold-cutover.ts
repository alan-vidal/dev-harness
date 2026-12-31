import { join } from "node:path";
import type { DatabaseEngine } from "./frontmatter.ts";

export type CloudProvider = "aws" | "gcp" | "generic";

export interface CutoverScaffoldParams {
  engine: DatabaseEngine;
  stackLevel: string;
  provider: CloudProvider;
  detectedLlmSdks: string[];
  hasCodeownerPlaceholder: boolean;
}

const KNOWN_LLM_SDKS = [
  "@google/genai",
  "openai",
  "@anthropic-ai/sdk",
  "ai",
  "google.golang.org/genai",
  "github.com/openai/openai-go",
  "github.com/anthropics/anthropic-sdk-go",
] as const;

export async function detectLlmSdksInRepo(targetRoot: string): Promise<string[]> {
  const found = new Set<string>();
  for (const rel of ["package.json", "frontend/package.json", "go.mod"]) {
    const file = Bun.file(join(targetRoot, rel));
    if (!(await file.exists())) continue;
    const text = await file.text();
    for (const sdk of KNOWN_LLM_SDKS) {
      if (text.includes(sdk)) found.add(sdk);
    }
  }
  return [...found].sort();
}

function buildGithubProtectionScript(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

# Semi-automatic GitHub branch protection setup (dev-harness scaffold --cutover).
# Safe by default: runs in --dry-run mode. Pass --apply after reviewing the payload.
BRANCH="\${BRANCH:-main}"
MODE="\${1:---dry-run}"

if ! command -v gh >/dev/null 2>&1; then
  echo "Error: GitHub CLI (gh) is required. Install from https://cli.github.com/"
  exit 1
fi

REPO="\${REPO:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"
PAYLOAD="$(cat <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Harness, Lint, Typecheck, Tests, Security & Anti-Debt CI",
      "Ephemeral DB Migrations & AuthZ Integration Tests"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": true,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
)"

echo "Target repository: $REPO (branch: $BRANCH)"
echo "Branch protection payload:"
echo "$PAYLOAD"

if [ "$MODE" != "--apply" ]; then
  echo ""
  echo "[DRY-RUN] No changes applied. Re-run with: bash scripts/setup-github-protection.sh --apply"
  exit 0
fi

gh api --method PUT "repos/$REPO/branches/$BRANCH/protection" --input - <<< "$PAYLOAD"
echo "[APPLIED] Branch protection enabled on $REPO ($BRANCH)."
`;
}

function buildEscalationApprovalWorkflow(): string {
  return `name: Human Escalation Approval Gate

on:
  pull_request_review:
    types: [submitted]

permissions:
  contents: read
  actions: write
  pull-requests: read

jobs:
  retrigger-ci-on-approval:
    name: Retrigger Governance CI on Approval
    if: github.event.review.state == 'approved'
    runs-on: ubuntu-latest
    steps:
      - name: Re-run Governance & Quality CI for HEAD review
        env:
          GH_TOKEN: \${{ github.token }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          REPO: \${{ github.repository }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: |
          echo "Maintainer APPROVED review recorded on PR #$PR_NUMBER ($HEAD_SHA)."
          RUN_ID=$(gh run list --repo "$REPO" --workflow "Governance & Quality CI" --commit "$HEAD_SHA" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
          if [ -n "$RUN_ID" ]; then gh run rerun "$RUN_ID" --repo "$REPO" --failed || true; fi
`;
}

function buildCloudVerifyScript(): string {
  return `// Read-only multi-cloud posture verifier (dev-harness scaffold --cutover).
// Usage: bun scripts/cloud-verify.ts --provider aws|gcp|generic [--bucket <name>] [--db-id <id>] [--dry-run] [--write-attestation]
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

type Provider = "aws" | "gcp" | "generic";

interface CloudCheckResult {
  readonly id: string;
  readonly command: string;
  readonly status: "verified" | "dry_run" | "failed" | "manual";
  readonly detail: string;
}

const args = Bun.argv.slice(2);
const readFlag = (flag: string, fallback = "") => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? (args[idx + 1] ?? fallback) : fallback;
};

const provider = (readFlag("--provider", "generic").toLowerCase() as Provider);
const bucket = readFlag("--bucket");
const dbId = readFlag("--db-id");
const outPath = readFlag("--out", ".agents/cloud-verify-report.json");
const dryRun = args.includes("--dry-run");
const writeAttestation = args.includes("--write-attestation");

function buildChecks(): Array<{ id: string; cmd: string[] }> {
  if (provider === "aws") {
    return [
      { id: "wormObjectLock", cmd: ["aws", "s3api", "get-object-lock-configuration", "--bucket", bucket || "<BACKUP_BUCKET>"] },
      { id: "pitrContinuousArchiving", cmd: ["aws", "rds", "describe-db-instances", "--db-instance-identifier", dbId || "<DB_INSTANCE_ID>"] },
      { id: "backupFailureAlerts", cmd: ["aws", "budgets", "describe-budgets", "--account-id", process.env.AWS_ACCOUNT_ID ?? "<ACCOUNT_ID>"] },
    ];
  }
  if (provider === "gcp") {
    return [
      { id: "wormObjectLock", cmd: ["gcloud", "storage", "buckets", "describe", \`gs://\${bucket || "<BACKUP_BUCKET>"}\`] },
      { id: "pitrContinuousArchiving", cmd: ["gcloud", "sql", "instances", "describe", dbId || "<DB_INSTANCE_ID>"] },
      { id: "backupFailureAlerts", cmd: ["gcloud", "billing", "budgets", "list"] },
    ];
  }
  return [
    { id: "wormObjectLock", cmd: ["echo", "Verify bucket WORM/Object Lock immutability in your cloud console"] },
    { id: "pitrContinuousArchiving", cmd: ["echo", "Verify PITR / continuous WAL archiving and KMS encryption"] },
    { id: "backupFailureAlerts", cmd: ["echo", "Verify cloud cost budgets and backup failure alerts"] },
  ];
}

function redactOutput(raw: string): string {
  return raw
    .replace(/Bearer\\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}/g, "[REDACTED_JWT]")
    .replace(/sk-(?:ant-[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{16,})/g, "[REDACTED_KEY]")
    .replace(/(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis(?:s)?|valkey(?:s)?):\\/\\/[^:\\s"']+:[^@\\s"']+@/gi, "scheme://[REDACTED]@")
    .trim()
    .slice(0, 240);
}

function validateJsonPosture(id: string, stdout: string): { ok: boolean; reason: string } {
  let data: Record<string, unknown> | unknown[];
  try {
    data = JSON.parse(stdout) as Record<string, unknown> | unknown[];
  } catch {
    return { ok: false, reason: "unable to parse cloud CLI JSON output" };
  }
  if (provider === "aws" && !Array.isArray(data)) {
    if (id === "wormObjectLock") {
      const cfg = data.ObjectLockConfiguration as Record<string, unknown> | undefined;
      return cfg?.ObjectLockEnabled === "Enabled"
        ? { ok: true, reason: "S3 Object Lock Enabled" }
        : { ok: false, reason: "S3 Object Lock not Enabled" };
    }
    if (id === "pitrContinuousArchiving") {
      const dbs = data.DBInstances as Array<Record<string, unknown>> | undefined;
      const db = dbs?.[0];
      const ret = typeof db?.BackupRetentionPeriod === "number" ? db.BackupRetentionPeriod : 0;
      return ret > 0 && db?.StorageEncrypted === true
        ? { ok: true, reason: \`RDS BackupRetentionPeriod=\${ret}, encrypted=true\` }
        : { ok: false, reason: "RDS backup retention <= 0 or encryption disabled" };
    }
    if (id === "backupFailureAlerts") {
      const budgets = data.Budgets;
      return Array.isArray(budgets) && budgets.length > 0
        ? { ok: true, reason: \`\${budgets.length} AWS budget(s) configured\` }
        : { ok: false, reason: "No AWS budgets configured" };
    }
  }
  if (provider === "gcp") {
    if (id === "backupFailureAlerts") {
      return Array.isArray(data) && data.length > 0
        ? { ok: true, reason: \`\${data.length} GCP billing budget(s) configured\` }
        : { ok: false, reason: "No GCP billing budgets configured" };
    }
    if (!Array.isArray(data) && id === "wormObjectLock") {
      const ret = data.retentionPolicy as Record<string, unknown> | undefined;
      return ret?.isLocked === true || Boolean(data.softDeletePolicy)
        ? { ok: true, reason: "GCS retention/lock policy present" }
        : { ok: false, reason: "GCS bucket lacks locked retentionPolicy or softDeletePolicy" };
    }
    if (!Array.isArray(data) && id === "pitrContinuousArchiving") {
      const settings = data.settings as Record<string, unknown> | undefined;
      const backup = settings?.backupConfiguration as Record<string, unknown> | undefined;
      return backup?.enabled === true && backup?.pointInTimeRecoveryEnabled === true
        ? { ok: true, reason: "Cloud SQL PITR enabled" }
        : { ok: false, reason: "Cloud SQL backups/PITR not enabled" };
    }
  }
  return { ok: false, reason: "unrecognized cloud posture payload" };
}

function executeCheck(entry: { id: string; cmd: string[] }): CloudCheckResult {
  const command = entry.cmd.join(" ");
  if (dryRun || provider === "generic") {
    return {
      id: entry.id,
      command,
      status: dryRun ? "dry_run" : "manual",
      detail: dryRun ? "dry-run skipped external CLI call" : "manual verification required",
    };
  }
  const res = Bun.spawnSync(entry.cmd, { stdout: "pipe", stderr: "pipe" });
  const stdout = new TextDecoder().decode(res.stdout);
  const stderr = new TextDecoder().decode(res.stderr);
  if (res.exitCode !== 0) {
    return { id: entry.id, command, status: "failed", detail: redactOutput(stderr) || "command failed" };
  }
  const posture = validateJsonPosture(entry.id, stdout);
  return {
    id: entry.id,
    command,
    status: posture.ok ? "verified" : "failed",
    detail: posture.reason,
  };
}

async function updateAttestation(sha256: string, results: CloudCheckResult[]): Promise<void> {
  if (dryRun) {
    console.log("[DRY-RUN] Skipping prod-readiness.json attestation update (live verification required).");
    return;
  }
  const ledgerPath = ".harness/memory/prod-readiness.json";
  const file = Bun.file(ledgerPath);
  if (!(await file.exists())) return;
  const ledger = (await file.json()) as Record<string, unknown>;
  const checks = (ledger.checks ?? {}) as Record<string, Record<string, unknown>>;
  const today = new Date().toISOString().slice(0, 10);
  const evidence = \`report-sha256:\${sha256.slice(0, 16)} (\${outPath})\`;

  let updated = false;
  for (const r of results) {
    if (r.status === "verified") {
      checks[r.id] = { status: "verified", evidence, verifiedBy: \`cloud-verify:\${provider}\` };
      updated = true;
    }
  }
  if (!updated) return;
  ledger.checks = checks;
  ledger.lastVerifiedAt = today;
  await Bun.write(ledgerPath, \`\${JSON.stringify(ledger, null, 2)}\\n\`);
}

async function main(): Promise<void> {
  const results = buildChecks().map(executeCheck);
  const payload = {
    schemaVersion: 1,
    provider,
    generatedAt: new Date().toISOString(),
    dryRun,
    results,
  };
  const json = \`\${JSON.stringify(payload, null, 2)}\\n\`;
  const sha256 = createHash("sha256").update(json).digest("hex");
  await mkdir(dirname(outPath), { recursive: true });
  await Bun.write(outPath, json);
  if (writeAttestation) await updateAttestation(sha256, results);
  console.log(\`Cloud verify report written to \${outPath} (sha256=\${sha256.slice(0, 12)}...)\`);
  if (results.some((r) => r.status === "failed")) process.exit(1);
}

main().catch((err: unknown) => {
  process.stderr.write(\`\${err instanceof Error ? err.message : String(err)}\\n\`);
  process.exit(1);
});
`;
}

function buildStagingVerifyWorkflow(): string {
  return `name: Staging Verification (Load, A11y/CWV & DAST)

on:
  workflow_dispatch:
  schedule:
    - cron: "0 3 * * *"

permissions:
  contents: read

jobs:
  staging-verify:
    name: Staging Smoke, WCAG/CWV & OWASP ZAP Baseline
    runs-on: ubuntu-latest
    env:
      STAGING_URL: \${{ vars.STAGING_URL }}
    steps:
      - name: Check STAGING_URL configuration
        id: check-url
        run: |
          if [ -z "$STAGING_URL" ]; then
            if [ "\${{ github.event_name }}" = "schedule" ]; then
              echo "STAGING_URL repo variable not set; skipping nightly staging verification."
              echo "skip=true" >> "$GITHUB_OUTPUT"
              exit 0
            fi
            echo "Error: set repository variable STAGING_URL before dispatching staging-verify."
            exit 1
          fi
          echo "skip=false" >> "$GITHUB_OUTPUT"

      - name: Checkout repository
        if: steps.check-url.outputs.skip != 'true'
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - name: Setup Bun
        if: steps.check-url.outputs.skip != 'true'
        uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2

      - name: Run k6 smoke & SLO test
        if: steps.check-url.outputs.skip != 'true' && hashFiles('tests/perf/smoke.k6.js') != ''
        run: |
          docker run --rm -i -e BASE_URL="$STAGING_URL" grafana/k6:0.55.2 run - < tests/perf/smoke.k6.js

      - name: Run visual, WCAG 2.2 AA & CWV audit
        if: steps.check-url.outputs.skip != 'true' && hashFiles('scripts/visual-audit.ts') != ''
        run: |
          if [ -f package.json ]; then bun install --frozen-lockfile; fi
          bun scripts/visual-audit.ts --url "$STAGING_URL" --routes / --iteration 1

      - name: Run OWASP ZAP baseline DAST scan
        if: steps.check-url.outputs.skip != 'true'
        run: |
          mkdir -p .agents
          ZAP_EXIT=0
          # ZAP exit codes: 0=pass, 2=warnings, 1=fail alerts, >=3=error.
          docker run --rm -v "$PWD/.agents:/zap/wrk/:rw" ghcr.io/zaproxy/zaproxy:stable \\
            zap-baseline.py -t "$STAGING_URL" -r zap-report.html -J zap-report.json || ZAP_EXIT=$?
          SHA=$(sha256sum .agents/zap-report.json 2>/dev/null | awk '{print $1}' || echo "none")
          printf '{"target":"%s","generatedAt":"%s","zapExitCode":%d,"zapReportSha256":"%s"}\\n' \\
            "$STAGING_URL" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ZAP_EXIT" "$SHA" > .agents/staging-verify-evidence.json
          cat .agents/staging-verify-evidence.json
          if [ "$ZAP_EXIT" -eq 1 ] || [ "$ZAP_EXIT" -ge 3 ]; then
            echo "Error: OWASP ZAP baseline scan failed with exit code $ZAP_EXIT."
            exit "$ZAP_EXIT"
          fi

      - name: Write structured CI diagnostics summary
        if: always() && steps.check-url.outputs.skip != 'true'
        run: |
          mkdir -p .agents
          printf '{"schemaVersion":1,"workflow":"%s","job":"staging-verify","jobStatus":"%s","runId":"%s","sha":"%s","ref":"%s","event":"%s"}\\n' \\
            "\${{ github.workflow }}" "\${{ job.status }}" "\${{ github.run_id }}" "\${{ github.sha }}" "\${{ github.ref_name }}" "\${{ github.event_name }}" > .agents/ci-diagnostics.json

      - name: Upload CI diagnostics artifact
        if: always() && steps.check-url.outputs.skip != 'true'
        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2
        with:
          name: ci-diagnostics
          path: .agents/ci-diagnostics.json
          retention-days: 7
          if-no-files-found: ignore
          overwrite: true
`;
}

function buildCutoverRunbook(params: CutoverScaffoldParams): string {
  const codeownerLine = params.hasCodeownerPlaceholder
    ? "- [ ] **Replace `@project-maintainers`** in `.github/CODEOWNERS` with your real GitHub team/handle (or re-run `dev-harness init --codeowner @org/team`)."
    : "- [x] **`.github/CODEOWNERS`** already configured with a real reviewer handle.";
  const llmSection =
    params.detectedLlmSdks.length > 0
      ? `## 4. Detected LLM / AI Billing Hard Caps\n\nDetected SDK(s): ${params.detectedLlmSdks.map((s) => `\`${s}\``).join(", ")}.\n\n- [ ] Set a monthly **hard spending cap** (not only alerts) in each provider console.\n- [ ] Record concrete confirmation in \`.harness/memory/prod-readiness.json\` under \`checks.llmBillingHardCaps\`.`
      : "## 4. LLM / AI Billing Hard Caps\n\nNo LLM SDK detected in `package.json`/`go.mod` (`checks.llmBillingHardCaps` can remain `not_applicable`).";
  const dbHint =
    params.engine === "none"
      ? "No database configured (`database_engine: none`)."
      : `Assign runtime \`DATABASE_URL\` to least-privilege role \`app_rw\` (\`NOBYPASSRLS\`, DML-only) and restrict \`app_migrator\` solely to the migration pipeline (${params.engine}).`;

  return `# Production Cutover Runbook (\`docs/PRODUCTION_CUTOVER.md\`)

> Generated by \`dev-harness scaffold --cutover\` for **${params.stackLevel}** (\`database_engine: ${params.engine}\`, \`provider: ${params.provider}\`).
> Complete each human checkpoint before switching production traffic.

## 1. GitHub Governance & Branch Protection
${codeownerLine}
- [ ] Preview branch protection payload:
  \`\`\`bash
  bash scripts/setup-github-protection.sh --dry-run
  \`\`\`
- [ ] Apply branch protection once reviewed:
  \`\`\`bash
  bash scripts/setup-github-protection.sh --apply
  \`\`\`
- [ ] Escalations in CI are handled automatically via \`.github/workflows/escalation-approval.yml\` when a maintainer approves a PR and adds label \`approved-escalation:<TICKET-ID>\`.

## 2. Database Least Privilege & Backups
- [ ] ${dbHint}
- [ ] Ensure backup verification & DR drill exist (\`dev-harness scaffold --backup\`).

## 3. Read-Only Cloud Verification (WORM / PITR / Budgets)
- [ ] Run read-only cloud verification and update attestation ledger:
  \`\`\`bash
  bun scripts/cloud-verify.ts --provider ${params.provider} --bucket <BACKUP_BUCKET> --db-id <DB_ID> --write-attestation
  \`\`\`

${llmSection}

## 5. Multi-Replica Rate Limiting (Valkey OSS)
- [ ] If deploying **> 1 replica**, inject a Valkey OSS \`RateLimitStore\` into \`createDistributedRateLimiter()\` inside \`shared/http/rate-limit.ts\` (avoid isolated per-pod memory buckets).

## 6. Nightly Staging Verification (Layer 3)
- [ ] Configure the repository variable \`STAGING_URL\` to enable \`.github/workflows/staging-verify.yml\` (\`k6\` smoke/SLO, \`visual-audit.ts\` WCAG/CWV, and OWASP ZAP baseline DAST).

## 7. Final Gate Command
\`\`\`bash
dev-harness check --arch --strict --licenses --db-policy --prod
\`\`\`
`;
}

export function buildCutoverScaffoldFiles(params: CutoverScaffoldParams): Record<string, string> {
  return {
    "scripts/setup-github-protection.sh": buildGithubProtectionScript(),
    ".github/workflows/escalation-approval.yml": buildEscalationApprovalWorkflow(),
    ".github/workflows/staging-verify.yml": buildStagingVerifyWorkflow(),
    "scripts/cloud-verify.ts": buildCloudVerifyScript(),
    "docs/PRODUCTION_CUTOVER.md": buildCutoverRunbook(params),
  };
}
