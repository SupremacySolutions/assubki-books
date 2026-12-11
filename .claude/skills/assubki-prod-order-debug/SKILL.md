---
name: assubki-prod-order-debug
description: Read-only investigation of production As-Subki data (orders, shipments, searches, email usage) and fixing an order total/status issue such as a missing multi-buy discount or lapsed order. Use for "why is order ASB-XXXX ..." questions.
---

# Prod order/data debugging

## Read-only prod D1 query helper
```bash
cd /Users/mikailbhana/Sites/supremacy-solutions/assubki-books
set -a && . ./.env && set +a      # the main checkout's .env holds the user token; worktrees do not
q(){ npx wrangler d1 execute assubki-books --remote --json --command "$1" 2>/dev/null \
  | python3 -c "import json,sys; [print(r) for r in json.load(sys.stdin)[0]['results']]"; }
q "SELECT ref,status,fulfilment,subtotal_pence,postage_pence,total_pence,lapsed_at FROM orders WHERE ref='ASB-XXXX'"
```
Never print customer names/emails/addresses beyond what the task needs; counts and timestamps are enough for bot/health checks. Writes to prod (fixing an order) only with the user's go-ahead; record the change on the order and message the customer in the order conversation when totals change.

## Known cases
- Multi-buy not applied (ASB-BLTR, charged 140 instead of "20 for 130"): "Add books" to an existing order did not count same-price colours of one listing together. Fixed by routing through `groupSavings` (PR #92). Multi-buy across colours is always `groupSavings` (pure fn shared by checkout/basket/summary). Existing order corrected after user OK: 2.50 discount per line, customer messaged.
- Lapsed hold (ASB-BWS8): holds no longer auto-cancel; cron only stamps `orders.lapsed_at` (0044) and the owner confirms/extends/cancels; amend refreshes the 48h.
- Arrived shipment, owner cannot add books to an order (ASB-A2RS): PR #106 re-enabled "Add books" offering spare copies of that shipment, portal only.
- Posting details: tracking/carrier/service live inside the "Next step" card above "Mark as posted" (PR #92). Posted != delivered: stays `dispatched` until "Confirm delivered".
- Cash orders are mostly collection (PR #104); cash+post is kept visibly separate. Do not show payment-screenshot hint on cash/paid orders.
- Arrival of reserved books = announcement only. NO "Yes please", NO "reply within 7 days", no "not coming anytime soon" wording (user rejected; PR #103).
- Spare copies step was dropped (shipments end at Arrived). ~1,519 spares unsellable by design.
- Customer-email typo: correct it on the order page, then "Email their latest update again".

## Pitfalls
- Don't resend emails in bulk without checking Resend's daily cap (assubki-email-resend). The user asked "you didn't resend emails did you" - say explicitly what was/was not sent.
- Closing an order that is already done: ensure no customer email/Telegram fires (mark done via SQL or portal action that does not notify).
- Any query that lists books must include `deleted_at IS NULL` (suite 8 source assertion fails otherwise).
