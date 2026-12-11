---
name: assubki-local-dev-tests
description: Run the As-Subki Books dev server, previews and tests under the repo's process-ownership rules (AGENTS.md). Use before starting any server, running checks, or finishing a task in this repo or a worktree.
---

# Local dev and tests (AGENTS.md rules)

Read `docs/development.md` first. Only use npm scripts.

## Commands
```bash
npm run dev            # PORT=4325 npm run dev for a non-default port (strictPort)
npm run build && npm run preview     # final browser checks use compiled Worker
npm run dev:stop ; npm run dev:status ; lsof -nP -iTCP -sTCP:LISTEN
npm run typecheck
npm run test:e2e -- --only=suiteA,suiteB     # disposable DB + build + server
npm run test:e2e:prod                        # read-only public smoke
npm run test:reservations | test:multibuy | test:portal | test:search | test:covers | test:backup | test:tooling
npm run dev:images     # sync prod cover bytes to local R2 for visual parity (servers stopped)
npx wrangler d1 migrations apply assubki-books --local      # new worktree starts with empty DB
```

## Rules
- Never launch bare astro/vite/wrangler dev, nohup or background jobs. Every server you start must be stopped before the final answer (`dev:stop`, then verify listeners; do not kill unrelated apps by port).
- Keep `EMAIL_DRY_RUN=1`, `TELEGRAM_DRY_RUN=1`, `PUSH_DRY_RUN=1` in gitignored `.dev.vars`. Local dev once shared the PROD bot token and posted to the real channel; dry-run flags prevent real sends. No live sends without explicit user authorization.
- Checks run sequentially via scripts/run-check.mjs and queue for slots; waiting is not a failure. e2e counts as two slots. Stop the server in YOUR checkout before checks/migrations/builds.
- Prefer targeted suites over the full e2e (user preference). Full-run flake: `TypeError: terminated` then all later suites "crash" = machine killed the server, not a code bug. On macOS `sqlite3 -readonly` can fail on idle-WAL DBs (already handled by test:e2e:db).
- Use a fresh customer email when asserting on the Telegram Connect button (createOrder carries chat by email).
- Layout sweep suite 41 (`zz-portal-layout.mjs`) is opt-in: set ASSUBKI_E2E_CHROME and PORTAL_LAYOUT_SHOTS (390 and 1440 px).
- HTTP tests do not click UI; verify interaction/appearance in a browser on the compiled preview.
- Final report: which checks passed, missing coverage, and whether processes/listeners remain.
