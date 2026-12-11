---
name: spawn-worker
description: Spawn a named worktree worker for a task in this project, choosing the right model. Use when the orchestrator needs code written, fixed, reviewed or deployed.
---

# Spawn a worker (orchestrator only)

Project: `assubki-books` (id `0adeda04-6dd9-4907-a1cf-914107f565d8`, org `Mikail Bhana's Team (personal)`).

1. Pick a slug `<type>-<what>` (`fix-`, `feat-`, `chore-`, `docs-`, `spike-`).
2. Pick the model: haiku (mechanical/docs), sonnet (normal feature or bug), opus (architecture, payments, migrations, security, irreversible).
3. Run:
   ```
   paradev ws create --local --project 0adeda04-6dd9-4907-a1cf-914107f565d8 --name <slug> --branch <slug> \
     --agent claude --model <model> --prompt "<goal, files, acceptance criteria, open a PR don't merge, read .claude/ACCOUNTS.md>"
   ```
4. Track: `paradev snapshot --local`, `paradev terminals read --local --workspace <id> --terminal <id>`.
5. Review the diff, then tell the user. After the PR merges: `paradev workspaces archive <ws-id> --local`.
