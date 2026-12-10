# AI usage log

This file records where AI assistance was used while building Workloom. Entries describe real tool behavior and corrections, not fabricated achievements.

| Date | Task | AI contribution | Mistake or limitation | Fix |
|---|---|---|---|---|
| 2026-12-11 | Initial server scripts | Added npm scripts and updated the lockfile | The original package had a placeholder test script | Added `dev`, `build`, `start`, and `test` scripts |
| 2026-12-11 | React Stage 4 scaffold | Added Vite React app, Dexie queue, API types, board UI, and service worker | Initial TypeScript build output included test files under `server/dist`, so Vitest discovered compiled test copies | Limited TypeScript build to `server/src` and configured Vitest to include source test files only |
| 2026-12-11 | Stage 5 features | Added activity, undo, notification, search, and filter routes/UI | No known implementation failure in this session; the work was integrated with existing test helpers | Verified through focused API tests and client compilation |
| 2026-12-11 | Stage 6 submission files | Added load-test script and final evaluation/demo documents | The load test was not run against a deployed instance in this environment; only the script syntax and application builds were verified | Start the server and run `npm --prefix server run load-test` to record real metrics |