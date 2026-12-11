# As-Subki Books - project notes (harvested from transcripts, Aug-Dec 2026)

User: Mikail (developer, "Supremacy Solutions" studio). Client/owner: shop owner in Leicester (uses Telegram + portal on phone). Repo: /Users/mikailbhana/Sites/supremacy-solutions/assubki-books (extra checkouts: assubki-books-front, assubki-books-arrival-audit; worktrees in ~/.paradev/worktrees/assubki-books/).

## Stack
- Astro 7 SSR on Cloudflare Workers (@astrojs/cloudflare), Tailwind v4, TypeScript. D1 `assubki-books` (FTS5 books_fts), R2 `assubki-books-uploads` (binding `UPLOADS`, never `IMAGES`), Analytics Engine `assubki_hits`.
- Second Worker `workers/expire-holds` (cron */15 sweep: holds, notices, owner alerts, 8am summary) - deploy with `npm run deploy:sweep` / `npx wrangler deploy -c workers/expire-holds/wrangler.jsonc`.
- Email: Resend (not Cloudflare Email). Telegram bot + channel. Web Push (VAPID; private key is a secret, public in wrangler.jsonc). Google Books/Open Library cover lookup. Owner portal at /admin behind Cloudflare Access (Google).
- Live: https://assubkibooks.co.uk (www and .com redirect 301 to it via src/middleware.ts). Repo `SupremacySolutions/assubki-books`; PRs numbered up to ~#109+.
- Node >=22.12. Key scripts: npm run dev/build/preview/deploy/deploy:sweep/typecheck/test:e2e[:prod]; scripts/backup-remote.mjs; scripts/resize-covers.mjs; docs/schema-reconciliation/check-schema.mjs.
- Business model: no payment on site. An order is a request that holds copies 48h; owner arranges bank-transfer/cash over Telegram/email. Availability = stock - reserved (src/lib/db.ts only). Statuses/labels only in src/lib/order-status.ts. Shipments: incoming/preorder books, claims queue, arrival notice. Stages: Being written -> Open -> Arrived.

## Accounts / tools by task
- Cloudflare: Worker, zone, D1, R2, Access all in the **Support.supremacysolutions** account (id a7bafdf9f1a31187a2c073c6a1dc059e). Machine's default wrangler login is a different account (1ffb..., personal, has a paid Workers plan the user once asked about migrating to - the shop itself was upgraded to Workers Paid 2026-11-25). Use `.env` (git-ignored, main checkout) with a user API token + that account id; load via `set -a; . ./.env; set +a`. Never echo it. The Worker's own `CLOUDFLARE_API_TOKEN` secret is a separate read-only "Account Analytics: Read" token.
- GitHub: account SupremacySolutions via SSH alias `github.com-supremacy` (key ~/.ssh/supremacy_ed25519); `gh` authenticated; PR flow with `gh pr create/merge --merge`.
- Claude config dirs: ~/.claude, ~/.claude-personal, ~/.claude-supremacy-claude (same memory files copied). Sessions run in Paradev/Superset workspaces.
- Chrome (via Claude in Chrome extension): As-Subki Chrome profile = As-Subki TikTok, Resend dashboard, Google Merchant Center, shop Google account (subkibooks@gmail.com). Mikail's other Chrome = Search Console, ElevenLabs, Muslim High Street TikTok, Google Cloud (OAuth client). Always list/select the browser and verify the account. Google refuses to sign the shop account in from Mikail's computer ("couldn't verify it's you"), so the user logs in himself first.
- Portal login: Google via Cloudflare Access, team `still-band-b7e1.cloudflareaccess.com` (SETUP.md example "supremacy" is wrong), app "As-Subki shop portal", policy "Shop owner" emails; password removed 2 Dec 2026. `ADMIN_SESSION_SECRET` must stay set. Agents cannot log in; the user logs in on a browser session, then agent proceeds.
- Resend: free plan, 100/day; domain verified through IONOS DNS records at first, DNS now at Cloudflare. Google Cloud (Books API key, OAuth), Search Console (URL-prefix property), Merchant Center (85 valid listings), Cloudflare Registrar (.com), Namecheap/IONOS history (domain was inside IONOS hosting contract 108987489; .co.uk registrar Ionos SE).

## Conventions
- Use the managed npm scripts; stop servers; dry-run flags always; targeted e2e suites; report passed checks honestly.
- Migrations: backup-before-00NN.sql (git-ignored) + Time Travel bookmark, then apply remote, then deploy.
- PR per change, "review then deploy then merge"; final reports are plain-language, list version ids, PR numbers, "main matches production", "no servers left running". User prefers plain wording, no em-dash-style padding in customer messages.
- All customer wording: concise, no pressure, no reply deadlines; kept English first, Arabic added not leading (titles/search).
- Covers: 5:7 frame, full-bleed, never padded; after cover work run resize-covers.mjs AND bump IMAGE_VERSION (immutable 1-year cache).
- Listing queries need `deleted_at IS NULL`; set parts are rows with set_part=1 excluded from listings; choice listings' stock is trigger-written (never write/hold parent).
- Design reviews through /design and design-critique artifacts; phone and desktop (390 / 1440 px) both required.

## Gotchas / user corrections
- Deploy needs the right Cloudflare account; wrong account silently targets wrong Worker.
- Classifier blocks prod DB writes and credential searches; ask the user or use `.env`. ("is there no token somewhere" -> a dedicated token was later created and put in .env, 600 perms.)
- Do not run migrations without a backup; user once said "can you not do the migration yourself" and ran it himself - confirm who applies.
- "Sold in parts" must not create extra catalogue listings (one managed listing, parts hidden).
- Do not auto-cancel holds; flag to owner. Do not auto-move shipments to arrived when stock decremented manually - "it should stay open, stock count just reduces".
- Owner never uses spare-copy listing; dropped.
- Remove bulk-action toolbars in listings except multi-select delete (PR #13/#14 reverted).
- Duplicate message sends and annoying "yes please still interested" messages were removed.
- Full e2e is slow; the user asked for targeted suites.
- D1 free-plan 5M rows/day was exceeded twice (24 Sep, 25 Nov); per-colo Cache API caching is insufficient; avoid category rollups in SQL (do in JS).
- Resend 100/day cap bites on shipment days.
- Do not build own payment system / fee-taking features (user rejected). Currency is a guide ("about $97") beside GBP; Wise later.
- TikTok: compressed copy only, As-Subki profile, user adds sound.
- Working dir scratchpads get wiped.
- SEO/AEO baseline 9 Dec 2026: 942 clicks / 13.2k impressions / pos 12.4 (3 months); re-check about 23 Dec; Arabic CTR ~1.8% vs 7.3% site.

## Docs worth reading in repo
AGENTS.md, README.md (Things that will bite you, Deploying), SETUP.md (secrets), docs/development.md, docs/codebase.md, docs/schema-reconciliation/README.md, docs/reservation-workflow.md, docs/superpowers/plans/2026-12-02-admin-portal-redesign.md, per-user memory in ~/.claude*/projects/-Users-mikailbhana-Sites-supremacy-solutions-assubki-books/memory/.
