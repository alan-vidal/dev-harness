---
name: database-backup-and-security-ssot
version: 1.0.0
role: Immutable contract for multi-engine database backup, PITR, 3-2-1 immutability, encryption, least-privilege roles, DR drills, and production safeguards
immutable_contract: true
authority: "Immutable - Read-only for all agents and skills"
orchestrator: ./.harness/AGENT.md
related_contracts:
  architecture: ./.harness/contracts/ARCHITECTURE.md
  engineering: ./.harness/contracts/STACK.md
  product: ./docs/PRD.md
supported_levels:
  - level-2-saas-web
  - level-3-high-concurrency-ai
context_injection_scope:
  - phase_2b_foundations (Level 2 and Level 3 only)
  - phase_4_builder (persistence / infra / migration changes)
  - phase_5_auditor (Level 2 and Level 3 only)
---

# Database Backup, Recovery & Security Contract (`.harness/contracts/DATABASE_BACKUP.md`)

Lazy-loaded SSOT for **Level 2 and Level 3** projects. Adapts automatically to `database_engine` declared in `.harness/AGENT_STATE.md` (`postgresql` default, `mysql`, `sqlite`, `mongodb`, or `none` to skip DB gates).

---

## 1. Two-Layer Separation: Repo/CI Static vs. Production Runtime Safeguards

| Layer | Where Enforced | Controls Verified | Outcome |
| :--- | :--- | :--- | :--- |
| **Layer A: Repo / CI Static** | `dev-harness check --arch --strict --db-policy`, `verify-diff`, `lefthook`, `CODEOWNERS` | Secrets (never ratcheted by `debt-budget.json`), destructive DDL/schema ops, `.gitignore` backup exclusions, `CODEOWNERS`, `search_path` hygiene, static IaC/DB config files when present (`postgresql.conf`, `pg_hba.conf`, `my.cnf`, `mongod.conf`, `docker-compose.prod.yml`, `*.tf`). | Hard `[PASS]` / `[FAIL]` on every commit and PR. |
| **Layer B: Production Runtime & Cutover** | App boot (`shared/config/env.ts` / `internal/shared/config/env.go`), `dev-harness check --db-policy --prod`, `.harness/memory/prod-readiness.json` | Fail-fast production boot guards (TLS enforcement, non-empty secret >= 32 chars, no superuser/ephemeral DB), 3-2-1 off-site copy, WORM/Object Lock, live PITR/WAL archiving, KMS encryption at rest, cloud `deletion_protection`, dedicated backup role, backup alerts, recent isolated DR drill, plus deployed app security verification (`deepSastTaint`, `stagingDastZap`, `liveRlsIdorTests`). | `[PROD-ONLY]` attestation required before cutover (max 90 days stale). |

---

## 2. Multi-Engine Adapter Matrix (`database_engine`)

| Control | `postgresql` *(default)* | `mysql` | `sqlite` | `mongodb` |
| :--- | :--- | :--- | :--- | :--- |
| **Schema / DDL Backup** | Versioned migrations + `pg_dump --schema-only` | Versioned migrations + `mysqldump --no-data` | Versioned migrations + `sqlite3 .schema` | Versioned schema validators / indexes in Git |
| **Periodic Logical Backup** | `pg_dump -Fc` (DB + per-schema) | `mysqldump --single-transaction --routines` | Online `sqlite3 .backup` (never raw `cp` under write) | `mongodump --archive --gzip` |
| **Physical Backup & PITR** | `pgBackRest` / `WAL-G` (`archive_mode=on`, `wal_level=replica`, `--data-checksums`) | `xtrabackup` + binlog PITR (`log_bin=ON`) | Litestream continuous WAL stream to S3/GCS (`PRAGMA journal_mode=WAL`) | Oplog / managed continuous PITR snapshot |
| **TLS In Transit (Prod)** | `ssl=on`, `hostssl` in `pg_hba.conf`, `sslmode=verify-full` | `require_secure_transport=ON`, `ssl-mode=VERIFY_IDENTITY` | Encrypted volume / SQLCipher when storing PII | `net.tls.mode: requireTLS`, `tls=true` / `mongodb+srv://` |
| **Least-Privilege Roles** | 3 roles: `app_rw` (DML, no `BYPASSRLS`), `app_migrator` (DDL), `app_backup` (`pg_read_all_data` + audited `BYPASSRLS`; separate `REPLICATION` role for physical backup) | Separate `app_rw`, `app_migrator`, `app_backup` (`SELECT, LOCK TABLES, SHOW VIEW, RELOAD, PROCESS, REPLICATION CLIENT`) | Non-root OS file owner (`0600`), no `/tmp/` or `:memory:` in prod | `security.authorization: enabled`; built-in `backup` role isolated from app user |
| **Integrity Check** | `pg_restore --list` + SHA-256 + row counts | `gzip -t` + SQL dump signature + SHA-256 | `PRAGMA integrity_check;` + SHA-256 | `mongorestore --dryRun` / `gzip -t` + SHA-256 |
| **Live Prod Verification** | `psql -c "SHOW ssl; SHOW archive_mode; SHOW wal_level; SELECT * FROM pg_stat_archiver; \du+"` | `SHOW VARIABLES LIKE 'require_secure_transport'; SHOW BINARY LOGS;` | `PRAGMA journal_mode; PRAGMA integrity_check;` | `rs.status(); db.runCommand({connectionStatus: 1});` |

When `database_engine: "none"`, all database-specific checks and scaffolds are skipped cleanly.

---

## 3. Strategy 3-2-1, WORM Immutability, Retention & DSAR

1. **Rule 3-2-1:** Maintain at least **3 copies** across **2 distinct storage media**, with at least **1 off-site copy** in a separate region or isolated cloud account/vault (no shared delete credentials with production).
2. **Immutability (WORM / Object Lock):** Enable S3 Object Lock (`COMPLIANCE` mode), GCS Bucket Lock, or equivalent immutable vault policy to prevent ransomware or compromised credentials from deleting/overwriting backups.
3. **Tiered GFS Retention & RPO/RTO:** Declare concrete RPO/RTO targets in `./docs/PRD.md`. Recommended baseline: **PITR/WAL 7-14 days**, **daily 30 days**, **weekly 12 weeks**, **monthly 12 months**. Automate expiry lifecycle rules without coverage gaps and align partition drop schedules with retention TTL.
4. **Deletion Protection:** Enable `deletion_protection` / `prevent_destroy` on production DB instances, persistent volumes, and backup buckets.
5. **DSAR Erasure Coordination:** Maintain an append-only deletion *tombstone log* (subject ID + timestamp, no PII) and/or per-subject/tenant encryption keys (`key_version` crypto-shredding) so restoring a historical backup never silently resurrects erased personal data.

---

## 4. Schema, Secrets & Logging Hygiene

1. **Fixed `search_path` (PostgreSQL):** Every trigger, stored function, and `SECURITY DEFINER` routine MUST declare `SET search_path = ''` and schema-qualify all object references. Revoke `CREATE ON SCHEMA public FROM PUBLIC`.
2. **RLS vs. Backup Completeness:** Never execute `pg_dump` with an RLS-restricted application role; doing so can silently export 0 rows. Use dedicated `app_backup` and assert non-zero/expected row counts during restore drills.
3. **Credential Hygiene:** Never pass inline passwords (`PGPASSWORD=...`, `MYSQL_PWD=...`, URI credentials) in scripts, cron, CI YAML, or source files. Use `.pgpass` (`0600`), cloud IAM auth, or runtime-injected secrets. Never commit `*.dump`, `*.bak`, `*.pgdump`, `*.sql.gz`, or `*.sqlite-bak`.
4. **Safe Statement Logging:** Use `log_statement = 'ddl'` in PostgreSQL production (avoid `'all'`, which leaks PII and credentials into logs). Redact `database_url`, `dsn`, `pgpassword`, `mysql_pwd`, and tokens recursively in application loggers.

---

## 5. Automated Verification, Alerting & DR Drills

1. **Backup Verification Script:** Scaffold `scripts/db-backup-verify.ts` via `dev-harness scaffold --backup` to validate SHA-256 sidecars, minimum byte sizes (`--min-bytes`), and structural dump integrity before marking a backup successful.
2. **Observability & Alerting:** Alert on failed jobs, missed backup age exceeding RPO, zero-byte/shrinking dumps, and WAL/binlog archiver lag (`pg_stat_archiver.failed_count`).
3. **Isolated Restore Drills:** Enable `.github/workflows/db-restore-drill.yml` (via `dev-harness scaffold --backup`) to run scheduled isolated restores of schema + sanitized data, verify roles/RLS/integrity/row counts, and record measured RTO seconds.
4. **Production Attestation Ledger:** Record concrete non-trivial live verification evidence (`>= 8` chars; real ARNs, CI run IDs, or drill artifact refs) in `.harness/memory/prod-readiness.json` (plus `deepSastTaint`, `stagingDastZap`, `liveRlsIdorTests`, real non-placeholder `CODEOWNERS`, backup verifier/drill workflows, and Terraform cost budgets). Enforce freshness (`<= 90` days) with `dev-harness check --arch --strict --db-policy --prod` before cutover.
