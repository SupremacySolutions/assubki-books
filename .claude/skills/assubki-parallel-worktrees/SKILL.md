---
name: assubki-parallel-worktrees
description: Run several Claude/Codex sessions on As-Subki Books at once using git worktrees, separate ports and cross-session coordination. Use when starting a worktree or when another session is touching the repo.
---

# Parallel sessions / worktrees

Workspaces are made by Paradev (formerly Superset) under `~/.paradev/worktrees/assubki-books/<name>`; extra checkouts exist (`assubki-books-front`, `assubki-books-arrival-audit`) all pointing at the same remote.

## New worktree setup
```bash
git fetch -q origin
git worktree add -b fix/xyz ~/.paradev/worktrees/assubki-books/xyz origin/main
ln -s "$MAIN/node_modules" "$W/node_modules" && cp "$MAIN/.dev.vars" "$W/.dev.vars"   # .dev.vars: dry-run flags
cd "$W" && npx wrangler d1 migrations apply assubki-books --local
PORT=4326 npm run dev    # unique port; each checkout has its own D1/R2/registry
```
`.env` (Cloudflare token) is only in the main checkout and is git-ignored; source it from there for prod reads/deploys.

## Coordination rules (learned)
- Another session may own a branch: do not push/rebase/delete it; send/receive messages through the cross-session channel and keep your edits to your own files.
- When taking over unfinished work (Codex workers, another account `~/.claude-personal`), check `git status` of its worktree, finish, commit, push cleanly, review, merge, deploy.
- Deploy only from main after merge so prod == main. Report "production and main match".
- Checks share slots across workspaces (ASSUBKI_CHECK_SLOTS); only your own checkout's server must be stopped before your checks.
- Codex workers can be launched via Paradev for splitting tasks; user wanted a SEPARATE review before deploy.
- Branch cleanup: before deleting old branches, show what each contains; user approves then asks `git pull` to verify main.
- SSH alias: remote is `git@github.com-supremacy:SupremacySolutions/assubki-books.git` (key ~/.ssh/supremacy_ed25519). `gh repo clone` fails; clone with the alias.
