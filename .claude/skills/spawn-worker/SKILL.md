---
name: spawn-worker
description: Spawn a named worktree worker for a task in this project, choosing the right model. Use when the orchestrator needs code written, fixed, reviewed or deployed.
---

# Spawn a worker (orchestrator only)

Project: `assubki-books` (id `0adeda04-6dd9-4907-a1cf-914107f565d8`, org `Mikail Bhana's Team (personal)`).

1. Pick a slug `<type>-<what>` (`fix-`, `feat-`, `chore-`, `docs-`, `spike-`).
2. Pick the model. Default `claude-opus-5-5` + `--effort high`. Use `claude-fable-5-2` for the hardest or highest-stakes work, `claude-sonnet-5-5` (medium) for routine work, `haiku` (low) for mechanical/docs. State which and why. `paradev ws create` lists the accepted `--model` values in its error when given an unsupported one (e.g. `claude-haiku-5-5` is rejected; use `haiku`).
3. Run:
   ```
   paradev ws create --local --project 0adeda04-6dd9-4907-a1cf-914107f565d8 --name <slug> --branch <slug> \
     --agent claude --model <model-id> --effort <effort> --prompt "<goal, files, acceptance criteria, open a PR don't merge, read .claude/ACCOUNTS.md>"
   ```
4. Track: `paradev snapshot --local`, `paradev terminals read --local --workspace <id> --terminal <id>`.
5. Review the diff, then tell the user. As soon as the PR is merged or closed (or the task is dropped), check the worktree has nothing uncommitted or unpushed, then remove the worker: `paradev workspaces archive <ws-id> --local`. Never leave a finished worker open.
