# Extra e2e suites

Each `*.mjs` file here exports `name` (the `--only=` key), `default` (an async
suite function) and optionally `needsAuth` (default `true`). `scripts/e2e.mjs`
loads them after its own suites, so adding a suite never touches that file.
Import fixtures and assertions from `../lib/e2e-helpers.mjs`.
