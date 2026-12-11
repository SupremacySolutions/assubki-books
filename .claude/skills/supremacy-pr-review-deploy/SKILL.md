---
name: supremacy-pr-review-deploy
description: Review open GitHub PRs on the assubki-books shop, test, merge, back up and migrate production D1, deploy to Cloudflare and smoke-check. Use when asked to "check the PRs", merge and deploy, or act as PR checker for assubki-books (and similar Astro + D1 Workers shops).
---

# PR review -> merge -> migrate -> deploy (assubki-books)

Repo ~/Sites/supremacy-solutions/assubki-books (Astro 7 + @astrojs/cloudflare, D1 `assubki-books`, R2, Telegram bot + Resend). Prod: https://assubkibooks.co.uk. Run supremacy-accounts-guard first. Read AGENTS.md and docs/development.md.

## Rules from AGENTS.md
- Use npm scripts only; never bare astro/vite/wrangler dev, nohup or detached servers. Stop servers you started (`npm run dev:stop`, `dev:status`, `lsof -nP -iTCP -sTCP:LISTEN`); do not kill other workspaces' processes.
- Checks run sequentially via `scripts/run-check.mjs` (shared slots on an 8 GB Mac). Do NOT chain `test:e2e:db` and `test:e2e` in one command (starves the server, false failures); run the long suite in the background to avoid the 600s tool timeout.
- Keep EMAIL_DRY_RUN=1 and TELEGRAM_DRY_RUN=1 locally; never send real email/Telegram without explicit authorisation; test posting uses the TEST channel, not the live one. Never point mutation tests at prod.
- Finish by reporting which checks actually passed, missing coverage, and leftover processes.

## Flow
1. `gh pr list`; per PR review the diff for defects, check it against main (re-test the merged result of stacked PRs, not just its own base). Fix defects, add tests (prove them with a negative control).
2. Typecheck (`npm run typecheck`), build, `npm run test:e2e` (use `-- --only=<suite>` to narrow).
3. Merge in dependency order. If the PR has a migration (`migrations/NNNN_*.sql`): merge first, then back up prod (`scripts/backup-remote.mjs`, read-only), then `npx wrangler d1 migrations apply assubki-books --remote`, verify schema (`pragma_table_info`), THEN deploy. Deploying code before the migration makes the live shop 500.
4. Prod-mutating wrangler commands are often blocked by the permission classifier: stop, hand the user the exact command (`! npx wrangler d1 migrations apply assubki-books --remote`), continue after they say done. Do not route around it.
5. `npm run deploy`; sweeper too when shared stock/notification code changed: `npx wrangler deploy -c workers/expire-holds/wrangler.jsonc` (`npm run deploy:sweep`).
6. Smoke: `npm run test:e2e:prod` (read-only) and curl key pages. Verify by content. If 500s: distinguish your change from D1 quota exhaustion (`wrangler d1 info`, `wrangler d1 insights`), roll back to the previous version if it is yours.
7. Clean up merged branches and scratch/worktree folders (after verifying no unpushed work).

## Gotchas
- D1 free plan: 5M rows read/day. Filtered catalogue URLs were crawlable (~23k URLs x 1,200 rows): narrowed views must be `noindex`; shelf match `path = ? OR path LIKE ?||'/%'` cannot use an index.
- Never add domains via `wrangler deploy --domain` or a `routes` array: it detaches all other custom domains. Use the dashboard or the additive API call (README).
- Lapsed 48h order holds must flag to the owner, not auto-cancel (user decision).
- Redact tokens in output; one TELEGRAM_BOT_TOKEN was printed in full in a past session (rotate via BotFather).
- User corrected a wrong "main is up to date" claim: verify with `git ls-remote`/fetch before saying so.
