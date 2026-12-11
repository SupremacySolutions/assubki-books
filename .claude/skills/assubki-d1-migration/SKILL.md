---
name: assubki-d1-migration
description: Apply a numbered D1 migration (migrations/00NN_*.sql) to As-Subki Books production safely with a backup-before-00NN.sql file and Time Travel bookmark. Use whenever a PR adds a migration.
---

# D1 migration with backup

Database: `assubki-books` (D1, includes an FTS5 virtual table so `wrangler d1 export` FAILS - use the repo script). Prod ledger is exact; migrations are numbered `00NN_name.sql` (latest seen: 0075).

## Steps (schema first, then code)
```bash
set -a && . ./.env && set +a            # token + account id, never print
npx wrangler d1 migrations list assubki-books --remote      # what is pending
npx wrangler d1 time-travel info assubki-books              # record the bookmark (30-day rollback); quote it in the report
node scripts/backup-remote.mjs --out backup-before-00NN.sql # SELECT-only logical backup
ls -lh backup-before-00NN.sql; grep -c "CREATE TABLE books" backup-before-00NN.sql; git check-ignore backup-before-00NN.sql
npx wrangler d1 migrations apply assubki-books --local      # local rehearsal, servers stopped
npm run typecheck   # + the relevant --only suites
npx wrangler d1 migrations apply assubki-books --remote     # answer yes at the prompt
node docs/schema-reconciliation/check-schema.mjs --remote   # verify objects/ledger
```
Then deploy code (assubki-deploy). Deploy the sweeper too if it shares the changed code.

## Rules / pitfalls
- `backup-*.sql` is git-ignored (real customer data): never commit, never paste contents. It is for an EMPTY database, not an in-place restore. Optionally restore to a temp sqlite and count `books` plus an FTS `MATCH` (the file ends with an fts `rebuild`).
- Do not replay old migrations or seed the ledger by hand; a local DB from the old manual loop needs ledger reconciliation first (docs/schema-reconciliation/README.md).
- Migrations must be additive when possible. `orders` is referenced by 8 tables and `order_items` cascades: `DROP TABLE orders` fires the cascade (D1 only has `defer_foreign_keys`, which does not stop cascade actions). Copy children out and restore (pattern in 0005). Prefer new columns over CHECK-constraint changes (SQLite cannot alter CHECK; that is why 0042/0044 add columns instead).
- Never `rm -rf .wrangler/state` while a server runs (miniflare holds the SQLite file; every request 500s).
- Plan paid-quota awareness: prod is on Workers Paid since 2026-11-25 (no daily row cap) but avoid queries that scan the catalogue per page view (see NOTES).
- The user sometimes runs the remote apply himself when the classifier blocks it; then verify with `migrations list --remote` and read-only queries.
- Mention in the report: bookmark, backup file name, migration applied, whether sweeper needs redeploy.
