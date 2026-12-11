---
name: supremacy-accounts-guard
description: Make sure git, GitHub, Cloudflare and Claude config for Supremacy Solutions work stays on the Supremacy accounts and never touches Mikail's personal ones (nuqud, uni). Use before any push, deploy, wrangler or gh command under ~/Sites/supremacy-solutions.
---

# Supremacy accounts guard

Two identities exist; mixing them is the main recurring risk.

| Thing | Supremacy | Personal |
|---|---|---|
| Git/GitHub | org/user `SupremacySolutions`, email support.supremacysolutions@gmail.com | `Mikail7908` (nuqud) |
| Cloudflare | Supremacy account, workers.dev subdomain `support-supremacysolutions` | separate personal account (nuqud) |
| Claude config dir | ~/.claude-supremacy-claude | ~/.claude-personal |

## How git is isolated
- `~/.gitconfig` has `includeIf "gitdir:~/Sites/supremacy-solutions/"` -> `~/.gitconfig-supremacy` (user name, email, and `url."git@github.com-supremacy:".insteadOf "git@github.com:"`).
- `~/.ssh/config` host `github.com-supremacy` uses the supremacy ed25519 key. Each repo remote should be `git@github.com-supremacy:SupremacySolutions/<repo>.git` (or rewritten by insteadOf).

## Before acting
1. `pwd` is under ~/Sites/supremacy-solutions; `git config user.email` shows the supremacy address; `git remote -v` points to SupremacySolutions.
2. `npx wrangler whoami`: confirm the Supremacy account/email. If not, ask the user to run `! npx wrangler login` (the user does logins; never type their passwords). `gh auth status` likewise.
3. Cloudflare plugin MCP servers (api, bindings, builds, observability) need `/mcp` authorisation in an interactive terminal; wrangler covers most needs meanwhile.

## Gotchas
- Interactive `wrangler login` expires after hours; for unattended deploys use a scoped CLOUDFLARE_API_TOKEN in a gitignored .env.
- Hosting was moved Vercel -> Cloudflare (Workers static assets, git-connected auto-deploy). Vercel URLs (supremacy-website-alpha, intake-form-amber) are legacy; user said "forget the vercel deploy".
- NEVER deploy client work to a `-preview` worker unless asked (e.g. charcoal-hut-preview.support-supremacysolutions.workers.dev is not the target when told "dont deploy to this").
- Credentials: the user has pasted passwords/tokens into chat before. Never repeat them; suggest rotation; use `wrangler secret put` / .dev.vars.
- Check stale deploys by content, not status code (SPA fallback returns 200 for unknown paths; edge cache serves stale HTML): add `?cb=$RANDOM` and `-H 'Cache-Control: no-cache'`.
