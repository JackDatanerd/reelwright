# Acceptance tests (SPEC 11), run in Session 15

"Run" means: the test named here was executed in the Session 15 sandbox and passed. Nothing below was run against real
footage, real services or a real database; where that matters the last column says so. Tests 10 to 14 are for later
sessions (SPEC 11, "Proposed for section 13") and have nothing to run yet.

| # | Target (SPEC 11) | What proves it | Run in Session 15 | What it does NOT show |
|---|---|---|---|---|
| 1 | 90% of English word starts within 100 ms of hand labels | `pnpm --filter @reelwright/core timing` (steps at the top of `packages/core/scripts/timing-test.ts`). Needs your labelled clips and API keys. | NOT RUN | Everything. This is the one that decides whether the transcriber works on your voice. |
| 2 | Captions within one frame of stored times | `apps/media-worker/test/export.test.ts` ("captions follow the picture across a cut and a clip change", "after many cuts a caption still changes on the exact frame") with real FFmpeg; `packages/core/test/timeline.test.ts` property "captions stay locked"; `captionSyncProblems` is asserted in the new hook tests | Run, pass | Stored times are the transcriber's; this proves the caption layer adds no drift, not that the times are right (see 1). |
| 3 | Split/merge restores state | `packages/core/test/caption-props.test.ts` "property: split and merge restore state exactly" | Run, pass | |
| 4 | Template changes keep user breaks | `packages/templates/test/switching.test.ts`; browser: `e2e/split-caption.spec.ts` (real Chromium) | Run, pass | Eight templates were tested for contrast and difference, not read by a person. |
| 5 | Cuts never trim a surviving word or click; undo restores | `packages/core/test/padding.test.ts` properties; `apps/media-worker/test/clicks.test.ts` (real FFmpeg, tone detector); NEW Session 15: `draft.test.ts` property "no surviving word is trimmed" (80 random projects, with cuts, shortened pauses and framing) and `hook.test.ts` property "loses no word" (80 random projects) | Run, pass | Clicks were measured on tones, not heard on speech (open since Session 9). |
| 6 | Reused lines cut independently | `packages/core/test/clips.test.ts` "reuses a line as an independent clip with its own cuts"; `cleanup.test.ts` "each copy of a reused line is shortened on its own" | Run, pass | |
| 7 | Held gaps survive | `packages/core/test/cleanup.test.ts` "skips a held pause"; NEW: `draft.test.ts` property keeps every held pause (259 held pauses exercised across the random runs); `hook.test.ts` keeps every shortened pause shortened after a hook is moved | Run, pass | |
| 8 | Preview matches export | `packages/renderer/test/browser-match.test.ts` (real Chromium, 9 tests; skipped in earlier sessions because the sandbox Chromium was the wrong version, run now with `RW_CHROMIUM`); export golden frames in `apps/media-worker/test/export.test.ts` | Run, pass | The browser-match tests compare against the same renderer in Chromium; Safari was never checked. Music and framing preview are approximations by design (see Sessions 13 and 14). |
| 9 | No cross-user access | `packages/db-tests/test/rls.test.ts` (PGlite: the real migrations, row-level security as Postgres enforces it) | Run, pass (34 tests) | NOT the hosted Supabase project: the policies in your staging database are not tested from here. Run the Session 4 two-user check on staging. |

## New in Session 15 (the draft)
The draft is "raw footage opens as a reviewable, reversible draft". What was checked:
- Reviewable: the card lists what changed (counts, time taken out, framing) and the reason a step was skipped; the opening line is
  offered with its reason and never with a score (`draft-ui.test.tsx`, `e2e/draft.spec.ts` which also checks the card shows no
  number with % or /100).
- Reversible: one "Undo draft" returns the plain transcript (`draft-ui.test.tsx`; real Chromium in `e2e/draft.spec.ts`);
  accepting an opening line is one undo step that leaves the clean-up in place; every shortened pause stays shortened.
- Safe to repeat: a second draft over the same clip changes nothing; framing you set yourself is kept; an existing transcript is
  never transcribed again (`draft.test.ts`, `draft-lib.test.ts`, request count in `e2e/draft.spec.ts`).
