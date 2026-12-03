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

TASK ID: promo-pages. Plan tasks 25 (Pre-orders), 26 (Sales), 27 (Requests), 28 (Reviews), 29 (Invoices).
Mockups: /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgPreorders.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgSales.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgRequests.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgReviews.dc.html, /Users/mikailbhana/.paradev/worktrees/assubki-books/mockups-newly-designed-admin-74829223/docs/superpowers/mockups/2026-12-02-admin-portal/PgInvoices.dc.html.
You own: src/pages/admin/preorders/index.astro, src/lib/preorders.ts (additions), src/pages/api/admin/preorders/[id]/to-shipment.ts (new), src/pages/admin/sales/index.astro, src/lib/sales.ts (additions), src/pages/admin/requests.astro, src/lib/book-requests.ts (additions), src/lib/request-groups.ts (new, pure), src/pages/api/admin/requests/notify.ts (new), src/pages/admin/reviews.astro, src/lib/shop-reviews.ts (add reviewSummary), src/pages/admin/invoices.astro, src/lib/invoice-month.ts (additions), migrations/0070_preorder_shipment.sql, migrations/0071_sale_dates.sql, scripts/portal-tests/request-groups.mjs, scripts/e2e-suites/promo-pages.mjs.
Must keep passing: --only=preorders ; --only=sales ; --only=requests ; --only=reviews ; --only=invoices .
Details: Pre-orders: copies wanted big with "+n this week", people, a selected pre-order panel (who registered, "If all buy" = copies x expected price, blank price => "price to be confirmed"), "Add to a shipment" linking the pre-order to a shipment title (store preorders.shipment_title_id; closing the pre-order keeps the names). Do NOT build arrival emails in workers/ - leave a clear handoff note instead. Sales: live sale results (copies sold and takings in the sale vs the same number of days before, discount given, sale books now out of stock), per-book sold/before/left table, optional starts_at/ends_at columns shown and editable (the coordinator wires the sweeper), "Run it again". Requests: group rows by a normalised key (lower-case, Arabic diacritics/tatweel stripped, alef/ya/ta-marbuta folded; re-implement, do not import searches.ts) into one card "N people", show "Now in stock: <title>" when an in-stock listing matches, "Tell all N it's in" emails each (use the existing email helper in src/lib/email.ts, dry-run locally) then deletes their rows (privacy page promise; second press sends nothing), show "forgotten in N days" from KEEP_DAYS. Reviews: summary strip (average to 1 dp, published, this month, ask rate, left to ask + existing "Ask the next 20" batching unchanged), Publish / Publish with a reply / Hide on each waiting card, rating <= 3 highlighted with data-low. Invoices: Paid / Still owed / Postage / Invoices each vs last month; Still owed list oldest first with "owed N days" (London days) and a Send a reminder button that POSTs to /api/admin/orders/<ref>/remind (another worker builds that endpoint; just call it); the CSV download must stay byte-identical.