#!/usr/bin/env bash
# Run a command with THIS repo's accounts (Cloudflare + GitHub). Never use `wrangler login`.
#   scripts/with-env.sh npx wrangler deploy
#   scripts/with-env.sh gh pr create --fill
# Secrets live in ~/.paradev/secrets/<account>.env (chmod 600, outside git) so worktrees need no copies.
set -euo pipefail
ACCOUNT="supremacy"   # supremacy | personal
CF_ACCOUNT_ID="a7bafdf9f1a31187a2c073c6a1dc059e"
GH_USER="SupremacySolutions"
SECRETS="$HOME/.paradev/secrets/$ACCOUNT.env"
[ -f "$SECRETS" ] || { echo "with-env: missing $SECRETS" >&2; exit 1; }
set -a; . "$SECRETS"; set +a
export CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
if [ -z "${SKIP_CF_CHECK:-}" ]; then
  curl -fsS -m 15 -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:?}" https://api.cloudflare.com/client/v4/accounts | grep -q "$CF_ACCOUNT_ID" \
    || { echo "with-env: Cloudflare token does not belong to the $ACCOUNT account; aborting" >&2; exit 1; }
fi
if GH_TOKEN="$(gh auth token --user "$GH_USER" 2>/dev/null)" && [ -n "$GH_TOKEN" ]; then export GH_TOKEN; else echo "with-env: warning: no gh login for $GH_USER" >&2; fi
exec "$@"
