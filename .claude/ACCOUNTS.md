# Accounts for `assubki-books`

Single source of truth for which identity this repo uses. No secrets here, only where they live.

| Item | Value |
|---|---|
| Paradev org (primary orchestrator) | Mikail Bhana's Team (personal) (`0eb68c2c-1765-49b1-b655-da0df022ad2c`) |
| Paradev project id | `0adeda04-6dd9-4907-a1cf-914107f565d8` |
| Claude config dir | `~/.claude-personal` by default (the org's `claude` preset). Either org's login may run this repo when one runs out of usage: `claude-as personal` or `claude-as supremacy`. Deploy/GitHub/Chrome identity below never changes. |
| GitHub account | `SupremacySolutions` |
| GitHub auth | SSH alias `github.com-supremacy` (key `~/.ssh/supremacy_ed25519`); git identity via `includeIf` in `~/.gitconfig-supremacy` |
| Cloudflare account | Support.supremacysolutions@gmail.com's Account (`a7bafdf9f1a31187a2c073c6a1dc059e`)  |
| Chrome profile | **Profile 1** ("Umar", support.supremacysolutions@gmail.com) |
| Secrets | `~/.paradev/secrets/supremacy.env` (chmod 600) and macOS Keychain entries named `paradev/...`; repo-local gitignored `.env`/`.dev.vars` where listed below |

Deploy/wrangler: always `scripts/with-env.sh npx wrangler ...` (pins Cloudflare account `a7bafdf9f1a31187a2c073c6a1dc059e`, verifies the token first). Never `wrangler login`; pin `account_id` in `wrangler.jsonc`.

Open a URL in the right profile: `open -na "Google Chrome" --args --profile-directory="Profile 1" <url>`. Never use another profile for this project's logins.

## Project-specific
Chrome `Profile 2` (Maktabah al Subki, subkibooks@gmail.com) holds the As-Subki customer-facing accounts: Resend, Google Cloud, the As-Subki TikTok. Use it ONLY for those; everything else in Profile 1.
Other tools: Resend (key in Keychain `paradev/shared/resend-api-key`, 100/day cap), Telegram bot (token in this repo's gitignored `.dev.vars`), D1 database.
Note: `assubki-books-front` and `assubki-books-arrival-audit` are git worktrees of this repo kept in `~/Sites/supremacy-solutions/`.

## Rules
- Do not paste, print or commit secret values. Use `scripts/with-env.sh` so they are loaded without being shown.
- If any value above disagrees with what you observe (`gh auth status`, `wrangler whoami`, org, Chrome profile), stop and ask the user.
