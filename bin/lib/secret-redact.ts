const REDACT_URI_CRED_RE =
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?|valkey(?:s)?|https?):\/\/[^:\s"']+:[^@\s"']+@/gi;
const REDACT_BEARER_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const REDACT_COOKIE_RE = /\b(?:Set-)?Cookie\s*:\s*[^\r\n]+/gi;
const REDACT_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const REDACT_PEM_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const REDACT_PEM_HEADER_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const REDACT_ENV_ASSIGN_RE =
  /\b(?:PGPASSWORD|MYSQL_PWD|AWS_SECRET_ACCESS_KEY|SESSION_SECRET|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|GH_TOKEN|VALKEY_URL|JWT_SECRET|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|DATABASE_URL)\s*=\s*["']?[^\s"';]+/gi;

const REDACT_SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "Anthropic/OpenAI API key",
    regex: /\bsk-(?:ant-[A-Za-z0-9_-]{12,}|[A-Za-z0-9_-]{16,})\b/g,
  },
  { label: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { label: "Stripe live/webhook secret", regex: /\b(?:whsec|rk_live|sk_live)_[A-Za-z0-9]{16,}\b/g },
  { label: "Slack token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  {
    label: "GitHub token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  },
  { label: "AWS access key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { label: "npm token", regex: /\bnpm_[A-Za-z0-9]{20,}\b/g },
];

export function redactSecrets(input: string): string {
  let out = input
    .replace(REDACT_PEM_BLOCK_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(REDACT_PEM_HEADER_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(REDACT_URI_CRED_RE, (m) => `${m.slice(0, m.indexOf("://") + 3)}[REDACTED]@`)
    .replace(REDACT_BEARER_RE, (m) => `${m.split(/\s+/)[0]} [REDACTED]`)
    .replace(REDACT_COOKIE_RE, (m) => `${m.slice(0, m.indexOf(":") + 1)} [REDACTED]`)
    .replace(REDACT_JWT_RE, "[REDACTED_JWT]")
    .replace(REDACT_ENV_ASSIGN_RE, (m) => `${m.slice(0, m.indexOf("=") + 1)}[REDACTED]`);
  for (const entry of REDACT_SECRET_PATTERNS) {
    out = out.replace(entry.regex, "[REDACTED_KEY]");
  }
  return out;
}
