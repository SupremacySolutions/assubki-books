---
name: assubki-telegram-bot
description: Investigate or fix the As-Subki Telegram bot (customer DMs, owner replies, webhook, channel posting). Use when a customer says the bot did nothing, or when changing channel posts/notifications.
---

# Telegram bot

Bot @AsSubkiBooksBot. Webhook `/api/telegram/webhook` (secret `TELEGRAM_WEBHOOK_SECRET`; wrong/missing secret -> 403). Channel id lives in `TELEGRAM_CHANNEL_ID` (moved from a test channel to the real one 2026-09-13; bot must be channel admin).

## Model (why things behave as they do)
- A bot cannot open a conversation. Orders carry `t.me/<bot>?start=<ref>_<token>` (16-char code); tapping it binds the chat to the order. Email is the fallback. Owner chat is bound via a signed "Connect this chat" link (needs `ADMIN_SESSION_SECRET`).
- The bot only answers chats bound to a live order, plus the owner. Payment screenshots are `copyMessage`d to the owner (max 5/order).
- Channel post is removed at DELETE time (bot can only delete own message within 48h).
- `TELEGRAM_DRY_RUN=1` locally; never test against prod bot token.

## Investigating "not working" (read-only)
1. `/admin/health` Telegram section shows Telegram's own getWebhookInfo (last error, pending). The agent usually lacks the bot token, so ask the user to open it (portal needs Google/Access login in the user's Chrome).
2. Prod D1 read-only via `.env` token (see assubki-prod-order-debug): counts only, no customer details:
   `SELECT COUNT(*), COUNT(telegram_chat_id) FROM orders WHERE created_at > unixepoch()-30*86400`; last `telegram_linked_at`; recent messages; notification error column.
3. Check `curl -s -o /dev/null -w %{http_code}` of the webhook without secret = 403.

## Fixes found (PR #79, Nov 2026) - check these first
- Owner replies >30 min after first reply never reached Telegram / truncated to 140 chars.
- Maintenance mode served the "closed" page to the webhook (Telegram drops after a day): webhook must stay open.
- Telegram outage threw instead of returning a failed send (skipped email fallback, caused Telegram retries and duplicate thread messages).
- Owner could not reply to "New order" alerts/payment screenshots (only "Message on" alerts).
- Voice/stickers/video/PDF got "only handles orders": say it takes text and photos.
- Welcome message must depend on order status (awaiting_payment -> send total and how to pay straight away).
- Known gap: owner photos arrive as "Sent a photo." with a link.

## Deploy note
Telegram code is shared with the sweeper: redeploy `workers/expire-holds` too. Telegram message ids stored in `books.telegram_message_id`/`telegram_album_ids`. Use at most MarkdownV2-safe text (prod e2e once caught a rejection a dry run could not).
