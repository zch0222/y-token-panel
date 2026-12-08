<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Verification

- `npm run lint`, `npm run typecheck`, `npm run build`
- `npm test` runs Vitest over `src/**/*.test.ts` and `cloud/**/*.test.ts` (cloud tests use in-memory PGlite).
- Remote cloud service: `npm run cloud:dev` (PGlite, port 4100) or `npm run cloud:start` with `CLOUD_DATABASE_URL=postgres://…`.
- Known pre-existing Windows-only failures (unrelated to cloud sync): `harness-paths.test.ts`, `stepcode.test.ts` path expectations and `qoder-state.test.ts` fixture lookup.
