---
name: assubki-email-resend
description: Handle As-Subki customer email (Resend free plan 100/day cap), failed-email recovery, and bulk sends like shipment arrival or review invites.
---

# Email via Resend

Provider surface is `deliver()` in `src/lib/email.ts`. Sender domain `assubkibooks.co.uk` (Resend SPF/DKIM on `resend._domainkey` and `send.` subdomain; never touch root MX/SPF - owner mail is IONOS). `ORDER_FROM`, `OWNER_EMAIL` in wrangler vars; `RESEND_API_KEY` secret is SEND-ONLY (cannot read logs).

## Before any bulk send
- Resend free = 100 emails/day (resets 00:00 UTC), 3,000/month. At the cap EVERY email incl. order confirmations fails until midnight UTC.
- Check today's count (`email_usage` table, per day) first. Big consumers: shipment arrival notices (55 on 4 Dec), amendments/cancellations, "Ask past customers" review invites (20 per press, once each).
- Telegram is sent first for arrival notices and review invites; email is the fallback. Duplicate sends were fixed (PR #98). Suggest Resend paid plan if it keeps happening.

## Seeing what actually went out
Resend dashboard (resend.com/emails) in the As-Subki Chrome profile via Claude in Chrome (see NOTES "Chrome profiles"). 15 per page, use "Older".

## Failed emails
Refused emails are kept (`email_failures`, 0074) and can be resent from Portal > Settings > Connections and health (PR #102); confirmations and owner copies are not kept. Resend webhook -> `/api/email-events` (bounced/delayed/delivered; needs `RESEND_WEBHOOK_SECRET`, 503 until set).

## Local/test
`EMAIL_DRY_RUN=1` in `.dev.vars`; never in wrangler.jsonc. Full prod e2e needs `--send-for-real` and burns ~38 emails: use `--only=`. Customer wording rules: no "Yes please" prompts, no reply deadlines; emails must read well on phone and desktop (design review via /design, PR #108).
