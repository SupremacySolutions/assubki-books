# As-Subkī Books — how the codebase works

An Islamic bookshop in Leicester. Around 225 titles, mostly classical Arabic
texts and madrasah syllabus sets, sold to students who usually arrive knowing
the exact book they want.

The single most important thing to understand: **no money moves through this
site.** An order is a *request to buy*. The customer sends it, the shop replies
with a total and payment details over email or Telegram, and payment is
arranged directly. Nothing here takes a card. Almost every design decision
downstream follows from that.

---

## The stack

| | |
|---|---|
| Framework | Astro 7, server-rendered (`output: 'server'`) |
| Runtime | Cloudflare Workers, via `@astrojs/cloudflare` |
| Database | Cloudflare D1 (SQLite) |
| Images | Cloudflare R2, served through a Worker route |
| Styling | Tailwind v4, one `@theme` block in `src/styles/global.css` |
| Fonts | Self-hosted via `@fontsource` — Spectral, IBM Plex Sans, Noto Naskh Arabic |
| Email | Resend |
| Messaging | A Telegram bot, for both customers and the owner |

A **second Worker** (`workers/expire-holds/`) exists only to run a cron trigger:
the Astro adapter owns the main Worker's entrypoint and gives no way to add a
`scheduled` handler to it.

**Roughly**: 28 pages, 36 API routes, 28 library modules, 11 components,
21 migrations, and one end-to-end suite of 444 assertions.

---

## The shape of it

```
src/
  pages/            routes — .astro renders, .ts is an API endpoint
    index catalogue book basket checkout order   (customer)
    admin/…                                       (portal, guarded)
    api/…                                         (JSON and form endpoints)
    img/[...key].ts                               (R2, resized on the fly)
  lib/              everything with a rule in it
  components/       shared markup
  scripts/          client-side TypeScript, bundled by Astro
  layouts/          Base.astro (shop) and Admin.astro (portal)
  middleware.ts     the single guard point
migrations/         hand-applied, NNNN_snake_case.sql
scripts/e2e.mjs     the test suite
workers/            the cron Worker
```

**`src/lib` is where the rules live.** If a decision could be made two
different ways in two different places, it belongs in `lib` so it cannot be.
`order-status.ts` is the clearest example: the customer page, the emails, the
Telegram messages and the portal all read their wording from it, because they
once drifted and a collection order was described as "posted" in three places
out of four.

---

## The data model

Twenty-six tables. The ones that matter:

**`books`** — a listing. `stock` is what is physically held; `reserved` is what
open orders have spoken for. **Availability is always `stock - reserved`**, and
`CHECK (reserved <= stock)` is what makes two people racing for the last copy
safe. Not the read before it — the constraint. The read exists to produce a
readable error message.

**`stock_ledger`** — every movement, with a reason. `field` is `'stock'` or
`'reserved'`, `delta` is signed. The invariant the suite asserts is that
`books.reserved` equals `SUM(delta) WHERE field='reserved'` for every book. Any
code that moves one without the other is a bug, which is why releasing a hold
goes through one shared helper (`lib/stock-release.ts`) rather than the four
hand-written copies it used to be.

**`orders`** / **`order_items`** — an order and its lines. `access_token` is a
16-byte random hex string; it is the customer's entire authority over their own
order, compared in constant time. There is no customer login anywhere.

**`order_amendments`** — what was taken off an order after it was placed, or
put on it, and what the figures went from and to. The lines themselves are gone by then, so
this is the only thing that can still answer "what did this order say before?"
— the question a customer asks when the page and the email in their inbox
disagree. `orders.amended_at` is a marker beside it, so the two order pages can
skip this table entirely for the orders that were never changed, which is
nearly all of them.

**`categories`** — shelves, nested by a `path` string (`hadith/hadith-works`).
Each has a three-letter **classmark** derived from the discipline's Arabic name
(NHW for naḥw, TSW for taṣawwuf), because that is how a madrasah student
actually navigates.

**`book_sets`** / **`book_set_stock`** — a set sellable whole *or* in named
parts. Each part is an ordinary `books` row sharing one **per-volume** pool.
Per-volume rather than a single "sets in stock" because after selling volumes
1–2 out of three sets you hold two complete sets *and* three of volumes 3–4,
and no single number says both.

**Choices** (migration 0059) — one listing sold in colours, sizes, bindings or
editions: the 13-line Mushaf in brown, burgundy, navy and green. The listing is
the **parent**: title, photos, description, shelves, multi-buy offers and the
channel post, and `choice_name` says what the choice is ("Colour"). Each choice
is an ordinary `books` row with `choice_of` pointing at it, its own `stock` and
price, a short `choice_label` for the picker, and a `title` stored as
`"<listing title> - <label>"` because the title is what an order line
snapshots. Nothing is pooled. Choices carry `set_part = 1`, which now means
"sold only through another listing's picker", so every `NOT_A_PART` filter
already hides them. A listing is sold one way: a set or choices, never both
(trigger `books_one_way_to_sell`). **Editions** (`edition_group`,
`edition_name`, `edition_label`) link separate listings of one book - the A4 and
the A5 - shown on each other's pages as one more picker row.

**`settings`** — key/value. Payment message drafts, the collection address, the
maintenance flag, the owner's Telegram chat id, the admin session epoch, and
health markers like `last_email_error`.

---

## Three kinds of stock

This is the part most likely to trip someone up.

| | what it means | where it lives |
|---|---|---|
| **On the shelf** | a copy you can have today | `stock - reserved` |
| **Set pool** | volumes shared between a set and its parts | `book_set_stock.have`, minus what siblings hold |
| **Choices** | a listing sold in colours: each colour is counted on its own row | the parent's `stock` is their sum, kept by trigger |
| **Coming** | a delivery not yet arrived | `incoming - reserved_incoming` |

They are **never added together.** A card that summed them would be telling a
customer they can have two, one of which is imaginary.

A claim on a delivery cannot use `reserved`, because that column counts copies
held out of `stock` and there is nothing on the shelf to hold. The equivalent
guard needed a trigger (`books_incoming_not_oversold`) since SQLite cannot add
a cross-column CHECK to an existing table without rebuilding it.

**A reservation has no deadline until the books land.** The 48-hour sweep
releases anything still `requested` *with an expiry*; a reservation is given
none, because the customer cannot be asked to complete an order for books that
do not exist yet.

When the delivery arrives that changes, and it changes in a *different column*.
`orders.pay_by` is set to seven days out, and a second sweep releases anything
still unanswered by then - the copies are real now, and holding them for
somebody who has stopped replying costs the next customer.

The two are deliberately not the same column. `confirm.ts` has never cleared
`expires_at`, so every order in `awaiting_payment` still carries the stale
48-hour value it was created with, long in the past; a sweep keyed on that
across both statuses would expire every live confirmed order in the shop. When
this was written, production had one such order. `pay_by` is set only by an
arrival, so nothing that predates shipments carries one.

---

## The order lifecycle

```
requested ─→ awaiting_payment ─→ paid ─→ dispatched ─→ completed
    │               │              │          │
    └─── cancelled / expired ──────┴──────────┘
```

- **`requested`** — copies held for 48 hours. Two things sweep them: an inline
  call at the top of `createOrder`, and the cron Worker. Both, deliberately —
  whether a customer can buy the last copy must not depend on when a scheduled
  job last fired.
- **`awaiting_payment`** — the owner has quoted a total and sent payment
  details. This is the line that governs cancellation.
- **`paid`** — the hold becomes a sale: `reserved` down, `stock` down, both
  ledgered.
- Cash orders are their own path throughout, because nothing is owed until the
  books change hands.

**Customer cancellation** turns on that middle line. Before payment details go
out the customer cancels outright and the copies return immediately. After, it
becomes a request the owner answers; the order does not move until they do. The
customer's stated reason and the owner's note are separate columns and are
never shown as one voice.

**Amending** is the third answer to "I have changed my mind", and the one the
shop had no button for: a customer asked for three titles to be taken off an
order and the portal could only cancel the whole thing. `POST
/api/admin/orders/<ref>/amend` takes a new quantity per line, releases the
difference exactly as cancelling releases a hold — `reserved`, or
`reserved_incoming` for a claim on a delivery, every copy ledgered under
`'order amended'` — reprices the order, and tells the customer what changed.

Three rules make it safe:

- **Only while it is unpaid.** Past payment the copies have left `stock` and
  any money is settled off the site; the same two statuses `UNPAID` names.
- **It never empties an order.** That is a cancellation, which has its own
  button, releases everything and tells the customer it is over.
- **It never empties the shop's record of it.** What came off is snapshotted
  into `order_amendments`, because the lines it names are gone.

The order discount is *scaled* by what is left rather than worked out again
from today's rule — a customer must not lose a deal because the shop moved its
threshold afterwards, or gain one it never offered. The subtotal is written by
SQL from the lines themselves, after the same batch's own deletes, so the
figures cannot disagree with the order they describe.

**Adding** is the same event in the other direction, and for a while it was
refused: a new line needs an availability check, the set pool, a fresh hold and
today's sale price, and the answer was that somebody who wants more books places
another order. That answer costs one customer two references, two holds with
different clocks and two postage quotes for one parcel, with the owner doing the
arithmetic by hand in the conversation. `POST /api/admin/orders/<ref>/add` takes
a quantity per book id, holds the copies exactly as checkout does — `reserved`,
or `reserved_incoming` on a reservation, every shelf copy ledgered under
`'books added'` — reprices the order and tells the customer.

Nothing about what may be sold is decided there. `lib/availability.ts` is the
single read behind both checkout and adding, so the portal cannot accept a title
the shop would refuse a customer, and `howToAdd` in `lib/amend.ts` decides
whether this order is the right kind to take it: a shelf order takes shelf
copies, a reservation takes claims on its own shipment, and never the other way
round — the two are held in different columns and carry different promises about
when they can be packed. Between the picker's read and the button, a customer
can take the last copy; the CHECK constraints and the set-pool trigger abort the
batch and the owner is told the copies have gone.

The discount is scaled in this direction too, by the same function. That means
an addition grows it in cash terms, which is the price of the rule: the customer
keeps the *rate* they were quoted, and taking a book off and putting it back
leaves the order penny for penny where it started.

---

## Notifications

`lib/notify.ts` fans out to email and Telegram together, via
`Promise.allSettled` — one channel failing must not take the other down. The
wording comes from `lib/order-status.ts` so the page, the email, the Telegram
message and the portal cannot disagree.

Telegram is opt-in through a deep link carrying the order reference and a token
prefix. A customer who has connected once stays reachable for later orders,
carried forward by email address.

**Failures are recorded, not swallowed.** `last_email_error` and
`last_notify_error` are written to `settings` and surfaced on the dashboard,
because a message that never left is invisible otherwise — and once was, for two
days.

---

## The portal

Everything under `/admin` is guarded in `src/middleware.ts`, which is also
where the canonical-host redirect, maintenance mode, the CSP nonce and the
security headers live. One guard point, so there is one place to check.

Sign-in is a shared password with a D1-backed throttle (5 failures per address
per 15 minutes) and an HMAC-signed cookie whose key mixes in a session epoch,
so "sign out everywhere" is one click. The code is written to expect Cloudflare
Access in front of it eventually; the password is the interim.

Pages: **Dashboard** (analytics, cached 60s, one batched query),
**Orders** (the worklist), **Listings**, **Shelves**, **Settings**.

---

## The D1 read budget

The free plan allows **5,000,000 rows read a day**. This has been the recurring
constraint of the project, and one query once ate 95% of it — a category count
that joined `categories` against itself with `OR … LIKE`, costing 34,687 rows
every time anyone loaded any page with a shelf list.

Standing rules:

1. **Measure, do not assume.** `npx wrangler d1 insights assubki-books
   --sort-by reads` names the offenders. `npx wrangler d1 info assubki-books`
   gives the daily totals.
2. **Roll up in JavaScript** rather than joining a table to itself. Both the
   category counts and the shelf list were rewritten this way, from ~34,000 and
   ~23,000 rows to ~1,300 and two flat reads.
3. **Cache anything a page hits on every load** — 60 seconds is the house
   default (`categoryCounts`, `dashboard`, `backInStock`).
4. **Watch out for expression indexes.** `WHERE LOWER(x) = ?` cannot use an
   index on `x`; it needs one on `LOWER(x)`.

Current usage is around **1.1M rows a day, about 22%**, and a fair share of that
is the test suite rather than customers.

---

## Testing

`npm run test:e2e` now owns a disposable database and a production-built local
Worker, using fake credentials and dry-run notifications. It stops its server
and removes storage afterwards. `npm run test:e2e:prod` is a read-only public
smoke check. See [the development guide](development.md) for the full check list,
process ownership rules and image synchronisation. Historical assertion counts
below are not the current baseline.

**What the suite cannot see**, learned the hard way:

- **It posts to APIs, not through forms.** The set builder was nested inside
  another form for its entire existence — browsers discard a nested `<form>`
  and its button submits the outer one — and every test passed throughout.
  Anything form-shaped needs checking in a real browser.
- **The build does not typecheck.** Astro compiles with esbuild. A reference to
  an undefined variable ships happily and throws at runtime.
- **Production differs.** Astro inlines small script bundles, which cannot
  carry a CSP nonce; locally the only un-nonced script was the dev toolbar, so
  a broken CSP looked clean until it was deployed.

---

## Deploying

```bash
npm run deploy                                          # the site
npx wrangler deploy -c workers/expire-holds/wrangler.jsonc   # the cron Worker
npx wrangler d1 execute assubki-books --remote --file migrations/NNNN_*.sql
```

Migrations are **hand-applied and not tracked by a runner** — apply locally
first, then remote. Images are cached immutably, so a changed file at the same
key never propagates; `IMAGE_VERSION` in the URL is what busts it.

---

## Conventions

- **Comments explain why, never what.** If a line needs saying twice it is
  written once and named well instead.
- **Copy is part of the code.** The wording a customer reads is chosen as
  carefully as the query behind it, and lives in `lib` where it cannot drift.
- **Refuse rather than guess.** A half-filled row in the set builder is
  rejected, not inferred; an unknown category path is a 404, not an empty grid.
- **Say the true thing.** If a delivery might slip, the shop says "mid-October"
  rather than a date it could miss.

---

## Things that will bite

- **`is:inline` + `define:vars` ships verbatim** — no TypeScript syntax in
  those blocks.
- **Forms cannot nest.** This has broken two things already.
- **Two fields can share a name** across different forms on the listing editor
  (`volumes`); `querySelector` picks the first.
- **`RETURNING` is a reserved word**; `AS returning` silently breaks a query.
- **The set pool is not the listing's `stock`.** For a set member, `books.stock`
  is a vestigial number nobody reads for availability. Writing it is both
  ineffective and dangerous.
- **`setOptions` is the shop's view** and filters to live listings. The portal
  wants `setOptionsForOwner`, which does not. The same split for choices:
  `choicesFor(id)` and `choicesFor(id, true)`.
- **A choice listing's `stock` is written by triggers** (0059): the sum of what
  its choices have free, so the catalogue, sorting and "in stock only" read it
  like any other listing. Never write it by hand, never hold it - checkout
  (`sellable`) and `booksByIds` refuse the parent, and a trigger aborts a hold
  on it. Each colour's stock is edited in "How it is sold", not in Price and
  stock or the listings page's inline box.
- **Multi-buy across choices goes through `groupSavings`.** Colours priced at
  the listing's price share the listing's offers and count together; checkout,
  the basket and the checkout summary all call the same pure function.
- **`??` does not mean "if it failed".** `(await panel?.review(f)) ?? f` was
  meant to cover the review panel being absent, and swallowed the panel's own
  `null` for Cancel with it - so refusing a crooked photo uploaded it anyway.
  Where a function answers `null` on purpose, test for the thing that might be
  missing, not for the answer.
- **Candidate covers stay on our origin.** Anything found off-site is served
  through `/api/admin/covers/image`, which takes a known provider and a
  validated id rather than a URL, so it cannot become an open proxy. The CSP's
  only cover-related exception is Google's fixed attribution image; the cover
  images themselves still use `'self'`.
