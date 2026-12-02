# Turning the connections on

Everything below is optional in the sense that the shop runs without it - orders
are taken, stock is held, and the portal works. Each connection unlocks an
extra service. Until messaging connections are set, the site logs what it would
have sent.

Set secrets from the repo root. They are per-environment and never committed:

```bash
npx wrangler secret put NAME
```

For local development put the same names in `.dev.vars` (already gitignored).

---

## 1. Email - Resend (free, 3,000/month)

Without this, customers get no confirmation and no payment details.

1. Sign up at resend.com and verify the sending domain.
2. Create an API key.

| Secret | Example | What it does |
|---|---|---|
| `RESEND_API_KEY` | `re_xxx` | Authorises sending |
| `ORDER_FROM` | `orders@assubkibooks.co.uk` | The From address - must be on the verified domain |
| `OWNER_EMAIL` | the shop's inbox | Where new order emails land |

Until the domain moves to Cloudflare, Resend can verify it at IONOS instead -
it needs its own DNS records either way.

## 2. Telegram bot

Two separate jobs: announcing listings in the channel, and DMing customers
their payment details.

1. Message [@BotFather](https://t.me/BotFather) → `/newbot`. Keep the token.
2. Add the bot to the channel **as an administrator** with permission to post.
3. Get the channel id: forward any channel message to `@userinfobot`, or use
   `@channelusername` if it is public.

| Secret | Example |
|---|---|
| `TELEGRAM_BOT_TOKEN` | `7712345678:AAH...` |
| `TELEGRAM_BOT_USERNAME` | `AsSubkiBooksBot` (no `@`) |
| `TELEGRAM_CHANNEL_ID` | `@alsubkibooks` or `-1001234567890` |
| `TELEGRAM_WEBHOOK_SECRET` | any long random string you invent |

Then point Telegram at the site - once, after deploying:

```bash
curl "https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<your-domain>/api/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>"
```

**Why the webhook matters.** A bot cannot start a conversation - Telegram only
lets it message someone who messaged it first. The customer taps *Connect
Telegram* on their order page, which opens the bot with their order reference,
and the webhook binds that chat to the order. Without the webhook registered,
nobody can ever be reached by DM and everything falls back to email.

`TELEGRAM_BOT_USERNAME` is what builds that link. Set it or the button never
appears.

## 3. Portal sign-in

Two ways in. The second retires the first automatically.

**Now - shared password.** Works immediately:

```bash
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put ADMIN_SESSION_SECRET   # any long random string
```

**Live since 2 December 2026 - Cloudflare Access with Google.** The shop's
Google account (and the developer's) sign in with Google; nothing else gets in.

1. Google Cloud (any account) → Google Auth Platform → Clients → **Web
   application**. Authorised JavaScript origin
   `https://still-band-b7e1.cloudflareaccess.com`; redirect URI
   `https://still-band-b7e1.cloudflareaccess.com/cdn-cgi/access/callback`.
   While the consent screen is in Testing, add every allowed address under
   **Audience → Test users**.
2. Zero Trust → Integrations → Identity providers → **Google**, with that
   client's ID and secret.
3. Zero Trust → Access controls → Applications → self-hosted app **"As-Subki
   shop portal"**: destinations `assubkibooks.co.uk/admin` and
   `assubkibooks.co.uk/api/admin`, login method Google only (instant auth),
   session duration 1 month, policy "Shop owner" = Emails allow-list.
4. Copy the **Application Audience (AUD) tag**.

| Secret | Value |
|---|---|
| `ACCESS_TEAM_DOMAIN` | `still-band-b7e1.cloudflareaccess.com` |
| `ACCESS_AUD` | the AUD tag |

The worker lives in the Support Cloudflare account; if wrangler defaults to
another account, prefix commands with
`CLOUDFLARE_ACCOUNT_ID=a7bafdf9f1a31187a2c073c6a1dc059e`.

The moment `ACCESS_AUD` is set, the password path stops working - deliberately,
so there are never two ways in. `ADMIN_PASSWORD` has been deleted.
`ADMIN_SESSION_SECRET` stays: it is no longer a way in, but it signs the
owner's "Connect this chat" Telegram link and salts the anonymous visitor key
for search misses and visit counts. Without it those quietly break. To add a person, add their email to the "Shop owner" policy
(and as a Google test user while the client is in Testing).

## 4. Google Books cover lookup

Open Library works without configuration. A Google Books API key adds a second,
independent group of cover results in **Books → listing → Find a cover**.

The Books API is free and needs no billing account. There is a daily request
quota; going over it returns an error, it does not produce a bill. Creating the
project requires accepting Google Cloud's terms, which only the account holder
can do.

1. At <https://console.cloud.google.com/>, create or choose a project.
2. Enable the **Books API** (APIs & Services → Library → "Books API" → Enable).
3. APIs & Services → Credentials → Create credentials → API key.
4. Restrict it: **Application restrictions → None**, and
   **API restrictions → Restrict key → Books API**.

   Not a referrer or IP restriction. This key is used from a Cloudflare Worker,
   which sends no referrer and has no fixed address, so either of those would
   simply block every request. Restricting it to one API is what stops a leaked
   key being useful for anything else.
5. Add it to the deployed Worker:

```bash
npx wrangler secret put GOOGLE_BOOKS_API_KEY
```

For local development, add `GOOGLE_BOOKS_API_KEY=...` to `.dev.vars`. Never put
the key in `wrangler.jsonc` or commit it.

**Portal → Settings → Owner alerts** reports whether Google answered. Until a
key is set it reads as not connected, and Open Library carries the picker on
its own.

The picker deliberately keeps Google results in their own labelled block,
preserves Google's relevance order, shows the official Powered by Google mark,
and links every result to Google Books. Those are product-branding requirements,
not decorative choices.

---

## 5. Order notifications (Web Push)

Customers can press **Turn on** on their order page to get a phone or browser
notification when the order changes or the shop writes to them. Nothing to sign
up for: the shop signs its own messages with a VAPID key pair.

The public half is `VAPID_PUBLIC_KEY` in `wrangler.jsonc`. The private half is a
secret:

```bash
npx wrangler secret put VAPID_PRIVATE_KEY
```

It is the base64url `d` value of the P-256 key whose public point is
`VAPID_PUBLIC_KEY`. Until it is set the order page still offers the button and
subscriptions are stored, but nothing is sent. Replacing the pair stops every
existing subscription working, so rotate both together and only on purpose.

Locally, `PUSH_DRY_RUN=1` logs what would be sent; preview and the E2E suite
force it. Do not put the private key in `.dev.vars` without it.

On iPhone and iPad, Safari only allows notifications for sites added to the
Home Screen (iOS 16.4 and later); the order page says so there instead of
offering a button that cannot work.

---

## 6. Reviews

Customers review the books on a finished order from their order page. The
"Order complete" email and Telegram message ask them to, and
**Portal → More → Reviews → Ask past customers** asks earlier orders, 20 at a
time, once each. Nothing is public until it is published from that page.

Published reviews show on the book page, as stars on book cards and on
`/reviews`. Each book page also gives Google its rating in the format Google
reads (schema.org `Product` with `aggregateRating` and `review`). Google
decides whether to show the stars, usually some weeks after it re-crawls a page.
Check a page with Google's Rich Results Test, and watch **Search Console →
Review snippets**.

Reviews of the shop itself belong on its Google Business Profile, where they
show beside the shop's name in Search and Maps. Put the profile's "Ask for
reviews" link in `SITE.googleReviewUrl` (`src/lib/format.ts`), and the order
page and review emails will offer it.

Needs migration `0063_reviews.sql`.

---

## Checking it worked

The portal's **Settings** page reports what is connected, and the **Dashboard**
warns about anything missing. Both read the live bindings, so they tell you the
truth about the deployed environment rather than what you meant to set.

A confirmed order that could not be delivered to anyone leaves the order in the
queue and says so, rather than marking it handled. If you see *"Nothing was
sent"*, email is not configured and that customer never connected Telegram.
