You are one of several workers implementing the As-Subki Books admin portal redesign in parallel. Work ONLY in this workspace (your own git worktree and branch). Other workers are editing other pages at the same time on other branches.

READ FIRST (in this repo): AGENTS.md, docs/development.md, docs/superpowers/specs/2026-12-02-admin-portal-redesign.md, and your task numbers in docs/superpowers/plans/2026-12-02-admin-portal-redesign.md. The visual reference for your pages is the mockup source listed in your task (plain HTML with inline styles; treat the layout, wording and states as the spec, translate to this codebase's Astro + Tailwind style using the CSS variables in src/styles, e.g. var(--color-navy), var(--color-ink-soft), var(--radius-panel)).

ALREADY DONE on the base branch (do not redo, do not edit): the portal shell src/layouts/Admin.astro (sidebar, phone tab bar, search), src/lib/attention.ts (Overdue/Waiting/All clear rules), the dashboard (src/pages/admin/index.astro, src/lib/dashboard.ts, src/lib/needs.ts), visitor counting (src/lib/traffic*.ts), src/lib/warnings.ts, src/lib/portal-status.ts, src/lib/owner-push*.ts.

SETUP: node_modules is already installed in this worktree (an APFS clone matching package-lock.json). Do NOT run `npm ci` or `npm install`: this 8 GB machine crashed when five installs ran at once. Heavy commands go only through the npm scripts, which queue for a shared slot.

RESTART NOTE: a previous run of this task was cut off by a power loss after reading files only; nothing was written. Start the task from the beginning.

HARD RULES
- Only change the files listed under "You own". You may make small, necessary edits to existing e2e assertions in scripts/e2e.mjs that your change legitimately breaks (say which in your summary); do not add suites to scripts/e2e.mjs.
- Do NOT edit: src/layouts/Admin.astro, src/pages/admin/index.astro, src/lib/dashboard.ts, src/lib/notify.ts, src/pages/admin/settings.astro, src/pages/admin/health.astro, workers/, wrangler.jsonc, package.json, scripts/test-portal.mjs, any other worker's files.
- Migrations: only create the migration file number(s) given to you. Never edit an existing migration.
- Colours: Overdue chip #b42318 on white text / text #9a1c12 on #fbe4dd; Waiting edge #d9a23a, chip bg #f6ecd2 text #6b4f0e; All clear edge #2f6b46, chip bg #e2efe6 text #24563a. Always show the word with the colour. Secondary grey text #626a79 (not --color-ink-faint) on the paper background.
- Phone layouts: touch targets >= 44px, works at 390px wide. Real <button>/<a>/<label>; aria-label on icon-only buttons. Copy in plain British English in the shop's voice.
- Keep every existing feature and URL working (existing query parameters, form endpoints). Rearrange, do not remove capability.
- Pure logic (no `cloudflare:workers` import) goes in its own src/lib file and is unit tested: add `scripts/portal-tests/<name>.mjs` using `import { test } from './harness.mjs'` and node:assert/strict (see scripts/portal-tests/needs.mjs); the runner discovers files automatically.
- New e2e suites go in their own file `scripts/e2e-suites/<name>.mjs` exporting `export const name = '<key>'` and `export default async function () { const t = suite('NN. Title'); ... }`, importing helpers from '../lib/e2e-helpers.mjs' (suite, db, one, admin, get, html, json, visibleText, created, makeBook, placeOrder, SITE, ORIGIN, CUSTOMER_EMAIL). See scripts/e2e.mjs for how existing suites use them. Run with `npm run test:e2e -- --only=<key>`.
- Use the npm commands only; never start bare astro/wrangler/servers; checks queue for a shared slot on this 8 GB machine - waiting is normal. Keep EMAIL_DRY_RUN/TELEGRAM_DRY_RUN/PUSH_DRY_RUN; never send real messages, never touch production.

DONE MEANS: `npm run typecheck` 0 errors; `npm run test:portal` all pass; your new e2e suite(s) pass; the existing e2e suites named in your task still pass. Then commit your work on your branch with clear messages (no pushing, no PR). Do not stop early with partial work unless blocked.

End your final message with exactly one envelope:

SUPERSET_WORKER_DONE
task: <task-id>
summary: <one-line outcome>
files: <comma-separated paths>
checks: <commands and outcomes>
handoff: <anything the coordinator must know to merge, or none>

or

SUPERSET_WORKER_BLOCKED
task: <task-id>
reason: <specific blocker>
needs: <decision, access, or dependency required>

TASK ID: order-page. Plan tasks 17 (One order page) and 18 (Messages two panes).
Mockups: /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgOrder.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgOrderPhone.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgMessages.dc.html.
You own: src/pages/admin/orders/[ref].astro, src/components/admin/OrderNextStep.astro (new), src/components/admin/CustomerCard.astro (new), src/lib/order-progress.ts (new, pure), src/pages/admin/messages.astro, src/lib/messages.ts (only add markNoReplyNeeded and what the inbox needs), src/pages/api/admin/orders/[ref]/no-reply.ts (new), migrations/0069_no_reply.sql (orders.owner_dismissed_at), a small customerOrderCount helper in a NEW file src/lib/customer-history.ts, scripts/portal-tests/order-progress.mjs, scripts/e2e-suites/order-page.mjs.
Must keep passing: --only=orders ; --only=messages ; --only=amend ; --only=add ; --only=lifecycle ; --only=notifications .
Details: progress line Request -> Confirmed -> Paid -> Posted -> Delivered (collection: Ready, Collected), exactly ONE primary next-step card driven by nextActions() from src/lib/order-status.ts, all rarer actions (add books, take books off, give another week, cancel, delete) inside a "Change this order" <details>; customer card with contact links, address/collecting, their note, "Returning · Nth order"; conversation with saved replies (from Settings) as buttons that fill the reply box. On phone the next-step card is sticky at the bottom. Messages: list and open conversation side by side on desktop (?open=<ref>), stacked on phone; tabs Your turn / Open orders / Everything kept; "No reply needed - take it off my list" sets owner_dismissed_at so it leaves Your turn until the customer writes again. Payment method choices come from the existing saved payment drafts; add no new payment methods.