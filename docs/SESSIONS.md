# Session prompts (run in order; start the next only when "Done when" passes)

## 2. Core model
Session 2. SPEC 4. Set up the monorepo and CI. Build packages/core: tokens, gaps,
clips, time mapping, Transcriber interface and a scribe_v3 adapter tested against an
invented response based on the current API docs. Give me a script to run it for real.
Done when: tests cover cuts, reorder, reuse and round-trip time mapping.

## 3. Caption logic
Session 3. SPEC 5. Derived captions, auto breaks, split, merge, text edits, undo/redo.
Done when: property tests show split/merge restores state exactly.

## 4. Upload and media
Session 4. SPEC 7, 8, 12. Sign-in, projects, row-level security, signed uploads,
queue, sandboxed FFmpeg worker (proxy, audio, waveform). Recommend a worker host.
Give me setup steps and a staging deploy via GitHub Actions.
Done when: on staging a phone clip plays and a second user cannot reach it.

## 5. Transcript
Session 5. Transcription job, store raw output, script panel, text editing, autosave.
Done when: clicking a word jumps to it and edits survive reload.

## 6. Preview and captions
Session 6. Player with audio master clock, packages/renderer, split and merge keys.
Done when: a split caption starts on the chosen word (I check Chrome and Safari).

## 7. Templates
Session 7. Template schema, three templates, fonts, case, punctuation, safe zones.
Done when: switching templates and back keeps breaks and transcript.

## 8. Export
Session 8. FFmpeg render job, shared caption layer, 1080x1920, SRT, VTT, retry.
Done when: a golden-frame test matches preview.

## 9. Script cuts
Session 9. SPEC 6. Delete, restore, padding, crossfades, gapless preview, export.
Done when: no surviving word is trimmed and I hear no clicks on five clips.

## 10. Cleanup
Session 10. Filler and silence removal with review, held gaps, loudness, denoise.
Done when: a rough clip comes out clean and every removal restores.

## 11. First release
Session 11. Error states, deletion, cost logging, end-to-end test, security review
against SPEC 12, production deploy workflow.
Requires: Session 1 results. Done when: end-to-end passes in production.
Then five creators use it; write problems in docs/FEEDBACK.md.

## 12. Timeline
Session 12. Fix blocking feedback, then trim, split, ripple, reorder, snapping.
Done when: captions stay locked after every operation.

## 12b. Layout
Session 12b. SPEC 13.1, docs/design/README.md, target pages 1 and 3 of the PDF. Move the
editor into the three-column layout (script | preview | inspector, timeline below,
preview always visible). Define the colour, type and spacing tokens first, dark theme,
lime accent, plus a light theme from the same tokens (system default and a switch).
Script, Timeline and Split views, timeline zoom and Fit, preview speed buttons. Only panels for
features that exist; no stubs. Run before 13 so music and reframe are built into it.
Done when: every existing feature works from the new layout, all existing tests pass,
keyboard shortcuts are unchanged, text contrast tests pass in both themes, and I check it at
1280 and 1440 px wide.

## 13. Music and templates
Session 13. Music upload, ducking from word times, five more templates.
Done when: all eight pass golden-frame tests.

## 14. Reframe
Session 14. Speaker tracking to 9:16, editable keyframes (add to data model).
Done when: faces stay framed without jitter on my clips.

## 15. One-click draft
Session 15. Chain the pipeline, hook suggestion with accept/reject, run SPEC 11.
Done when: raw footage opens as a reviewable, reversible draft.

## 16. Safe zones and checks
Session 16. SPEC 13.2, 13.3. Needs Session 14 (face position). Safe-zone overlay for Reels,
TikTok, Shorts and the 4:5 grid from one dated table; captions keep out of it. Hook
checklist, sound panel (loudness and peak as exported), pacing, pre-flight list, scopes
(waveform and histogram of the frame). No scores.
The caption box can be moved and resized on the preview (style override) and stays inside the zones.
Done when: each check fails on a synthetic video made to fail it, and the overlay equals the table.

## 17. Other ratios
Session 17. SPEC 13.4. 4:5 and 1:1 export from the same project, captions laid out again,
reframe keyframes per ratio.
Done when: a golden frame per ratio matches the preview.

## 18. Script lines
Session 18. SPEC 13.5. Section labels (suggested, editable), thumbnails, reorder from
the script. Propose Clip.label first.
Done when: reordering lines keeps captions locked (the Session 12 property test, extended).

## 18b. Paste a transcript
Session 18b. SPEC 13.5. Paste a transcript or SRT: fix spelling by aligning to the transcribed
words (review list, one undo step), or build estimated word times from SRT cues when there
is no transcription. Invented fixtures only.
Done when: aligned words never change time, SRT fixtures round-trip, and Undo restores exactly.

## 19. Beats
Session 19. SPEC 13.6. Needs Session 13. Beat detection, snap to beats, beat sync %,
Nudge to beat, Auto-cut to beat as reviewable suggestions, Loop beat. Give me a script to compare
detected beats with my hand labels, as in Session 1.
Done when: nudging never moves a cut into a word, and the sync % property test passes.

## 20. Effects
Session 20. SPEC 13.7. Punch-in, shake, glow flash, whip-pan; one function of time for
preview and export. Pacing advice (long single framing) as a labelled rule with a fix.
Highlight keywords and Pop on stress (marked words, rule-based suggestions to review).
Done when: golden frames match, preview vs export, for every effect.

## 21. B-roll
Session 21. SPEC 13.8. Picture lane anchored to words, Swap clip. Propose Project.overlays.
Done when: cuts, reorders and splits move B-roll with its words and captions stay locked.

## 22. Speed
Session 22. SPEC 13.8. Clip speed 0.5x to 2x, then ramps; pitch kept; speed in the time map.
Done when: the Session 12 property test passes with random speeds.

## 23. Sound effects
Session 23. SPEC 13.9. SFX lane, riser and hit placed on beats or cuts, licence recorded per
sound, mixed before loudness.
Done when: exported loudness is still -14 LUFS and each sound sits on its beat.

## 24. Hook lab
Session 24. SPEC 13.10, target page 3. Needs 19 to 21 and 23. Three openings built from my
lines and footage, each a derived project with its own checklist; Preview, Use, Export all three.
Done when: Use this opening is one undo step and the original comes back exactly.

## 25. Command bar
Session 25. SPEC 13.11. Behind a Planner interface; mock the model in tests. Operations from
a fixed list with a schema; review, then one undo step; cost logged per command. Give me
a script that runs 20 sample commands against at least two providers and reports accuracy,
cost and data terms; I pick the provider from that.
Done when: 20 sample commands map to the right operations with the mocked model, and bad output is refused.

## 26. Cover and publish (TikTok)
Session 26. SPEC 13.12, 12, target page 4. TikTok only. Cover picker and title, caption and
hashtags, pre-flight, save to device, then TikTok draft upload, then Direct Post with
TikTok's required posting screen, then scheduling as a delayed job. Mocked TikTok API, plus
a script I run against my own private test account. At the start, give me the list of
things I must do first: register the app, add the Content Posting API, public site with
terms and privacy pages, demo video, and the audit question in SPEC 13.12.
Done when: a post is created once under repeated retries, failures show and retry, and
the screen has every item TikTok requires.

## 26b. Reels and Shorts
Session 26b. SPEC 13.12. The same screen for Instagram Reels and YouTube Shorts. Check each
platform's current rules first and tell me which approvals to apply for.
Done when: as Session 26, for each platform.

## 27. Brand
Session 27. SPEC 13.13. Logo, colours, fonts, end card as template overrides.
Done when: one brand applies to all eight templates and the end card is added to the export.

## 28. Phone layout
Session 28. SPEC 13.14, target page 2. Same operations on a phone screen.
Done when: Playwright phone-viewport tests pass for open, cut, caption, trim and export, and I try it on my phone.

## 29. Scores and predictions
Session 29. SPEC 13.15. Only when real analytics exist. Until then build nothing that
shows a made-up number; at most the labelled checklist score. Collect analytics with
consent first, then test against a baseline on held-out videos.
Done when: the test beats the baseline and the screen shows its basis and sample size.

## 1. Timing test (any time before 11, own branch)
Session 1. SPEC 9. Write scripts I run locally to compare scribe_v3 with at least two
others against Audacity label exports in clips/. Report by language.

## Continue
Continue the unfinished session in docs/PROGRESS.md.
