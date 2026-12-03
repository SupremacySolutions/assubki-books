# Admin Portal Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the owner's portal to the agreed mockups: a tidy dashboard with useful figures (including unique visitors), one colour language for "needs you", Google sign-in with phone notifications, and every portal page reworked so regular jobs take one tap.

**Architecture:** Astro pages on Cloudflare Workers with D1/R2, as today. New figures come from what is already stored in D1, plus two new sources: a cookieless page-view beacon written to Workers Analytics Engine, and a daily Search Console pull cached in D1. Owner phone notifications reuse `src/lib/webpush.ts`. Pure decision logic (status colours, warning rules, notification timing, traffic source, readiness checks) lives in small files with no `cloudflare:workers` import so plain Node scripts can test it; pages and endpoints are covered by the e2e suite.

**Tech Stack:** Astro 7, TypeScript, Tailwind (portal tokens in `src/styles`), Cloudflare Workers, D1, R2, Workers Analytics Engine, Cloudflare Access, Web Push (VAPID), Google Search Console API.

**Spec:** `docs/superpowers/specs/2026-12-02-admin-portal-redesign.md` (visual reference: https://claude.ai/artifact/TY565EvPFf6JxjS9C4TJVx)

## Global Constraints

- Read `AGENTS.md` and `docs/development.md` first. Use npm commands only; stop any server you start (`npm run dev:stop`) before your final response; run checks through `scripts/run-check.mjs` (the npm scripts do this).
- `EMAIL_DRY_RUN=1`, `TELEGRAM_DRY_RUN=1`, `PUSH_DRY_RUN=1` for all local work. Never send real email, Telegram or push without the owner's explicit say-so.
- Never point tests at production D1/R2. `npm run test:e2e -- --only=<suite>` uses disposable storage.
- Colours: Overdue `#b42318` (chip bg) / text `#9a1c12` on `#fbe4dd`; Waiting edge `#d9a23a`, chip `#f6ecd2` / `#6b4f0e`; Clear edge `#2f6b46`, chip `#e2efe6` / `#24563a`. Every state also shows its word: "Overdue", "Waiting", "All clear".
- Secondary grey text is `#626a79` (passes 4.5:1 on white and on `--color-paper`); do not use `--color-ink-faint` for text on the paper background.
- Touch targets ≥ 44 px on phone layouts; real `<button>`, `<a href>`, `<input>` + `<label>`; icon-only buttons carry `aria-label`.
- Copy is plain British English in the shop's voice ("Needs you now", "All clear", "Send a reminder"); no "Analytics" page name (see `src/pages/admin/dashboard.astro`).
- No cookies, no third-party trackers. Visitor identity is only `visitorKey()` from `src/lib/searches.ts` (daily-rotating hash). Robots (`isRobot`) and signed-in owner sessions are never counted.
- New D1 migrations continue the sequence from `0066_…`. Every migration must apply to an empty database and to production's current schema.
- Pure helpers must not import `cloudflare:workers`, so `node --experimental-strip-types` can import them.
- Commit after each task with a message describing the change for the owner; end every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Empty shop / first day.** No orders, no visitors, Analytics Engine or Search Console unreachable: every panel shows one honest line ("No visitors counted yet"), never `NaN`, `£NaN`, `Infinity%` or a crashed page. Tests: Task 6 (`dashboard with an empty database renders`), Task 8 (`trafficSummary returns null on API failure`).
2. **Arabic text everywhere.** Arabic titles in search results, listings, requests and notifications render RTL in Noto Naskh and are matched by search with and without diacritics. Tests: Task 3 (`search finds a listing by its Arabic title`), Task 27 (`requests group Arabic spellings`).
3. **Owner on a phone with notifications off or denied.** Pages must work exactly the same; the prompt is dismissible and never reappears once dismissed; a dead push endpoint is dropped after `MAX_FAILURES`, not retried forever. Tests: Task 11 (`a 410 endpoint is removed`), Task 14 (`dismissed prompt stays dismissed`).
4. **Pressing a one-tap action twice** (Confirm, Mark posted, Send a reminder, Tell all N it's in, Ask the next 20): the second press changes nothing and sends nothing twice. Tests: Task 15 (`bulk mark posted twice sends one notice per order`), Task 19 (`a second reminder within 24 h is refused`), Task 27 (`telling requesters twice emails once`).
5. **Time zones.** "Today", the 08:00 summary, quiet hours and "days owed" use Europe/London across the clock change. Tests: Task 11 (`quiet hours across the October clock change`), Task 13 (`summary fires at 08:00 London in BST and GMT`).

---

## Phase 0 — Foundations

### Task 1: Pure-helper test runner

**Files:**
- Create: `scripts/test-portal.mjs`
- Modify: `package.json` (scripts)

**Interfaces:**
- Produces: `npm run test:portal`; `scripts/test-portal.mjs` exports nothing and imports every file listed in its `SUITES` array (`./portal-tests/<name>.mjs`), each of which calls the shared `test(name, fn)` from `scripts/portal-tests/harness.mjs`.

- [ ] **Step 1:** Create `scripts/portal-tests/harness.mjs` exporting `test(name, fn)` (supports async; counts passes; on failure prints the name and sets `process.exitCode = 1`) and `done()` (prints `N passed`). Pattern: copy the small `test()` helper at the top of `scripts/test-multibuy.mjs`.
- [ ] **Step 2:** Create `scripts/test-portal.mjs` with `const SUITES = [];` that dynamically imports each entry then calls `done()`.
- [ ] **Step 3:** Add `"test:portal": "node scripts/run-check.mjs node --experimental-strip-types --no-warnings scripts/test-portal.mjs"` to `package.json`.
- [ ] **Step 4:** Run `npm run test:portal`. Expected: `0 passed`, exit 0.
- [ ] **Step 5:** Commit.

### Task 2: One colour language — `attention()`

**Files:**
- Create: `src/lib/attention.ts`, `scripts/portal-tests/attention.mjs`
- Modify: `scripts/test-portal.mjs` (add `'attention'` to `SUITES`)

**Interfaces:**
- Produces:
  ```ts
  export type Attention = 'overdue' | 'waiting' | 'clear';
  export const ATTENTION_WORD: Record<Attention, string>; // 'Overdue' | 'Waiting' | 'All clear'
  export interface Queue { count: number; oldestAgeHours: number | null; lapsed?: number }
  export function attentionFor(kind: 'confirm' | 'messages' | 'post' | 'payment' | 'reservations' | 'reviews', q: Queue): Attention;
  ```

- [ ] **Step 1: Write the failing tests** in `scripts/portal-tests/attention.mjs`:
  ```js
  test('nothing waiting is all clear', () => assert.equal(attentionFor('confirm', { count: 0, oldestAgeHours: null }), 'clear'));
  test('a lapsed hold is overdue', () => assert.equal(attentionFor('confirm', { count: 3, oldestAgeHours: 50, lapsed: 1 }), 'overdue'));
  test('holds within time are waiting', () => assert.equal(attentionFor('confirm', { count: 2, oldestAgeHours: 47, lapsed: 0 }), 'waiting'));
  test('a message unanswered over 24 h is overdue', () => assert.equal(attentionFor('messages', { count: 1, oldestAgeHours: 25 }), 'overdue'));
  test('paid but unsent over 3 days is overdue', () => assert.equal(attentionFor('post', { count: 1, oldestAgeHours: 73 }), 'overdue'));
  test('unpaid over 7 days is overdue', () => assert.equal(attentionFor('payment', { count: 1, oldestAgeHours: 169 }), 'overdue'));
  test('reviews are never overdue', () => assert.equal(attentionFor('reviews', { count: 9, oldestAgeHours: 900 }), 'waiting'));
  test('words', () => assert.deepEqual(ATTENTION_WORD, { overdue: 'Overdue', waiting: 'Waiting', clear: 'All clear' }));
  ```
- [ ] **Step 2:** `npm run test:portal` → FAIL (module not found).
- [ ] **Step 3:** Implement `attentionFor` with thresholds: messages 24 h, post 72 h, payment 168 h; confirm and reservations use `lapsed > 0`.
- [ ] **Step 4:** `npm run test:portal` → PASS.
- [ ] **Step 5:** Commit.

### Task 3: Portal search (⌘K)

**Files:**
- Create: `src/lib/admin-search.ts`, `src/pages/api/admin/search.ts`, `src/components/admin/SearchDialog.astro`, `src/scripts/admin-search.ts`
- Modify: `scripts/e2e.mjs` (new suite `34. Portal search`)

**Interfaces:**
- Produces:
  ```ts
  export interface SearchHit { kind: 'order' | 'book' | 'customer'; title: string; detail: string; href: string }
  export async function adminSearch(q: string, limit?: number /* 8 per kind */): Promise<SearchHit[]>;
  ```
  `GET /api/admin/search?q=` → `{ hits: SearchHit[] }` (admin only, 401 otherwise).

- [ ] **Step 1: Write the failing e2e suite** `34. Portal search`: signed in, `q=ASB-` + a seeded ref returns that order first; `q=<customer phone digits>` finds the order; `q=<Arabic title without diacritics>` finds the listing (Review Focus 2); `q=<ISBN>` finds the listing; signed out → 401; `q=` (empty) → `{ hits: [] }`.
- [ ] **Step 2:** `npm run test:e2e -- --only=portal search` → FAIL.
- [ ] **Step 3:** Implement `adminSearch`: orders by `ref`, `customer_name LIKE`, digits-only phone match, email; books via the existing catalogue search used by `src/lib/search-query.ts` (keeps Arabic normalisation); customers = distinct emails from orders, `href` to `/admin/orders?q=<email>`. Dialog opens on ⌘K / Ctrl+K and from the sidebar button; arrow keys + Enter navigate; Escape closes.
- [ ] **Step 4:** Run the suite → PASS. `npm run typecheck` → no errors.
- [ ] **Step 5:** Commit.

### Task 4: Warning rules — only what affects customers now

**Files:**
- Create: `src/lib/warnings.ts` (pure), `scripts/portal-tests/warnings.mjs`
- Modify: `src/lib/notify.ts` (`lastNotifyError` returns `{ message: string; at: number } | null`; `recordNotifyFailure` stores `last_notify_error_at`; a later successful owner→customer notice clears both), `src/lib/d1-usage.ts` (drop `usageLevel`/`D1_DAILY_ROW_LIMIT` from any banner use; keep `d1Usage()` for Health)

**Interfaces:**
- Produces:
  ```ts
  export interface WarningInput { emailConfigured: boolean; emailError: string | null; notifyError: { message: string; at: number } | null; stuckOrders: number; stuckError: string | null; shopClosed: boolean; telegramConfigured: boolean; now: number }
  export interface Banner { text: string; href: string; action: string }
  export function dashboardBanners(i: WarningInput): Banner[];           // red banners: customer-affecting only
  export function systemStatus(i: WarningInput): { ok: boolean; text: string }; // 'All systems normal' | 'Email needs a look' | 'N things to check'
  ```

- [ ] **Step 1: Write the failing tests:** email failing → one banner, text starts `Customer emails are failing.`; `stuckOrders: 2` → banner mentions `2 people have not been told`; `notifyError.at` 25 h ago → no banner; 2 h ago → banner; `telegramConfigured: false` alone → no banner but `systemStatus().ok === false`; `shopClosed: true` → banner `The shop is closed to customers.` with action `Open it again`; all fine → `[]` and `'All systems normal'`.
- [ ] **Step 2:** `npm run test:portal` → FAIL.
- [ ] **Step 3:** Implement. Notify-error freshness window: 24 h.
- [ ] **Step 4:** PASS; `npm run typecheck` clean.
- [ ] **Step 5:** Commit.

### Task 5: Portal shell — sidebar, tab bar, counts, status line

**Files:**
- Create: `src/components/admin/PortalNav.astro`, `src/components/admin/PortalTabBar.astro`, `src/components/admin/icons.ts`, `src/lib/portal-counts.ts`
- Modify: `src/layouts/Admin.astro` (replace the two-row header nav and "More" menu), `src/pages/admin/health.astro` (becomes a 301 to `/admin/settings?s=health`)
- Test: `scripts/e2e.mjs` suite `35. Portal shell`

**Interfaces:**
- Consumes: `SearchDialog` (Task 3), `systemStatus()` (Task 4).
- Produces:
  ```ts
  export interface PortalCounts { orders: number; messages: number; requests: number; reviews: number }
  export async function portalCounts(): Promise<PortalCounts>; // one batched D1 round trip, cached with the dashboard's minute cache
  ```
  `orders` = to confirm + awaiting payment + to post (+ reservations to confirm). `requests` = distinct requested books (Task 27 grouping key; until then, rows).

- [ ] **Step 1: Write the failing e2e suite** `35. Portal shell`: every admin page has one `nav[aria-label="Portal"]` containing the 13 links in spec order and no "Health" link; seeded with 2 unread messages the Messages link shows `2`; the page marks its own link `aria-current="page"`; `/admin/health` → 301 to `/admin/settings?s=health`; at a 390 px viewport the tab bar shows Home, Orders, Messages, Listings, More and every tab is ≥ 44 px tall.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Build the shell from the mockups (`PgOrders.dc.html` sidebar markup is the reference; icons are the stroke paths in its `I` map). Status line text comes from `systemStatus()`.
- [ ] **Step 4:** Run the suite → PASS; run suites `7. Admin authentication` and `10. Portal: orders` → still PASS.
- [ ] **Step 5:** Commit.

## Phase 1 — Dashboard

### Task 6: Dashboard data for the six boxes

**Files:**
- Modify: `src/lib/dashboard.ts`
- Test: `scripts/e2e.mjs` suite `36. Dashboard boxes`

**Interfaces:**
- Consumes: `attentionFor` (Task 2).
- Produces: `Dashboard.needs: Record<'confirm'|'messages'|'post'|'payment'|'reservations'|'reviews', NeedBox>` where
  ```ts
  interface NeedBox { count: number; value: string; state: Attention; oldest: { name: string; ref: string | null; pence: number | null; ageHours: number } | null; line: string; href: string }
  ```
  `value` is the display figure (count, or `£186` for payment). `href` opens the oldest item when `count === 1`, else the filtered list. Keep the query count flat: extend the existing grouped aggregates rather than adding one query per box.

- [ ] **Step 1: Write the failing e2e suite:** seed one lapsed request, one paid-unsent order 4 days old, nothing else → `/admin` shows "To confirm" with `Overdue`, "To post" with `Overdue`, "Reviews" with `All clear`, heading `2 things need you today`; with an empty database the page renders, heading `Nothing needs you today`, no `NaN` anywhere in the HTML (Review Focus 1).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; measure rows read before and after with `wrangler d1 execute --local` `EXPLAIN QUERY PLAN` and note the figure in the commit message (D1 budget memory: reads are the constraint).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit.

### Task 7: Dashboard page (desktop and phone)

**Files:**
- Modify: `src/pages/admin/index.astro` (rewrite markup), `src/lib/dashboard.ts` (add `days: 7`, `bestSellers[].views/left`, `outOfStockViewed`, `duplicates` count from `sharedTitleGroups()`)
- Create: `src/components/admin/NeedCard.astro`, `src/components/admin/KpiTile.astro`, `src/components/admin/TrafficPanels.astro`
- Test: extend suite `36. Dashboard boxes`

**Interfaces:**
- Consumes: `dashboardBanners` (Task 4), `Dashboard.needs` (Task 6), `trafficSummary` (Task 8; render "No visitors counted yet" when `null`), `searchConsoleSummary` (Task 9; hide panel when `null`).

- [ ] **Step 1: Write the failing assertions:** `?d=7` is accepted (7/30/90; anything else → 30); quick actions are exactly "Add a listing", "Receive a shipment", "New sale" (no "Post to channel"); no element with text "Welcome back", "How it goes out" or "Taken per shelf"; Catalogue to tidy includes `listed twice` when a duplicate title is seeded; the Orders KPI note reads like `71% collected · 58% cash`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Build from mockups `Main.dc.html` (desktop) and `Mobile.dc.html` (phone, single column, boxes as rows). Chart: CSS bars for daily uniques + inline SVG polyline for takings, `role="img"` with an `aria-label` summarising totals.
- [ ] **Step 4:** PASS; `npm run build` succeeds.
- [ ] **Step 5:** Commit.

## Phase 2 — Visitors and Google

### Task 8: Cookieless visitor counting

**Files:**
- Create: `src/lib/traffic-source.ts` (pure), `src/lib/traffic.ts`, `src/pages/api/hit.ts`, `src/scripts/hit.ts`, `scripts/portal-tests/traffic-source.mjs`
- Modify: `wrangler.jsonc` (`"analytics_engine_datasets": [{ "binding": "HITS", "dataset": "assubki_hits" }]`), `src/layouts/Base.astro` (load `hit.ts`), `src/pages/privacy.astro` (one sentence: visits are counted anonymously, with no cookies), `worker-configuration.d.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Source = 'google' | 'direct' | 'telegram' | 'instagram' | 'whatsapp' | 'other';
  export function classifySource(referrer: string | null, utmSource: string | null): Source;
  export type HitKind = 'view' | 'book' | 'basket' | 'request';
  export async function recordHit(request: Request, kind: HitKind, path: string, referrer: string | null): Promise<void>;
  export interface TrafficSummary { uniques: number; previousUniques: number; daily: { day: string; uniques: number }[]; sources: { source: Source; uniques: number }[]; countries: { code: string; uniques: number }[]; phoneShare: number; funnel: { visited: number; openedBook: number; basket: number; request: number }; bookViews: Map<number, number> }
  export async function trafficSummary(days: 7 | 30 | 90): Promise<TrafficSummary | null>;
  ```
  Data point: `blobs: [kind, path, source, country, device]`, `indexes: [visitorKey]`. "Paid" in the funnel comes from D1 orders, not from hits.

- [ ] **Step 1: Write the failing pure tests:** `classifySource('https://www.google.co.uk/', null) === 'google'`; `('https://t.me/AsSubkiBooks', null) === 'telegram'`; `('https://l.instagram.com/…', null) === 'instagram'`; `(null, 'whatsapp') === 'whatsapp'`; `(null, null) === 'direct'`; `('https://assubkibooks.co.uk/x', null) === 'direct'` (own site); `('https://bing.com', null) === 'other'`.
- [ ] **Step 2: Write the failing e2e checks** (suite `37. Visitor counting`, dry run writes to a local stub binding): `POST /api/hit` without `Sec-Fetch-Site: same-origin` → 204 and nothing recorded; with a robot user agent → nothing recorded; with an admin session cookie → nothing recorded; a normal browser POST → one data point; `trafficSummary` when the API token is missing returns `null` and the dashboard shows "No visitors counted yet" (Review Focus 1).
- [ ] **Step 3:** Run both → FAIL.
- [ ] **Step 4:** Implement. Beacon uses `navigator.sendBeacon('/api/hit', JSON.stringify({ kind, path, ref: document.referrer }))` on load, on book pages (`kind: 'book'`, book id in path), on add-to-basket (`'basket'`) and on request submit (`'request'`). Reading uses the Analytics Engine SQL API (`https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/analytics_engine/sql`) with the existing `CLOUDFLARE_API_TOKEN` (needs "Account Analytics: Read" added); `COUNT(DISTINCT index1)` per day; cache 10 minutes in the module like `d1-usage.ts`; any failure → `null`.
- [ ] **Step 5:** PASS both; `npm run build` succeeds.
- [ ] **Step 6:** Commit. Note in the commit body that the token needs the Analytics read permission added in the Cloudflare dashboard.

### Task 9: From Google search

**Files:**
- Create: `migrations/0066_search_console.sql`, `src/lib/search-console.ts`, `src/lib/script-split.ts` (pure), `scripts/portal-tests/script-split.mjs`
- Modify: `workers/expire-holds/index.ts` (daily pull after 06:00 London), `workers/expire-holds/wrangler.jsonc` (secret names only)

**Interfaces:**
- Produces:
  ```sql
  CREATE TABLE search_console_daily (day TEXT NOT NULL, query TEXT NOT NULL, clicks INTEGER NOT NULL, impressions INTEGER NOT NULL, PRIMARY KEY (day, query));
  ```
  ```ts
  export function isArabicQuery(q: string): boolean;               // any char in U+0600–U+06FF / U+0750–U+077F
  export function splitByScript(rows: { query: string; clicks: number; impressions: number }[]): { english: { clicks: number; impressions: number }; arabic: { clicks: number; impressions: number } };
  export async function pullSearchConsole(db: D1Database, day: string): Promise<number>; // rows stored
  export async function searchConsoleSummary(days: 7 | 30 | 90): Promise<{ clicks: number; impressions: number; ctr: number; englishCtr: number; arabicCtr: number; topQueries: { query: string; clicks: number }[] } | null>;
  ```
  Auth: service account JSON in secret `GSC_SERVICE_ACCOUNT`, property `GSC_SITE` (e.g. `sc-domain:assubkibooks.co.uk`); sign the RS256 JWT with WebCrypto; scope `https://www.googleapis.com/auth/webmasters.readonly`. Search Console data lags ~2 days: pull `day = today − 3`.

- [ ] **Step 1: Write the failing pure tests:** `isArabicQuery('رياض الصالحين') === true`; `isArabicQuery('riyad us saliheen') === false`; `isArabicQuery('tafsir تفسير') === true`; `splitByScript` sums clicks/impressions into the right bucket and returns zeros (not `NaN`) for an empty array.
- [ ] **Step 2:** `npm run test:portal` → FAIL.
- [ ] **Step 3:** Implement; `ctr` = clicks ÷ impressions, `0` when impressions is `0`. Summary returns `null` when the table has no rows in range.
- [ ] **Step 4:** PASS; apply the migration locally (servers stopped) and run `npm run typecheck`.
- [ ] **Step 5:** Commit. The owner must add the service account as a restricted user on the Search Console property; say so in the commit body.

## Phase 3 — Sign-in and phone notifications

### Task 10: Google sign-in and an installable portal

**Files:**
- Create: `public/admin.webmanifest` (`"start_url": "/admin"`, `"scope": "/admin"`, `"display": "standalone"`, name "As-Subkī portal", icons from `public/icon-*.png`)
- Modify: `src/layouts/Admin.astro` (`<link rel="manifest" href="/admin.webmanifest">`, `apple-mobile-web-app-capable`), `SETUP.md` (Access steps)
- Test: suite `7. Admin authentication` (extend)

**Interfaces:**
- Consumes: existing `authenticate()` in `src/lib/admin-auth.ts` — no code change to verification.

- [ ] **Step 1: Write failing assertions:** admin pages link `/admin.webmanifest`; the manifest parses and has `scope: "/admin"`; the public shop pages do not link it.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. In `SETUP.md` document: Access application covering `/admin*` and `/api/admin*`; identity provider Google; policy "Emails: the shop's Google account" only; session duration "1 month"; set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`; then delete `ADMIN_PASSWORD` (the code already retires it).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit. Switching Access on in production is the owner's step, not part of this task.

### Task 11: Owner push subscriptions and timing rules

**Files:**
- Create: `migrations/0067_owner_push.sql`, `src/lib/owner-push.ts`, `src/lib/owner-push-rules.ts` (pure), `src/pages/api/admin/push.ts`, `scripts/portal-tests/owner-push-rules.mjs`
- Modify: `public/sw.js` (notification click opens `data.url`; already handles customer pushes — keep both)

**Interfaces:**
- Produces:
  ```sql
  CREATE TABLE owner_push_subscriptions (id INTEGER PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()), last_ok_at INTEGER, failures INTEGER NOT NULL DEFAULT 0);
  -- preferences live in settings: owner_push_prefs (JSON)
  ```
  ```ts
  export type OwnerKind = 'new_order' | 'message' | 'payment_proof' | 'hold_ending' | 'customer_problem' | 'summary';
  export interface OwnerPrefs { kinds: Record<OwnerKind, boolean>; quietFrom: string; quietTo: string; muteTelegram: boolean; summaryOutOfStock: boolean } // defaults: all kinds true, '22:00', '07:00', true, false
  export function shouldSendNow(kind: OwnerKind, prefs: OwnerPrefs, now: Date): 'send' | 'hold' | 'skip';
  export function nextQuietEnd(prefs: OwnerPrefs, now: Date): Date;
  export async function pushToOwner(kind: OwnerKind, msg: { title: string; body: string; url: string }): Promise<number>; // devices reached
  export async function ownerPushHealthy(): Promise<boolean>; // ≥1 subscription with failures === 0
  ```
  `POST /api/admin/push` `{subscription,label}` → save; `DELETE` `{endpoint}`; `PATCH` `{prefs}`; `POST /api/admin/push?test=1` → sends "Test from the shop portal".

- [ ] **Step 1: Write failing pure tests:** disabled kind → `'skip'`; `new_order` at 23:30 London → `'hold'`; `hold_ending` at 23:30 → `'send'` (holds come through); `message` at 07:00 → `'send'`; quiet hours spanning midnight work; on 25 Oct 2026 (BST→GMT) 22:30 London is quiet whatever the UTC offset (Review Focus 5); `nextQuietEnd` at 23:00 returns 07:00 next day London.
- [ ] **Step 2: Write failing e2e** (suite `38. Owner notifications`, `PUSH_DRY_RUN=1`): subscribe stores one row; subscribing the same endpoint twice keeps one row; a send that the stub answers 410 removes the row (Review Focus 3); `muteTelegram` with a healthy device → the owner Telegram notice for a new order is not sent (dry-run log shows none); signed out → 401.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement; reuse `encryptPayload`/`vapidHeader` from `webpush.ts` and `MAX_FAILURES` behaviour from `push.ts`. Held messages are stored in `settings.owner_push_held` (JSON array, max 20) and flushed by the cron at quiet end.
- [ ] **Step 5:** PASS; commit.

### Task 12: Send the right owner notifications

**Files:**
- Modify: `src/lib/notify.ts` (`notifyOrderPlaced` owner part, `notifyNewMessage` owner part), `src/pages/api/admin/orders/[ref]/proof.ts` and the Telegram webhook's payment-proof path (`src/pages/api/telegram/webhook.ts`), `workers/expire-holds/index.ts` (hold-ending pass), `migrations/0068_hold_warned.sql` (`ALTER TABLE orders ADD COLUMN hold_warned_at INTEGER`)
- Test: suite `38. Owner notifications` (extend)

**Interfaces:**
- Consumes: `pushToOwner`, `ownerPushHealthy`, `shouldSendNow` (Task 11); `dashboardBanners` (Task 4) for `customer_problem`.
- Message copy (exact):
  - new_order: title `New order to confirm`, body `{name} · {n} book(s) · {£total} · {to post|to collect}`
  - message: title `Message from {name}`, body first 120 chars of the message in quotes
  - payment_proof: title `Payment screenshot from {name}`, body `{ref} · {£total} · mark it paid`
  - hold_ending: title `Hold runs out in 6 hours`, body `{name} · {ref} · confirm or let it go`
  - customer_problem: the banner text from `dashboardBanners`

- [ ] **Step 1: Write failing e2e:** placing an order produces one `new_order` push (dry-run log); a customer message produces one `message` push; a request whose hold has 5 h 50 m left gets one `hold_ending` push on the sweep and none on the next sweep (`hold_warned_at` set); an email failure produces one `customer_problem` push, and a second identical failure within 24 h produces none.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; existing suites `11. Notifications, for real` and `32. Order notifications` still PASS.
- [ ] **Step 5:** Commit.

### Task 13: Morning summary

**Files:**
- Create: `src/lib/morning-summary.ts` (pure), `scripts/portal-tests/morning-summary.mjs`
- Modify: `workers/expire-holds/index.ts` (call once per London day at ≥ 08:00, guarded by `settings.summary_sent_on`)

**Interfaces:**
- Produces:
  ```ts
  export interface SummaryInput { toPost: number; unpaidPence: number; unpaidOrders: number; reviewsWaiting: number; ranOut: { title: string; views: number }[] | null }
  export function morningSummary(i: SummaryInput): { title: 'Good morning'; body: string } | null;
  export function isSummaryDue(now: Date, sentOn: string | null): boolean; // London date, hour ≥ 8, not already sent today
  ```

- [ ] **Step 1: Write failing tests:** all zero → `null`; `{toPost:4, unpaidPence:18600, unpaidOrders:3, reviewsWaiting:2}` → body `4 to post · £186 unpaid across 3 orders · 2 reviews to publish`; one review → `1 review to publish`; `isSummaryDue` true at 08:00 London on 1 July (BST, 07:00 UTC) and on 1 December (GMT, 08:00 UTC), false at 07:59, false when `sentOn` is today (Review Focus 5).
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit.

### Task 14: Phone notifications settings and the dashboard prompt

**Files:**
- Create: `src/pages/admin/settings/notifications.astro` (rendered as the "Phone notifications" section of Task 30), `src/scripts/owner-push.ts`
- Modify: `src/pages/admin/index.astro` (phone-only prompt)
- Test: suite `38. Owner notifications` (extend)

**Interfaces:**
- Consumes: `/api/admin/push` (Task 11).

- [ ] **Step 1: Write failing e2e:** the section lists the five "Straight away" kinds and three summary kinds with `role="switch"` controls; quiet hours inputs default `22:00`/`07:00`; toggling a switch PATCHes prefs and survives reload; the devices list shows each subscription label with Sign out and has "Sign out everywhere" (existing `/api/admin/sign-out-everywhere`); the dashboard prompt appears only when no subscription exists for this browser and `settings.push_prompt_dismissed` is unset; pressing "Not now" sets it and the prompt never returns (Review Focus 3).
- [ ] **Step 2:** FAIL. **Step 3:** Build from mockup `Notifications.dc.html`; the iPhone hint ("Share → Add to Home Screen") shows only when `navigator.standalone === false` on iOS. **Step 4:** PASS. **Step 5:** Commit.

## Phase 4 — Orders and messages

### Task 15: Orders list — one list, chips, row actions, bulk

**Files:**
- Modify: `src/pages/admin/orders/index.astro`, `src/lib/admin-db.ts` (`listOrders` gains `bucket` and `q`)
- Create: `src/pages/api/admin/orders/bulk.ts`, `src/lib/order-buckets.ts` (pure), `scripts/portal-tests/order-buckets.mjs`
- Test: suite `10. Portal: orders` (extend)

**Interfaces:**
- Produces:
  ```ts
  export type Bucket = 'needs' | 'confirm' | 'payment' | 'post' | 'reserved' | 'onway' | 'done';
  export function bucketOf(o: { status: string; fulfilment: string; cash_payment: number; reservation: boolean }): Exclude<Bucket, 'needs'>;
  export function rowAction(o: …same…): { label: 'Confirm' | 'Mark paid' | 'Mark posted' | 'Collected' | 'Open'; endpoint: string | null };
  ```
  `POST /api/admin/orders/bulk` `{ refs: string[], action: 'posted' }` → `{ done: string[], skipped: string[] }`; uses the same transition and customer notice as `orders/[ref]/status.ts`.

- [ ] **Step 1: Failing pure tests:** `requested` → `confirm`/`Confirm`; `awaiting_payment` → `payment`/`Mark paid`; `paid` + delivery → `post`/`Mark posted`; `paid` + collection → `post`/`Collected`; `dispatched` → `onway`; `completed`/`cancelled`/`expired` → `done`.
- [ ] **Step 2: Failing e2e:** `?bucket=needs` lists confirm+payment+post only; chip counts match; `?q=<phone>` filters; "Include reservations" off hides reservation orders; bulk mark posted on two paid orders moves both and sends one customer notice each; pressing it again returns both in `skipped` and sends nothing (Review Focus 4).
- [ ] **Step 3:** FAIL. **Step 4:** Implement from mockup `PgOrders.dc.html` / `PgOrdersPhone.dc.html`. **Step 5:** PASS. **Step 6:** Commit.

### Task 16: Packing slips

**Files:**
- Create: `src/pages/admin/orders/slips.astro` (print stylesheet; one slip per page: shop name, ref, customer, address or "Collecting", books with quantity, their note)
- Test: suite `10. Portal: orders` (extend)

- [ ] **Step 1:** Failing e2e: `/admin/orders/slips?refs=A,B` returns 200 with two `.slip` sections containing each ref and book titles; unknown ref → skipped, not a 500; signed out → redirect to login.
- [ ] **Step 2:** FAIL. **Step 3:** Implement; "Print packing slips" in Task 15's bulk bar links here. **Step 4:** PASS. **Step 5:** Commit.

### Task 17: One order — progress, next step, change menu, customer card

**Files:**
- Modify: `src/pages/admin/orders/[ref].astro` (restructure, no behaviour change to existing endpoints)
- Create: `src/lib/order-progress.ts` (pure), `scripts/portal-tests/order-progress.mjs`, `src/components/admin/OrderNextStep.astro`, `src/components/admin/CustomerCard.astro`
- Modify: `src/lib/admin-db.ts` (`customerOrderCount(email: string): Promise<number>`)

**Interfaces:**
- Consumes: `nextActions()` from `src/lib/order-status.ts`.
- Produces:
  ```ts
  export type Step = 'request' | 'confirmed' | 'paid' | 'posted' | 'delivered';
  export function progress(status: string, fulfilment: string, cash: boolean): { step: Step; state: 'done' | 'current' | 'todo' }[];
  ```
  Collection orders label the last two steps "Ready" and "Collected".

- [ ] **Step 1: Failing pure tests:** `requested` → first `current`, rest `todo`; `paid` delivery → request/confirmed `done`, paid `current`; collection labels; `cancelled` → all `todo` and a separate `cancelled: true` flag.
- [ ] **Step 2: Failing e2e:** order page shows exactly one primary button inside `[data-next-step]`; "Change this order" is a `<details>` containing Add books, Take books off, Give another week, Cancel, Delete; customer card shows `Returning · 3rd order` for a seeded email with two earlier orders; on a 390 px viewport `[data-next-step]` is `position: sticky; bottom: 0`.
- [ ] **Step 3:** FAIL. **Step 4:** Implement from mockups `PgOrder.dc.html`, `PgOrderPhone.dc.html`. Payment method choices come from the saved payment drafts in Settings (no new payment methods). **Step 5:** PASS; suites `25`, `26` still PASS. **Step 6:** Commit.

### Task 18: Messages — two panes, saved replies, "No reply needed"

**Files:**
- Modify: `src/pages/admin/messages.astro`, `src/lib/messages.ts`
- Create: `src/pages/api/admin/orders/[ref]/no-reply.ts`, `migrations/0069_no_reply.sql` (`ALTER TABLE orders ADD COLUMN owner_dismissed_at INTEGER`)
- Test: suite `17. Messages on an order` (extend)

**Interfaces:**
- Produces: `markNoReplyNeeded(orderId: number): Promise<void>` — the conversation leaves "Your turn" until the customer writes again.

- [ ] **Step 1:** Failing e2e: `/admin/messages?open=<ref>` renders the list and that conversation together; saved replies (from Settings) appear as buttons that fill the textarea; "No reply needed" removes it from Your turn and the Messages count drops by one; a new customer message brings it back.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgMessages.dc.html`; under 900 px the list and conversation stack (list first, conversation on its own URL). **Step 4:** PASS. **Step 5:** Commit.

### Task 19: Payment reminders

**Files:**
- Create: `src/pages/api/admin/orders/[ref]/remind.ts`, `migrations/0070_reminders.sql` (`ALTER TABLE orders ADD COLUMN reminded_at INTEGER`)
- Modify: `src/lib/order-status.ts` (add `paymentReminder(opts): StatusMessage` beside `statusMessage`), `src/lib/notify.ts` (`notifyPaymentReminder(orderId)` using `replyChannel`)

**Interfaces:**
- Produces: `POST /api/admin/orders/[ref]/remind` → `{ sent: true }` or `{ sent: false, reason: 'not_awaiting' | 'too_soon' }`. Copy starts `A gentle reminder about your order {ref}` and repeats the payment details already sent.

- [ ] **Step 1:** Failing e2e: reminder on an awaiting-payment order sends one message (dry run) and sets `reminded_at`; a second within 24 h → `too_soon`, nothing sent (Review Focus 4); on a paid order → `not_awaiting`.
- [ ] **Step 2:** FAIL. **Step 3:** Implement. **Step 4:** PASS. **Step 5:** Commit.

## Phase 5 — Catalogue

### Task 20: Listings — Show, Needs work, stock in place, readiness checks

**Files:**
- Modify: `src/pages/admin/books/index.astro`
- Create: `src/lib/listing-ready.ts` (pure), `scripts/portal-tests/listing-ready.mjs`

**Interfaces:**
- Produces:
  ```ts
  export interface Readiness { photo: boolean; text: boolean; shelf: boolean; posted: boolean; price: boolean }
  export function readiness(b: { image_key: string | null; description_html: string | null; subject_count: number; telegram_message_id: number | null; price_pence: number | null }): Readiness;
  export function readyCount(r: Readiness): number; // 0–5
  ```

- [ ] **Step 1:** Failing pure tests: an empty-HTML description (`<p></p>`) is not `text`; price `0` is not `price`; full book → 5.
- [ ] **Step 2:** Failing e2e (suite `8. Portal: listings` extended): `?show=drafts` maps to the existing draft filter; the Needs work `<select>` options are the existing filters with counts; the ± buttons call `/api/admin/books/stock` and update the number without reload; each row shows four check badges.
- [ ] **Step 3:** FAIL. **Step 4:** Implement from `PgListings.dc.html`; keep all existing filter keys working as URLs. **Step 5:** PASS. **Step 6:** Commit.

### Task 21: Edit a listing — sections, preview, checklist, save bar

**Files:**
- Modify: `src/pages/admin/books/[id].astro` (wrap existing sections; no field behaviour changes)
- Create: `src/components/admin/ListingPreview.astro`, `src/scripts/listing-dirty.ts`

**Interfaces:**
- Consumes: `readiness`, `readyCount` (Task 20).

- [ ] **Step 1:** Failing e2e: the page has a section nav with links to `#book #price #photos #description #shelves #channel #sold`, each with a dot whose `data-state` is `ok` or `missing`; the checklist reads `Ready to sell? 4 of 5` for a book with no description; editing the price shows the save bar text `Unsaved changes: price`; "How it is sold" is a closed `<details>` unless the listing already sells in choices, parts or editions.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgListingEdit.dc.html`; the preview reuses the shop's book card component so it cannot drift. **Step 4:** PASS; suites `8`, `31. Choices` still PASS. **Step 5:** Commit.

### Task 22: Shelves with figures

**Files:**
- Modify: `src/pages/admin/shelves.astro`, `src/lib/shelves.ts` (`shelfStats(days = 30): Promise<Map<number, { live: number; out: number; soldPence: number }>>` — reuse the `byShelf` query moved out of `dashboard.ts`)
- Test: suite `9. Portal: shelves` (extend)

- [ ] **Step 1:** Failing e2e: each top shelf row shows on-sale, out-of-stock and sold figures; a shelf with no live books shows `Empty`; child shelves show "counted on the shelf above"; drag handles are buttons with `aria-label="Drag to move <name>"` and the existing up/down controls still work without JavaScript.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgShelves.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

### Task 23: Front page rows that explain themselves

**Files:**
- Modify: `src/pages/admin/front-page.astro`, `src/lib/home-layout.ts` (`describeSection(id: SectionId): Promise<{ now: string; hidingItself: boolean }>`)
- Test: suite `18. The front page` (extend)

- [ ] **Step 1:** Failing e2e: "Arriving soon" with no shipment on the way reads `Hiding itself: nothing on the way`; a shelf row reads `<n> books · <m> out of stock are left out`; each row has a `role="switch"` control; the save bar shows `Unsaved` after a move and Undo restores the saved order.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgFrontPage.dc.html` (sections: Sale first while running, New releases, Arriving soon, Browse the shelves, shelf rows, How ordering works last). **Step 4:** PASS. **Step 5:** Commit.

## Phase 6 — Stock and promotions

### Task 24: Shipments by stage

**Files:**
- Modify: `src/pages/admin/shipments/index.astro`
- Create: `src/lib/shipment-stage.ts` (pure), `scripts/portal-tests/shipment-stage.mjs`

**Interfaces:**
- Produces:
  ```ts
  export type Stage = 'draft' | 'open' | 'arrived' | 'spares_listed';
  export function shipmentStage(s: { status: 'draft' | 'open' | 'arrived'; spareCopies: number; sparesListed: boolean }): Stage;
  export function stageAction(stage: Stage, problem: boolean): { label: 'Check and open it' | 'Record the delivery' | 'List the spare copies' | 'Retry the emails' | 'Open'; tone: 'primary' | 'danger' | 'plain' };
  ```

- [ ] **Step 1:** Failing pure tests for each stage and that a problem (customers not told) always yields `Retry the emails` / `danger`.
- [ ] **Step 2:** Failing e2e (suite `24. Shipments and reservations` extended): cards show stage bars, the stats for their stage, and finished shipments sit under a closed "Earlier shipments" `<details>`.
- [ ] **Step 3:** FAIL. **Step 4:** Implement from `PgShipments.dc.html`. **Step 5:** PASS. **Step 6:** Commit.

### Task 25: Pre-orders — demand panel and link to a shipment

**Files:**
- Modify: `src/pages/admin/preorders/index.astro`, `src/lib/preorders.ts`
- Create: `migrations/0071_preorder_shipment.sql` (`ALTER TABLE preorders ADD COLUMN shipment_title_id INTEGER REFERENCES shipment_titles(id)`), `src/pages/api/admin/preorders/[id]/to-shipment.ts`
- Modify: the shipment receive flow (`src/pages/admin/shipments/[id]/receive.astro` handler / `src/lib/arrival.ts`) to email registered people when a linked title arrives
- Test: suite `29. Pre-orders` (extend)

**Interfaces:**
- Produces: `weeklyChange(preorderId: number): Promise<number>` (copies registered in the last 7 days); `linkToShipment(preorderId: number, shipmentId: number): Promise<{ titleId: number }>` — adds the book as a shipment title with copies = copies wanted, closes the pre-order, keeps the names.

- [ ] **Step 1:** Failing e2e: list shows copies, people and `+n this week`; selecting a pre-order shows who registered and "If all buy" = copies × expected price (blank price → "price to be confirmed", no `NaN`); linking to a draft shipment adds one title with the right copies; recording that delivery emails each registered person once (dry run) with a link to reserve.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgPreorders.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

### Task 26: Sales — results and dates

**Files:**
- Modify: `src/pages/admin/sales/index.astro`, `src/lib/sales.ts`, `workers/expire-holds/index.ts` (start/end at the set times)
- Create: `migrations/0072_sale_dates.sql` (`starts_at INTEGER`, `ends_at INTEGER` on `sales`)
- Test: suite `20. Sales and split-set checkout` (extend)

**Interfaces:**
- Produces: `saleResults(saleId: number): Promise<{ copies: number; pence: number; givenPence: number; orders: number; beforeCopies: number; beforePence: number; perBook: { title: string; off: number; sold: number; before: number; left: number }[]; outOfStock: number }>` — "before" = the same number of days immediately before `started_at`.

- [ ] **Step 1:** Failing e2e: a live sale card shows results with `▲`/`▼` against the period before; a draft with `starts_at` in the past goes live on the next sweep and ends the running one; a live sale with `ends_at` in the past ends on the next sweep; "Run it again" copies books and percentages into a new draft.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgSales.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

### Task 27: Requests — grouped, matched, answered in one go

**Files:**
- Modify: `src/pages/admin/requests.astro`, `src/lib/book-requests.ts`
- Create: `src/lib/request-groups.ts` (pure), `scripts/portal-tests/request-groups.mjs`, `src/pages/api/admin/requests/notify.ts`

**Interfaces:**
- Produces:
  ```ts
  export function groupKey(terms: string): string;   // same folding rules as normalise() in searches.ts, re-implemented here (searches.ts imports cloudflare:workers): lower-case, Arabic diacritics and tatweel stripped, alef/ya/ta-marbuta folded
  export function groupRequests<T extends { terms: string; at: number }>(rows: T[]): { key: string; terms: string; rows: T[]; firstAt: number }[];
  export async function matchListing(terms: string): Promise<{ id: number; title: string } | null>; // top in-stock catalogue hit
  ```
  `POST /api/admin/requests/notify` `{ key, bookId }` → emails everyone in the group that the book is in, then deletes their rows (privacy page promise).

- [ ] **Step 1:** Failing pure tests: `'Sahih Muslim'` and `'sahih  muslim '` share a key; `'تَفسير السعدي'` and `'تفسير السعدي'` share a key (Review Focus 2); `groupRequests` keeps the earliest `firstAt`.
- [ ] **Step 2:** Failing e2e: three requests for one book show as one card `3 people`; with a matching in-stock listing the card shows `Now in stock`; "Tell all 3 it's in" sends three emails and removes the rows; calling it again sends nothing (Review Focus 4); "forgotten in N days" uses `KEEP_DAYS` (90).
- [ ] **Step 3:** FAIL. **Step 4:** Implement from `PgRequests.dc.html`. **Step 5:** PASS. **Step 6:** Commit.

### Task 28: Reviews summary and actions

**Files:**
- Modify: `src/pages/admin/reviews.astro`, `src/lib/shop-reviews.ts` (`reviewSummary(): Promise<{ average: number | null; published: number; thisMonth: number; askRate: number | null }>`)
- Test: suite `33. Reviews (one per order)` (extend)

- [ ] **Step 1:** Failing e2e: summary strip shows average to one decimal and published count; with no reviews it shows `No reviews yet`, not `NaN`; each waiting card has Publish, Publish with a reply, Hide; a rating ≤ 3 carries `data-low` and the hint `Low rating: a short public reply is worth adding`; "Ask the next 20" keeps today's batching and copy.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgReviews.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

### Task 29: Invoices — month against month, still owed

**Files:**
- Modify: `src/pages/admin/invoices.astro`, `src/lib/invoice-month.ts` (`monthTotals(month)` gains `previous` and `owed: { ref; name; pence; days }[]`)
- Test: suite `30. Invoices` (extend)

**Interfaces:**
- Consumes: `/api/admin/orders/[ref]/remind` (Task 19).

- [ ] **Step 1:** Failing e2e: totals show the change on last month; Still owed lists awaiting-payment invoices oldest first with `owed N days` (London days, Review Focus 5) and a Send a reminder button; the CSV download is byte-identical to today's for the same month.
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgInvoices.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

## Phase 7 — Settings

### Task 30: Settings in sections, with Connections and health

**Files:**
- Modify: `src/pages/admin/settings.astro` (split into sections by `?s=shop|payments|messages|notifications|signin|health`, default `shop`), move the body of `src/pages/admin/health.astro` into a `HealthSection.astro` component
- Create: `src/components/admin/settings/*.astro` (one per section)
- Test: suite `15. Settings, drafts and contact` (extend)

**Interfaces:**
- Consumes: `systemStatus` (Task 4), notifications section (Task 14), `d1Usage()`, `webhookHealth()`, `emailUsage()`.

- [ ] **Step 1:** Failing e2e: the section menu lists the six sections and marks one red when `systemStatus().ok` is false; `?s=health` shows Customer email, Telegram bot and channel, Phone notifications, Database, Website traffic and robots — each `Working` or `Needs a look` with its fix; the Database line says there is no daily limit and never shows the old 5 million figure; every existing settings form still saves (existing assertions in suite 15 pass unchanged).
- [ ] **Step 2:** FAIL. **Step 3:** Implement from `PgSettings.dc.html`. **Step 4:** PASS. **Step 5:** Commit.

### Task 31: Whole-portal check

- [ ] **Step 1:** `npm run typecheck` → no errors.
- [ ] **Step 2:** `npm run test:portal` → all pass.
- [ ] **Step 3:** `npm run test:e2e` (full) → all suites pass.
- [ ] **Step 4:** `npm run build` then `npm run preview`; check every admin page at 1440 px and 390 px against the mockups; `npm run dev:stop`; `npm run dev:status` shows nothing running; `lsof -nP -iTCP -sTCP:LISTEN` shows no listener from this checkout.
- [ ] **Step 5:** Report which checks passed, anything not covered, and the owner-side steps still to do: Access with Google, Analytics read permission on the API token, Search Console service account, VAPID keys present in production.
