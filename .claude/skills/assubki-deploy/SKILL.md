---
name: assubki-deploy
description: Review, merge and deploy As-Subki Books (Astro 7 on Cloudflare Workers) to production, including the expire-holds sweeper Worker. Use when the user says "review then deploy", "merge and deploy", or "deploy #NN".
---

# Deploy As-Subki Books

Usual user phrasing: "run review, then deploy", "review the latest PR, merge then deploy". Flow = independent review -> targeted tests -> migration (if any) -> deploy -> smoke -> merge -> sync local main.

## Steps
1. `git fetch`; check the PR (`gh pr view/diff`). Get an independent review (a separate reviewer agent or /code-review), fix real findings.
2. `npm run typecheck`, plus ONLY the e2e suites the change touches: `npm run test:e2e -- --only=a,b` (the user explicitly does not want the full run each time; use full only for migrations/shared-lib changes or on request).
3. If the PR has a migration, do the `assubki-d1-migration` skill FIRST (schema before code).
4. Load credentials without printing them, then deploy from the repo that holds `.env`:
   ```bash
   set -a && . ./.env && set +a      # CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID (git-ignored)
   npm run deploy 2>&1 | grep -E "Current Version|Uploaded|Deployed|error"
   npx wrangler deploy -c workers/expire-holds/wrangler.jsonc   # sweeper, when notification/stock/shared code changed
   ```
   `npm run deploy` = `npm run build && wrangler deploy`.
5. Smoke: `npm run test:e2e:prod` (read-only public GETs, expect 5/5). Spot-check the changed page with curl or the browser.
6. `gh pr merge N --merge`, then `git checkout main && git pull --ff-only`. Report the site version id, PR number, and that main == production.

## Pitfalls
- Deploying from a PR branch leaves prod ahead of main; MERGE soon or the next deploy of main rolls it back. Preferred: merge first, deploy from main.
- Wrangler on this machine defaults to a different Cloudflare account (1ffb...). The Worker lives in the Support.supremacysolutions account: use `CLOUDFLARE_ACCOUNT_ID=a7bafdf9f1a31187a2c073c6a1dc059e` (set in `.env`) or deploys/reads hit the wrong account.
- Never add domains via `wrangler deploy --domain` or a `routes` array - it detaches the other custom domains and takes the shop offline (README "Deploying").
- Never set EMAIL_DRY_RUN in wrangler.jsonc (silently stops customer mail).
- Claude Code's auto-mode classifier may block `d1 migrations apply --remote` (prod DB write). Earlier sessions had the user run it; later sessions use the `.env` token. Do not hunt the filesystem for tokens (blocked as credential hunting); ask for the `.env` path or `! npx wrangler login`.
- Before pushing code that needs a column, confirm remote migrations with `npx wrangler d1 migrations list assubki-books --remote`.
- Another Claude session may own a branch/worktree: never push/rebase/delete branches you did not create (e.g. `portal-gaps`).
- Final report must state which checks actually passed and that no dev servers remain (see assubki-local-dev-tests).
