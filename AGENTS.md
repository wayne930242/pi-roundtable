# Agent notes

Release steps live in `.github/PACKAGE-RELEASES.md`; read it before bumping versions or pushing a tag.
Never edit a `CHANGELOG.md` for a change that is not yet released: add `changes/unreleased/<branch>.md` (format in `changes/README.md`; `type: none` when no user sees the change). A pull request that changes shipped source without one fails CI. `bun scripts/release.ts <version>` assembles the fragments and moves every version and range; it commits, tags and pushes nothing.
A new migration needs its id recorded: `bun scripts/migration-ids.ts --record` (the baseline test fails until then, and refuses a renamed or removed id).

## Layout

- `src/core` holds no source file of its own; a new file goes into its layer's directory. `kernel/` imports nothing else of the core, the area directories (`agents/`, `routing/`, `identity/`, `modules/*`, ...) build on it, `plugin-api/` is what a plugin is written against, and `host/` assembles the host: only `host/` and `testing/` import it. `scripts/boundaries.ts` checks these directions, and that no two core directories import each other at run time; break a new cycle by moving the shared name down a layer.
- `src/core/agents`, `routing`, and `threads` are the team's and work for any channel type: they name no Discord (`discordKey`, `"discord"`, `guild`). `scripts/discord-names.baseline.json` records the mentions still there, each file at its count; a count may only go down, so put a new place behind the surface contract rather than raise one, and lower or remove the entry when a file shrinks (`bun scripts/boundaries.ts --discord-names` prints the current list).
- No TypeScript file under `src`, `packages`, `scripts`, or `examples` passes 500 lines (700 for a test). `scripts/file-size.baseline.json` records the files already over, each at its count; a count may only go down, so split a file rather than raise it, and lower or remove its entry when it shrinks (`bun scripts/file-size.ts` prints the current list).

## Tests

- `servicePair` in `pi-roundtable/testing` wraps a service in a Proxy, so a class with `#private` fields (for example `PgScheduleStore`) throws "Cannot access invalid private field" through it. Pass bound methods or a closure-based object.
- A database test must not leave a host-migrated table dropped: the shared migration ledger makes later `testHost` boots skip recreating it.
- A `bun test` run starts its own throwaway PostgreSQL (`scripts/test-preload.ts`, wired by `bunfig.toml` at the root and in each package with database tests), so database suites run locally without `ROUNDTABLE_TEST_DATABASE_URL`; it needs `initdb` and `postgres` on PATH or in `PG_BIN`, and costs about 2 s per run. A new package with a database test needs the same `bunfig.toml` (`scripts/test-preload.test.ts` checks). Set `ROUNDTABLE_TEST_DATABASE_URL` to your own server for a faster loop; CI does.
- A run has one temporary directory of its own (`scripts/test-temp.ts`): `tmpdir()` in a test is inside it, and it is removed when the run ends, so a test need not clean up there. Every package's `bunfig.toml` preloads it.
- A run killed with SIGKILL leaves its server and temp directory behind; `bun scripts/test-db-sweep.ts` stops and removes them.
- A gate script that runs several checks ends with an explicit `GATE-OK` or `GATE-FAILED` line. Printing only the tail once hid a lint failure that was then pushed.
- Test a new plugin with `testPlugin()` from `pi-roundtable/testing` (no PostgreSQL needed), not by calling `plugin.setup` directly: only the host's checks refuse a plugin whose setup returns no part ("adds nothing"). A helper that only keeps the `PluginContext` contributes something too, for example a service.
- Before changing a user-facing message, search the tests for each identifier the old text named, not only for its prose. When a built-in plugin's preflight changes, run `src/core/host/*.test.ts`, the tests that build a host.

## Before handing over

- Run `bun scripts/scan-public.ts .` with the other checks: the repository is public, so code, tests, comments and docs name neither its owner nor the hosts that use it. Report done only when CI is green on the pushed head.
- Work in a checkout outside hidden directories: below one, biome skips the `web/**` override of `packages/web/biome.json`, so lint passes locally and fails in CI.
