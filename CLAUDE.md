# Rules for every session
Read, in order: this file, docs/PROGRESS.md, docs/SPEC.md, and your prompt.
For any screen, also docs/design/README.md and the target page it names.

- Build only the current session. SPEC sections 2 and 3 set the limits.
- Stack: TypeScript strict, pnpm monorepo, Next.js, Cloudflare Workers via OpenNext,
  R2, Queues, Supabase, Vitest, Playwright, GitHub Actions.
- Database changes are .sql files in supabase/migrations. The owner runs them.
- The repo is public: no secrets, clips or real transcripts. Test fixtures are invented.
- Start by installing and running existing tests. Fix failures first.
- Show a short plan and wait for OK before writing code.
- You may not reach external services (ElevenLabs, Cloudflare, Supabase) from chat.
  Never pretend you did. Write mocks, plus a script or CI job the owner can run.
- Never call something done unless you ran it.
- The chat can be cut off. At each working checkpoint, update docs/PROGRESS.md and
  produce a zip of the whole project (no node_modules, .git, build output or secrets).
- End by presenting that zip and listing: what was verified, what was not,
  deleted files, and "Your checks".
