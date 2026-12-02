# Admin portal redesign — spec

Agreed with the owner on 2 December 2026. The mockups are the visual reference:
https://claude.ai/artifact/TY565EvPFf6JxjS9C4TJVx ("Dashboard" and "Other pages" tabs).
Every figure in the mockups is a sample; layouts, wording and behaviour are what was agreed.

## Principles

1. **Useful, not busy.** A number earns its place only if it changes what the owner does next.
2. **The common job is one tap.** Confirm, mark paid, mark posted, reply and add a listing are reachable from where the owner already is.
3. **One colour language.** Red = overdue, Amber = waiting on you, Green = all clear. Always shown with a word too, never colour alone.
4. **Red banners only when customers are affected now and the owner can fix it.** Everything else lives in Settings › Connections and health and the sidebar status line.
5. **Phone first for daily jobs.** Touch targets ≥ 44 px; the next step sits within thumb reach.
6. **Privacy holds.** No cookies, no third-party trackers; visitors are counted with the existing anonymous daily key (`visitorKey`).

## Portal shell (every page)

- Desktop: navy sidebar with line icons and no group headings (groups split by a hairline):
  Dashboard, Orders, Messages, Listings, Shipments | Pre-orders, Sales, Shelves, Front page, Requests, Reviews | Invoices, Settings.
  Counts in plain numbers beside Orders (orders needing the owner), Messages (unread), Requests (books asked for), Reviews (waiting).
  A Search button (⌘K) under the logo; "View the shop ↗" and a status line ("All systems normal" / "Email needs a look") at the bottom.
- Phone: bottom tab bar — Home, Orders, Messages, Listings, More — with the same counts.
- Health leaves the nav; `/admin/health` redirects to Settings › Connections and health.
- Search finds orders (name, ref, phone, email), listings (English/Arabic title, author, ISBN) and customers.

## Dashboard

- Heading: date, "updated N min ago", and "N things need you today" (N = boxes not All clear).
- Quick actions: Add a listing (primary), Receive a shipment, New sale. ("Post to channel" removed — "Save and post" on a listing already does it.)
- Red banner rules: see Principle 4. Customer-affecting: email failing, customers not told reserved books arrived, a customer not told their order changed (last 24 h, unresolved), shop closed by mistake.
- **Needs you now**: six boxes — To confirm, Messages, To post, Awaiting payment, Reservations, Reviews. Each shows state chip, count, the oldest item (name, amount, age) and a link that opens straight to it.
  - To confirm: Overdue if any hold has lapsed; Waiting if any; Clear if none.
  - Messages: Overdue if the oldest unanswered is > 24 h; Waiting if any.
  - To post: Overdue if the oldest paid order is > 3 days; Waiting if any.
  - Awaiting payment: Overdue if the oldest is > 7 days; Waiting if any.
  - Reservations: Overdue if any reply week lapsed; Waiting if any to confirm; Clear otherwise.
  - Reviews: Waiting if any waiting; Clear otherwise.
  - The "Next up" list is removed; the boxes replace it.
- **How the shop is doing** (7 / 30 / 90 days): Unique visitors, Taken, Orders (with "% collected · % cash" as one line), Conversion (paid orders ÷ unique visitors), Average order, Returning customers — each against the previous period.
- Visitors and takings per day (bars + line); Where visitors come from (Google, typed in, Telegram, Instagram, WhatsApp, other; phone share; top countries); From Google search (clicks, impressions, click rate, English vs Arabic click rate); Path to an order (visited → opened a book → added to basket → sent a request → paid).
- Selling best with views, sold and left; "Viewed often, out of stock" with "Add to next shipment".
- Looked for, not found (short), link to Requests.
- Catalogue to tidy as buttons, including "listed twice" (replaces the "Same title" panel).
- Removed: the collected/posted donut, cash/transfer split (folded into Orders), Taken per shelf (moves to Shelves), long explanations, "Welcome back".

## Sign-in and phone notifications

- Sign-in with the shop's Google account through Cloudflare Access (already supported by `admin-auth.ts`); session 30 days ("1 month" in Access); the shared password retires automatically when `ACCESS_AUD` is set.
- Portal installable to the Home Screen (manifest scoped to `/admin`) so iPhone accepts notifications.
- Owner push notifications reuse `webpush.ts`. Kinds:
  - Straight away: new order to confirm, customer message, payment screenshot sent, hold with 6 h left, something customers would notice.
  - Morning summary 08:00 UK time, only if non-empty: to post, payments to chase, reviews to publish, (optional) books that ran out yesterday.
  - Never: visitor numbers, takings, Google figures, low stock, searches.
- Quiet hours (default 22:00–07:00), holds still come through. "Send a test". Per-kind switches. "Stop the same alerts on Telegram while this phone has notifications on". Devices list with Sign out; Sign out everywhere.
- Phone dashboard shows a one-time "Get new orders on this phone" prompt.

## Other pages

- **Orders**: one list. Status chips: Needs you, To confirm, Awaiting payment, To post, Reserved, On its way, Done. "Include reservations" switch. Search. Each row's next action as a button. Tick boxes → Mark posted, Print packing slips.
- **One order**: progress line (Request → Confirmed → Paid → Posted → Delivered), one Next step card from `nextActions()`, "Change this order" menu for add/take off books, another week, cancel, delete. Customer card with contact, address, note and "Returning · Nth order". Conversation with saved replies. Phone: next step pinned at the bottom; Call / Email / Telegram buttons.
- **Messages**: list and conversation side by side; tabs Your turn / Open orders / Everything; saved replies; "No reply needed — take it off my list".
- **Listings**: Show (On sale / Drafts / Archived / Bin) + one "Needs work" menu (the existing filters) + Sort; rows with cover, Arabic title, shelf, price, ± stock in place, and checks Photo / Text / Shelf / Posted.
- **Edit a listing**: section menu with red/green dots, live shop preview, "Ready to sell? n of 5" checklist, sticky save bar with what changed; How it is sold folded.
- **Shipments**: stages Being written → Open for reservations → Arrived → Spare copies on sale; key numbers per stage; one action per stage; a problem turns the card red with its fix.
- **Pre-orders**: copies wanted (big) with this week's change and people; side panel with who registered, value if all buy, "Add to a shipment" which links the pre-order to a shipment title so registered people are emailed when it arrives.
- **Sales**: live sale results (copies sold and takings vs the same number of days before, discount given, sale books out of stock); per-book sold during/before/left; start and end dates; "Run it again".
- **Shelves**: on sale, out of stock, sold last 30 days per top shelf; empty shelves flagged; drag to reorder.
- **Front page**: each row says what it shows now or why it hides itself; switch per row; small preview; sticky save bar with Undo.
- **Requests**: one card per book asked for by several people; "Now in stock" when a listing matches with "Tell all N it's in"; start a pre-order / add to a shipment; days until forgotten (90-day rule).
- **Reviews**: summary strip (average, this month, ask rate, left to ask + "Ask the next 20"); Publish / Publish with a reply / Hide on each card; low ratings highlighted.
- **Invoices**: Paid, Still owed, Postage, Invoices — each vs last month; Still owed list with age and "Send a reminder"; table and CSV unchanged.
- **Settings**: sections Shop, Payments, Messages, Phone notifications, Sign-in and devices, Connections and health (Email, Telegram, Phone notifications, Database on the paid plan with no daily cap, Website traffic and robots; last seven days figures).
