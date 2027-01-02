# Sound and effects (audit of Section 12, round 4)

No migration. Redeploy the API Worker (it builds the export plan and accepts the command bar's new effect), then the
web app. No media-worker change.

Fixed:
- Nudge and auto-cut to beat needed an exact millisecond, which slowed footage often cannot play: half of all beats were
  refused at 50% speed. A cut may now land 1 ms off.
- The refusal could quote room to move that was not usable, or blame a word when something else stopped it.
- A sound on a cut was lost, or moved to another cut, when a pause-only line came to follow straight on, or a line with
  no words and several cuts was edited around. `anchors.ts` named cuts by its own calculation; it now reads the same
  walk over the timeline as `cutsOf` (`pieceNames`).
- Splitting a silent line could shorten its B-roll.
- Half of a split line with every word cut still played a few frames (`timemap.ts`, Section 9).

Added:
- Command bar: zoom pulse on the beat (`pulse`). On a track with no steady beat, effects follow its hits and say so;
  with neither, the command is refused.
- "Put on every cut" past 100 sounds fills what room there is and says how many marks have none.

Known limit: a cut with under 50 ms of sound beside it has no name, so it cannot hold a sound.

Run here: typecheck and unit tests, and random-edit checks of the above. NOT checked in a browser or by a real export.

# Caption timing, saved styles and uploaded fonts (caption editor, stage 2c) — SPEC 13.21

- Caption timing: drag a caption's edges, or a title, on the desktop timeline; the "Caption timing" panel nudges by
  0.1 s on any screen. Stored on the word a caption starts or ends with (`Token.inShift` / `outShift`).
- Saved styles: a caption look saved by name, usable in every project (`caption_presets`, 50 each).
- Uploaded fonts: .ttf/.otf up to 5 MB, 20 each (`user_fonts`, R2 `u/<user>/fonts/<id>/font`). Used by captions and
  titles; drawn at one weight. The export is refused if the font was removed.

**Run `supabase/migrations/20270122000100_presets_and_fonts.sql` BEFORE deploying.** Deploy the media worker, API
Worker and web app together.

Limits: the font check is a shape check, not a sanitiser (the browser sanitises for the preview; the export parses the
file inside its own container). Letters an uploaded font lacks are not warned about. The brand panel's font and the end
card still offer built-in fonts only. Font files do not count against the storage allowance (at most 100 MB a person).

NOT verified: the migration on a real Supabase, a real Cloudflare upload and export with a font, Safari.

# Timeline and cuts (audit of Section 9, round 5)

Fixed:
- Splitting after a nudged cut froze the crop over the nudged stretch: the framing path now runs as far as each half plays.
- A split could drop a sound on a cut in a pause that went to the other line.
- Join refused ("framed differently") when a nudge ran into a held pause: it now compares what the timeline plays.
- A split could open holes in B-roll. It now picks the meeting point that loses least, and a piece can cover the quiet
  just before or after a line by hanging on the token across the split (no new fields; older code hides those pieces).
- Join refused a fresh split when hidden B-roll sat on cut words between the two pieces.
- The split button offered spots it then refused, at a pause marked shortened that had lost nothing.
- Pieces under 10 ms between two cuts are no longer played or exported.

No migration. Deploy the API Worker and web app together.

Known limits, found by random splits (5 in 11,475): a boundary between two B-roll pieces can move by about a frame, and
split then join can leave B-roll about a frame out. With cuts on a line, a few split spots at its edges are still refused.

Audits of Section 9 are frozen after this round (five rounds).

# On-screen titles and single-word styling (caption editor, stage 2b) — SPEC 13.20

Captions tab: a "Titles" panel (hook titles and free text, each with its own time, look and place) and a "Picked
words" panel (colour, highlight, size, bold, italic, underline on chosen words).

- `packages/core/src/titles.ts`, `word-look.ts`. `Project.titles` and the per-clip timelines; `Token.look`.
- One renderer for preview and export (`drawTitles`, `RenderWord.look`). The export plan carries `titles`.
- No migration. Deploy the media worker, API Worker and web app together.

Limits: 20 titles, 200 characters each. A title sits at a time in the finished video, so later cuts do not move it.
Opening a moment removes the titles of the timeline it replaces. Per-line styling is done by picking all its words.

Not built yet: saved style presets, your own font uploads, dragging titles or caption times on the timeline.

NOT verified: a real export on Cloudflare, Safari, dragging on the picture (titles are placed with controls).

# Saved clips (repurposing, stage 4) — SPEC 13.19

Moments can be saved as clips ("Save as clip", "Save all as clips"). A "Saved clips" list edits, renames, removes and
exports them, one or all.

- `packages/core/src/saved.ts`. `Project.saved` holds the stored timelines; the project's own `sequence`, `overlays`,
  `sfx` and `publish` are the one on screen, so editing code is unchanged.
- API: `POST /api/projects/:id/exports` takes `clip`. The export is marked `clip:<id>`. A file used by any stored
  clip cannot be deleted.
- New migration `20270120000100_saved_clips.sql` (run before deploying).

Limits: 30 clips. "Export all" runs in the open page. The Hook lab does not export openings while a clip is on the
timeline (press Use, then export the clip). Cuts made in the whole video after a clip was saved do not reach the clip.
Words removed or respelled do.

NOT verified: a real render of a saved clip end to end on Cloudflare, the migration on real Supabase, a long project
with many clips.

# Moment finding (repurposing, stage 3) — SPEC 13.18

A "Find moments" panel in the Script column: length (15-45 s, 30-90 s, 1-3 min), an optional "what are you looking
for", up to 12 suggestions with title, hook and reason, preview, start/end moved a line at a time, "Open as clip",
"Back to the whole video", and picking your own start and end from a transcript search.

- `packages/core/src/moments.ts`: transcript lines, prompt, reply checking, `openMoment`.
- API: `POST`/`GET /api/projects/:id/moments`. 20 searches a person a day, logged in `command_log` like commands.
- New migration `20270119000100_moments.sql`. Optional setting `MOMENTS_MODEL` (GitHub variable
  `STAGING_MOMENTS_MODEL`); without it the command bar's model is used. `claude-sonnet-5-6` added to the price list
  (read from the provider's pricing page on 2027-01-01).

Verified here: core, media, workers, database (PGlite), web and the browser tests against the fake backend.

NOT verified: any real model's choice of moments (every test uses a made-up reply), so quality is unknown; a real
hour-long transcript through a real provider; how long that takes on Cloudflare; the migration on real Supabase.

Limits: one moment on the timeline at a time. Opening one replaces the timeline, including lines from other videos,
B-roll and sound effects tied to cuts (Undo brings them back). Cuts made outside the moment are not carried to the
next one opened.

Your checks: run the migration; set `STAGING_MOMENTS_MODEL`; deploy; on a real recording, search, open one, reframe,
export. Judge the suggestions against what you would have picked yourself.

# Staging check brought up to date

No migration, no app code. Only `apps/workers/scripts/e2e-staging.ts` changed.

A staging run passed 31 of 33 checks. Both failures were the check expecting behaviour the app had changed on purpose:
- The same save sent twice now succeeds (API hardening). The check now expects 200 for that, and 409 for a different
  document written from the same starting point.
- Downloads are now named after the project (storage audit). The check now expects `e2e.mp4`, `.srt` and `.vtt`.

Verified here: workers typecheck; the three saves against the API with a fake database.

NOT verified: the script against real staging. The SRT and VTT downloads were not reached in that run.

Your checks: push to staging; the end-to-end step should report 33/33.

# Long recordings (repurposing, stage 3)

No migration. Redeploy the API Worker (with its container class), the media worker image and the web app, together.

Changed limits (`packages/media/src/limits.ts`): video length 10 min -> 2 hours; upload 2 GB -> 5 GB; storage per user
5 GB -> 20 GB; transcription per user per day 120 -> 240 min (ElevenLabs bills by the minute: check this is what you want);
lost paid calls per day 60 -> 120 min; one job attempt 45 min -> 4 hours. Export stays capped at 15 minutes.

Built:
- Processing timeouts grow with the length of the file.
- The sound sent for transcription is encoded lower for long files, so it stays under the 40 MB the Worker can hold.
- Face finding on a recording over 10 minutes searches only the parts the timeline uses (at most 20 minutes at once),
  and Auto-reframe plans each part on its own.

Verified here: unit tests; a real 65-minute file (tiny picture) through processing and face finding over parts. Measured
on 2 cores: a 1080p file processes at about 4.6x real time (synthetic footage).

NOT verified: Cloudflare (container disk and run time, streaming a multi-GB original through the storage gate, queue
redelivery over hours), ElevenLabs on an hour-long file, a real 1080p or 4K hour, editor speed with a transcript of
10,000+ words, upload of several GB from a browser.

Your checks on staging: upload a real hour-long recording, transcribe it, check the editor stays usable, trim to one
section, Auto-reframe it and export.

# Caption editor, stage 2a: full style controls and many fonts (repurposing)

No migration. Redeploy the media worker (new fonts in its image), the API Worker and the web app, together.

Built:
- Any template can be changed: font (56 families, all OFL), thickness, size, italic, underline, letter and line spacing,
  alignment, rotation, text / spoken word / marked word / outline colours, outline width, shadow and glow, background box
  (colour, opacity, padding, corners), spoken-word style, entrance animation (adds slide, zoom, word by word). Saved in
  `captionStyle.custom`; it wins over the brand kit; "Reset to the template" removes it.
- Fixed: a spoken-word colour equal to the text colour hid the word being spoken.
- Fixed: right-to-left captions drew their words in reverse order, and Arabic and Hebrew had no bundled font.
- Each font weight has its own canvas name ("RW Inter 600"): the export canvas does not pick by weight otherwise.

Verified here: tests of templates, renderer (including preview-versus-export pixel comparison in real Chromium), core,
media, web and workers; a rendered sample sheet looked at by eye.

NOT verified: the controls in a running browser (component tests only); Safari (letter spacing on canvas depends on the
browser); Cloudflare. Italic is a computed lean, not a font's true italic. No independent review ran.

Your checks: open a project, try each control, export, and compare the video with the preview.

Not built yet (asked for): styling single words or single captions, free text and hook titles on screen, uploading your
own font, saved style presets, editing caption timing by dragging; videos over 10 minutes; finding and ranking moments.

# Reframe follows who is talking (repurposing, stage 1)

No migration. Redeploy the media worker (its image gains the model and `onnxruntime-node`), the API Worker (transcription
asks for voices) and the web app, together: the older web app refuses crop keys that carry a zoom.

Built:
- Transcription asks the provider to tell voices apart; each word keeps its `speaker`.
- Face finding scores every face with LR-ASD (MIT, `apps/media-worker/models`), and also searches tiles of the picture
  for faces too small to see whole.
- Auto-reframe shows the person talking, zoomed enough to leave the others out, cuts between people, ignores short
  interjections, and shows the whole picture when it cannot tell or there is no face.
- Under the framing controls: pick who is on screen from the playhead to the next cut.

Verified here: unit tests; real FFmpeg render of zoomed cuts; the real pipeline on one 20 s public clip of several people
at a table. Against TalkNet's published output for that clip (a second model, not human labels): 61 moments with a
talker, 51 on the talker, 10 whole picture, 0 on someone else.

NOT verified: any real meeting recording, grid of many tiles, screen share, or accent/language mix; ElevenLabs voice
labels (no calls from here); the container on Cloudflare; the screen itself in a browser; time on long videos (about
1.2x the video's length for four faces on 2 cores). No independent review ran (usage limit).

Your checks on staging: transcribe again (older transcripts have no voices); "Find faces again" (older face tracks have
no speaking scores); auto-reframe a real call; export it and compare with the preview.

Not built yet (asked for): full caption editor, videos over 10 minutes, finding and ranking moments, many clips per
project. Picked faces are not remembered per voice.

# Background jobs (audit of Section 4, round 5, the last)

No migration. Redeploy the API Worker (with its container class). No web or media-worker change.

Fixed:
- A container that died between two deliveries was started again from the beginning, counting no attempt, until the
  45-minute limit (`timeout`, allowance not returned). The object now stores which attempt it handed over: finding
  that one's container gone is a failed attempt, as dying mid-call is.
- A database failure after the container had answered redid the whole job, render or face search. The answer (good or
  bad) now goes with the next message, as after a storage failure.
- Any refusal from the container server (409, 500, 400, 404) was `ffmpeg_failed`. It is now `unavailable` (refunded).
- The count of calls lost in a row was held in memory and restarted with the object. It is stored.

Known limits: if the database stays down past the queue's own retries, the sweeper still redoes the work. A write the
database always refuses is tried about every 15 seconds until the attempt's time is up.

Run here: typecheck and unit tests. NOT checked against real Cloudflare. On staging: stop a container during a long
export and check that the export counts one attempt and renders again.

# Paid AI calls (audit of Section 5, round 5)

No migration. Redeploy the API Worker, then the web app.

Fixed:
- A cut made by the command bar left the pauses between the cut words. It now cuts what the script would.
- A line with every word cut (by command or in the script) still played its pauses. It now plays nothing, stays in the
  script and comes back whole. Automatic clean-up is unchanged: it keeps one short pause (Section 11, round 2).
- Anthropic's out-of-credit and spend-limit refusals were reported as a set-up fault or "try again".
- Gemini RECITATION and SPII stops were reported as no answer instead of a refusal.
- Moving a line and copying another in one command could leave the moved line off the position asked for.
- Whip on the first line now says it will not show there.

Added: the transcription timing test (SESSIONS.md 1), `pnpm --filter @reelwright/core timing`.

Not verified: any call to a live service. The timing test ran only against stand-in replies. The two Anthropic
400 messages are matched by their wording, which Anthropic's error page may not promise.

# Saved documents (audit of Section 8, round 4)

No migration. Deploy the API before the web app (new: GET /document/set-aside and /set-aside/files). They read the
set-aside columns, so 20270109000100 and 20270112000100 must be applied; if they are not, the editor simply shows nothing.

Fixed:
- Repair dropped cuts, shortened pauses, B-roll, sound effects and left-out videos without saying so when the list was
  not a list, or named nothing in the file. Each is now reported before the person chooses Repair.
- A line label with an unstorable character between two spaces read back differently after a save.
- Two changes that cancel out (command bar) made an Undo step that did nothing, and said "Applied 2 changes".

Added:
- The files set aside by a restore or repair can be downloaded, and the earlier copy put back as one edit (Undo works).
- Repair works field by field: a word's or a line's other settings, the other post fields and the other brand values stay.
- Repair of a long video is much faster (each line is checked against one shared word index: clipProblems).
- Rule written in document.ts: a limit that gets WIDER needs a new schema version.

Changed, TELL ME IF NOT WANTED:
- A title or caption that is too long is now cut to the limit and reported, instead of all the post text being left out.
- An end card time out of range is moved to the nearest allowed time, and an over-long end card line is cut.

Run here: typecheck and the unit tests of every package; 6,000 damaged files repaired by the old and new code kept the
same words and lines.
Not verified: the database contract test (needs a real Supabase), and the new panel in a real browser.

# Sound and effects (audit of Section 12, round 3)

No migration. Redeploy the API Worker with the media-worker image, then the web app, in one go: documents may now hold
`fx.punchOn` and `overlays[].pauses`, which older code refuses to open.

Fixed:
- Auto-cut could suggest nothing although one move helps, and (since the Section 9 round 4 change to nudging) its
  preview could promise a cut position that did not happen.
- "Loop 4 beats" ran across the first marked bar, and did not count again when a repeating track started over. "A bar
  starts here" follows the same count.
- A whip-pan jumped on a line too short for the whip in and the whip out.
- Joining spread B-roll over a line with no words left, or took it off the first line's closing pause; splitting at a
  closing pause lost the short quiet before it.
- Splitting a line with B-roll up to its closing pause could crash, or make a project that does not load.
- "Use this line again" on a silent line did not copy the sound on its cut.
(Sounds lost after cutting or restoring words were already fixed by Section 9 round 4; checked, not changed.)

Added (SPEC 13.7): "Zoom pulse", a punch-in that fires on the music's beats or hits. The whole-clip "Punch in" stays.
Choosing one takes the other off. Whip-pan is still a per-clip switch.

Known limits: joining can still add about 0.2 s of B-roll at the old line edge in rare cases (2 of 3,000 random edit
runs). A zoom pulse on every beat of a long clip renders slowly: 529 pulses over 3 minutes took 152 s in FFmpeg at
270x480 (shake on the same stretch took 87 s).

Not verified: a real browser, real footage, a full export job with a zoom pulse, Supabase, Cloudflare.

# Web saving and data (audit of Section 15, round 4)

No migration. Deploy the web app.

Fixed: signing out or deleting the account did not stick when another tab had unsaved edits (it wrote its browser copy
back); a 403 or similar from a firewall or proxy stopped autosave for good; a long cover title could be split inside an
emoji or between a letter and its vowel sign; large browser copies stayed unreachable until reload once the browser
dropped its database.

Changed, TELL ME IF NOT WANTED: "Before you post" now checks late cuts; a copy that could only be restored in part stays
in the browser until it is discarded, so it is offered again next time.

Run here: type checks of every package, web and renderer unit tests, web build.

Not verified: browser tests, any live service, a real iPhone.

This was round 4 of Section 15. Round 5 is the last before the section is frozen.

# Background jobs (audit of Section 4, round 4)

Run `20270116000100_background_jobs_round4.sql` FIRST, then deploy the API Worker and the web app. No media-worker change.

Fixed:
- A failed call to a working container (a deploy, a network drop) counted as a failed attempt; on the last one it stopped
  the container and failed the job. Follow-ups and last attempts now ask again, within the attempt's time.
- A container that could not be reached again was destroyed with its work. It is now left while it is running, and
  given up on after 5 failed calls in a row (`unavailable`, a counted attempt).
- A storage blip after the work was done redid it, failed it (`interrupted`) or left a clip to end as `timeout`. The
  answer now goes with the next message and only storage is asked again.
- No container to be had was reported as `ffmpeg_failed` ("your video may use a format we cannot render"). New code
  `unavailable`, retryable and refunded. It also closes a lost refund when a job could only be closed later.

Added: work waiting for a container is served oldest first (`waiting_since`), passing over an owner who is at their
limit and work that has stopped asking.

Changed, TELL ME IF NOT WANTED: a container that cannot be reached on the last attempt takes up to 45 minutes to be
reported, not seconds.

Known limits: a face search, clip or export waiting only for storage to answer still holds its container place; an
outage longer than the queue's retries, of the database, loses the kept answer and the work is done again; an asked-for
place is held for up to 3 minutes after a waiting job stops asking.

Not verified: real Cloudflare Containers (what `running` says just after a container dies), real R2, real Supabase.

Your checks: deploy the Worker while a long export is rendering; it should finish. Start more exports than the limit and
see them start in the order you asked.

# Export rendering (audit of Section 7, round 3)

No migration. Redeploy the media-worker image (the media package and the media worker changed).

Fixed: mono music and mono sound effects were 3 dB quieter than their file, in the export and in the preview copy.

Added: with loudness off, a mix with music or effects that would peak over -1.5 dB is held under it by the limiter. A clip
with nothing added is left as recorded.

Changed, TELL ME IF NOT WANTED: exports with mono music or effects are now 3 dB louder in those parts than before. The
preview does not limit. Mono sounds uploaded earlier keep their quieter preview copy (upload them again), so their export
is 3 dB louder than their preview. The music level tests folded stereo to mono, which adds 3 dB and hid this: they now
read one channel, with the same expected values.

Not verified: the built image (tests ran on FFmpeg 6.1); real recordings.

Your checks: upload a one-channel music file, export, and compare its level with the preview.

# Paid AI calls (audit of Section 5, round 4)

No migration. Deploy the API Worker and the web app.

Fixed: "start with X, then split it / add a sound" went wrong on a line a draft or Hook lab had already moved; a
spoken command counted twice against the day's 50; an OpenAI account out of credit read as "did not answer" and was
asked twice; the provider's reply was re-serialised instead of kept as it arrived; a transcription that died three times
before reaching the provider said "Processing took too long" (Section 4).

Changed, TELL ME IF NOT WANTED: recordings and sent commands each have their own 50 a day (voice is still also held by
its audio allowance). Each paid transcription keeps its own reply file, named by its job.

Run here: type checks and the unit tests of core, media, workers, web, db-tests, renderer and templates.

Not verified: any live service, the database contract test (CI), browser tests, web build, media-worker tests (not
changed).

# Paid AI calls (audit of Section 5, round 3)

Run `20270115000100_lost_transcriptions.sql` FIRST, then deploy the API Worker and the web app. The new Worker cannot
start a transcription without it.

Fixed:
- Timeouts and unreadable replies gave the minutes back with nothing else limiting them. Audio lost this way (also
  interrupted or unsaved calls) now has its own limit, 60 minutes a day.
- Moving several lines at once could give the wrong order.
- "Transcribe again" overwrote the earlier provider reply, and going back to an earlier language paid again.
- A connection that broke after a long wait was sent again, with no cost record.
- A rate limit followed by a database failure was reported as an interrupted, chargeable call.
- "Start with" blamed a cut for every failure; spoken text could be cut mid-character.

Added: unreadable replies are kept; Arabic, Urdu, Devanagari and CJK punctuation ends captions.

Changed, TELL ME IF NOT WANTED: the 60-minute limit; a connection lost after 10 seconds counts as possibly billed.

Not verified: any live service.

# Timeline and cuts (audit of Section 9, round 4)

No migration. Redeploy the media-worker image, the API Worker and the web app (core changed). Any order works.

Fixed: a nudged cut could play a pause twice once the pause was brought back in the line after it; trimming a nudged line
into its pause changed nothing, and the arrow skipped to the next word; trimming inward could make a line that ended in a
shortened pause longer; Listen on a cut at the end of a line started at the top of the line; S offered a split after the
last word that was then refused; a speed change could make a project too large to save; splitting under B-roll between
words 1 ms apart left a 1 ms gap.

Added: snapping reaches the same 6 pixels at every zoom (the playhead keeps 80 ms at most); a click on the ruler snaps
like a click on a line.

Changed, TELL ME IF NOT WANTED: cutting words off the end of a line keeps its nudge; moving where the line stops drops it.
A trim that would leave only a longer-playing pause is refused. The "project is as big as it can get" message now says
"this change" instead of "another line".

Known limit, unchanged: the B-roll sliver at a split (round 3): 4 of 9,000 random runs.

Run here: type checks, unit, database and ffmpeg tests, web build, 103 browser tests.

Not verified: playback by ear; a real export of a nudged line; snapping by hand on a phone.

# Media intake (audit of Section 6, fresh pass)

One migration: `20270113000100_media_warning.sql`. Run it **before** deploying: the project page asks for the new column.
Then redeploy the media-worker image, the API Worker and the web app.

Fixed: sound with 9-14 or 24 channels failed to process, and 4-16 channel sound stayed that way in the preview; a video
or sound format FFmpeg cannot decode was retried as a passing fault; an empty first audio track gave a silent waveform,
transcript and export although a later track had the sound.

Added: a warning on a clip whose file is cut off or damaged; a percentage while faces are being found.

Changed, TELL ME IF NOT WANTED: the sound is the first audio track that is not silent (no picker). More than 8 channels,
or an unnamed layout, is mixed even channels left and odd channels right. HDR sources drop to 30 fps before tone mapping.

Not verified: the built image (tests ran on FFmpeg 6.1, the image ships Debian's); real phone footage; the warning and
percentage in a browser; the migration on your Supabase project. Clips uploaded before with an empty first track keep
their silent preview (export now finds the sound): upload them again.

# Saved documents (audit of Section 8, round 3)

One migration: `20270112000100_document_set_aside_backup.sql` (nothing depends on it; run it any time, sooner is better).
Redeploy the API Worker, the web app and the media-worker image (core changed). Any order works.

Fixed: splitting or duplicating the newest line many times with the command bar made a project that would not save;
restoring or repairing an unreadable project could replace the last good copy with the unreadable file; one word with a
wrong time made Repair leave out every word after it; a failed connection on Restore or Repair took both buttons away.

Added: unsaved edits kept in the browser that cannot be opened are repaired where possible (a line id that is too long
loses nothing), and ones too large to save can be opened and cut down; Restore and Repair say when files deleted since
will take something with them.

Changed, TELL ME IF NOT WANTED: a saved logo whose image is damaged is now removed when the project opens, without a
message, instead of making the whole project unreadable (it could not be drawn anyway).

The copy kept from before a restore or repair (`set_aside_previous_document`) has no screen: it is read in the database.

Not verified: a real browser run of the repair and restore screens; the migration on your Supabase project.

# Export rendering (audit of Section 7, round 1)

No migration. Redeploy the media-worker image, the API Worker and the web app (core and media changed). Any order works.

Fixed: a mono voice was exported 3 dB quieter than the preview played it; a cut near the end of an MP4 whose last frame is outside its edit list failed the export; the upload preview lost the last picture of some MKV and browser recordings; a word of 1-2 ms on a sped line made a project that could never be exported; a failed loudness measurement was reported as a silent video.

Changed, TELL ME IF NOT WANTED: with loudness off, exports of mono recordings are now 3 dB louder than before (the level of the file and the preview). With loudness on, effects and music sit 3 dB lower against a mono voice, as in the preview.

Not verified: the built export image (run on FFmpeg 5.1.6 built from source); real phone or screen recordings. Clips uploaded before this keep their old preview file.

Your checks: (1) export a phone clip with sound in one channel, with a sound effect and music: the balance matches the preview; (2) export a screen recording that ends on a still screen.

# Sound and effects (audit of Section 12, round 2)

No migration of its own. Redeploy the API Worker FIRST (or with the web app): the old one refuses the new music settings.
Redeploy the web app and the media-worker image too; an old image ignores the music's start point and repeat.

Fixed:
- Nudge to beat could say "moved onto a beat" while the cut had gone (beside a split half, or where the speed changes).
- A cut with only a pause before it could not take a sound or a nudge.
- Whip-pan was half done around a line with every word cut.
- Loop beat found nothing at the end of the track; beat sounds were flagged off the beat while beats could not be loaded;
  B-roll that had run out still counted as on screen (pacing check, results).
- Two core timeline property cases failed now and then: a split half that reaches into a pause gives way while its
  neighbour plays that pause, so a trim, delete or reorder may change what that half shows. The test now allows it.

Added: start the music part-way into the track; repeat it until the video ends; "A bar starts here" for Loop 4 beats;
an uploaded sound's hit point now changes everywhere that file is used.

Changed, TELL ME IF NOT WANTED: a speed change alone is not a cut, so a nudge will not move one piece right up to the
next there.

Splitting a line was fixed by Section 9 round 3, which landed during this pass; its version is the one kept. Still open
there: in 25 of 2,677 random splits B-roll differed afterwards, each time for 0.2 s or less.

All unit and FFmpeg tests passed (the slow exporter files run in groups). Not run: the browser tests.
Not verified: the preview by ear and eye, a deployed site, beat detection on real hand-labelled music (scripts/beats.ts).

# Web saving and data (audit of Section 15, round 3)

No migration of its own. Redeploy the API Worker and the web app. Either order works.

Fixed:
- Signing out with no connection, or while the server was failing, deleted the copies of unsaved edits and the upload
  records, yet left the person signed in, with no message. It now signs out on this device, and deletes nothing unless
  that worked. The button says "Signing out…" (offline with an expired sign-in this takes about half a minute).
- An interrupted upload of 16 MB or less said to choose the same file again, which made a second record and left the
  first holding space for a day. Every upload from a current page now goes in parts (a small file is one part), so it
  is continued.
- The results card told people to run a migration when the server was only busy, or a reply could not be read.
- "Too many requests" had no words in the command bar or Auto-reframe; an out-of-date server had none on clip delete
  and export.
- A refused save was sent again, unchanged, whenever the tab was hidden or the connection returned.

Changed: offline sign-out leaves other devices signed in (the server could not be told).

Not verified: real R2 (a one-part upload in particular), real Supabase sign-out, or a phone. Browser tests passed.

Your checks: on staging, upload a small clip; turn the network off during it, then on, and choose the same file again.

# Timeline and cuts (audit of Section 9, round 3)

No migration. Redeploy the media-worker image first, then the API Worker and the web app (core changed).

Fixed: splitting a line could drop B-roll from a pause or show B-roll whose words were cut; silence a sound on a cut;
hold the framing still at the end of a half that reaches into a cut; and cut off a shake or flash that was still running.
Restoring a shortened pause beside a split could play 125 ms twice. Join refused "fit" beside a ratio left unset, and
B-roll pieces with only cut words between them.

Changed: a shake or flash now rings on into any line that follows on in the script. B-roll put on words stays hidden
once all of them are cut. "Use this line again" does not copy a sound named by a word of the line before.

Known limit: a split can leave a sliver of pause with nothing to hang B-roll on, which then shows your own footage. In
random testing this was about 1 split in 1,000, mostly 130 ms or less.

Run here: type checks, unit tests and ffmpeg tests. Not run: browser (Playwright) tests, database tests.

# Paid AI calls (audit of Section 5, round 2)

No migration. Redeploy the API Worker, the web app and the media-worker image (core and media changed).

Fixed: a paid reply cut off on the way was sent again, up to three times, with no cost record; storage refusing the
answer paid for it again; "start with" moved half a sentence; script line numbers were hidden by thumbnails; a planner
set up wrongly (400, 404) read as a passing outage and used up commands.

Added: the command bar can put capitals and punctuation back to the template's own; says when estimated fillers or
pauses were left, and when highlighted words will not show; a transcription whose worker stopped mid-call is not sent
again by itself (it fails, gives the minutes back and says that trying again may be charged).

Run here: type checks, unit and ffmpeg tests, database tests, web build, browser tests (103 of 103).

Not verified: the real ElevenLabs and planner services, a real Worker being stopped mid-call. Not tested: whether
ElevenLabs accepts "Swahili also spoken" with no main language, and whether its reply carries the clip's length (used
for spoken commands).

Your checks: on staging, (1) transcribe one clip with the main language "Not set" and Swahili ticked; (2) speak one
command and look for its voice cost in the command log.

# Saved documents (audit of Section 8, round 2)

ONE MIGRATION, run it first: `20270109000100_document_set_aside.sql`. Then the API Worker, then the web app.

Fixed: restoring edits this browser kept could name a deleted file, so no save was accepted; restoring or repairing an unreadable project wrote over the newest file (now set aside); a newer framing or effect choice was taken for damage; a slider moved back left an Undo step that did nothing; Remove script left a cover that named the video.

Added: repair of an unreadable project (says first what it would leave out), download of the unreadable file, upgrade steps for old documents, a property test that every run of edits stays saveable.

Not run here: browser (Playwright) tests and the contract tests against PostgREST; CI runs them.

# Caption drawing (audit of Section 14, round 2)

No migration. Redeploy the web app, the API Worker and the media-worker image (templates, renderer and core changed).

Fixed: unplaced 9:16 captions hopped sideways from one caption to the next; one press of Up or Down could then put wider captions under TikTok's buttons; brand colours could make the end card invisible; "Pop on stress" grew a long word past the safe area and under its neighbour; a chosen word colour could vanish on a brand's outline.

Added: a pre-flight check naming letters the bundled fonts cannot draw; at 9:16 the end card stays clear of what the platforms cover.

Changed, TELL ME IF NOT WANTED: every unplaced 9:16 caption is now centred on one line, 90 px left of the middle (the middle of the area no platform covers). This includes existing projects. Captions you placed yourself, and 4:5 and 1:1, do not move. The other choice was to keep them in the middle and only 480 px wide.

After changing a font file, run `node packages/templates/scripts/font-coverage.mjs` (a test fails until you do).

All unit, ffmpeg and browser tests passed (103 of 103).

Not verified: a real phone, the built export image, or which extra letters its system fonts happen to draw.

# Storage access (audit of Section 3, round 2)

No migration of its own (Section 15 round 2's must already be run). Redeploy the API Worker, the media-worker image and the web app. Any order works.

Fixed:
- The container's storage gate held each upload twice (a 50 MB part became 100 MB), close to a Worker's 128 MB limit.
  It now streams the body through.
- Finishing an upload in parts had no size or shape check, storage errors escaped, and asking twice after a lost answer
  failed, which meant rendering again.
- A file that had fully arrived, but whose page closed before saying so, stayed "Uploading…" and was deleted after a
  day. The sweeper now finishes it.

Added: "Storage used: X of Y" on the Projects page and above Music in a project.

Changed: the parts of an abandoned upload are now removed with it.

Not verified: real R2, the Docker image, a real phone. R2's part tags are assumed to be under 1024 characters: export
one large video on staging.

Your checks: (1) upload a clip over 16 MB and close the tab as it reaches 100%: within about 15 minutes it should be
processing; (2) delete a finished video and watch "Storage used" drop.

# Web saving and data (audit of Section 15, round 2)

ONE MIGRATION, run it first: `20270106000100_upload_activity.sql`. Then the API Worker, then the web app.

Fixed: an offered copy of unsaved edits could be written over before it was restored; a second tab could remove the
first one's copy; a finished upload was forgotten (or deleted) when the last call failed for a passing reason; offline
with an expired sign-in read as signed out; Cancel was ignored while an upload was being set up, waiting or finishing;
an identical copy was offered as unsaved; a large save gave up after 30 s on a slow line; the export list, results
errors, a bad project link and two signed-out waits said the wrong thing or nothing; a copy that cannot be opened was
deleted; the sweeper could delete an upload that was being continued (Section 4).

Added: copies too large for localStorage go to IndexedDB, and the editor says when neither can hold one; the script load
is retried; signing out asks before deleting unsaved copies.

Not verified: real Supabase and R2; a real phone (whether choosing the same video again on an iPhone resumes).

# Timeline and cuts (audit of Section 9, round 2)

No migration. Redeploy the web app (core changed, so the API Worker and media-worker images as usual too).

Fixed: join dropped or changed the second line's framing; a new line could take a removed line's id and, with it, that
line's sounds (doubled when a line was used again); S could make an empty line; join threw on hidden B-roll; join said
B-roll would move when a split had only marked it at the line edge; split left the cover on the other half; a same-speed
change after a trim made an empty undo step; split and "use again" could take a project past what a save accepts;
dragging a line rebuilt the time map on every movement.

Changed: join now says "framed differently" for two Fill positions that do not form one path.

Not verified: browser (Playwright) tests; the full media-worker suite (only the reframe and speed-ramp export tests ran).

# Saved documents (audit of Section 8, round 1)

ONE MIGRATION, run it first: `20270105000100_document_backup.sql`. Then the API Worker, then the web app. Redeploy the media-worker too (core changed).

Fixed: a newer version's fields and choices are named wherever they are, not only on words and clips; Undo and Redo do not step into a project too big to save; a sound licence of unstorable characters is asked for again; moving the line that already opens the video changes nothing; a sound test that failed at random.

Added: an older page, deleting a file, exporting and restoring leave a newer project alone; a project that cannot be read says so and offers the earlier copy the database keeps (at most one new copy every ten minutes); one drag of a music slider, or a held arrow key on the caption box, is one Undo step.

Not verified: a real browser. A page already open from before this release does not have the newer-project check. The earlier copy cannot help if it breaks the same rule as the current one.

# Panels and screens (audit of Section 19, round 1)

No migration. Redeploy the web app (core changed, so the API Worker and media-worker images as usual too).

Fixed: "Export all" carries on when the project is saved again while it runs, and its messages stay with the shape they
were made for; results times in local time; a cover screen that says the link may have expired instead of blaming CORS;
an expired sign-in link is explained and the link can be sent again; the command bar keeps Tab and focus; one viewport
tag, so viewport-fit=cover is kept; a failed export list can be asked for again.

Added: a screen shown when a page crashes; a warning when closing during "Export all"; the licence of a placed sound can
be corrected; "Forget my brand"; the "late cuts" pre-flight check of SPEC 13.2. LATE means more than 0.5 s of quiet
between the last word of a piece and the cut (or the end of the video); silent shots and held pauses do not count.
TELL ME IF YOU WANT ANOTHER RULE.

Not verified: a real iPhone; real Supabase or R2. All unit and ffmpeg tests passed; browser tests 99 of 100, and the one
that failed (speed preview) passed 6 of 6 when run alone.

Your checks: (1) break your connection on the Post screen, then Refresh links; (2) on an iPhone, the editor reaches the
screen edges correctly; (3) open an old sign-in link.

# Caption drawing (audit of Section 14, round 1)

No migration. Redeploy the web app and the media-worker image (new font files, core changed).

Fixed: the default caption place of all eight templates reached into what Reels, TikTok and Shorts cover; brand colours could make captions or the spoken word invisible; letters such as ĩ ũ š ł ŋ ₦ ẹ ọ and emoji were not in any bundled font; a paused preview could show nothing on a caption's first instant; a very long word ran off the picture; title case made "3Rd"; strip punctuation ate ".5", ".NET" and "students'"; an empty end card headline moved the second line up; a damaged logo was accepted and then failed every export; CI could skip the pixel check without saying so.

Outside this section: splitting a line next to a shortened pause could be refused by a 1 ms difference; three tests were failing or flaky on main (split property, sound hit point, caption drag).

Changed, TELL ME IF NOT WANTED: 9:16 captions nobody has moved now sit higher and are wrapped narrower, and wide ones sit left of centre to clear TikTok's buttons. This includes existing projects. Captions you placed yourself, and 4:5 and 1:1, do not move.

Not verified: the Docker image; a real phone. Scripts beyond Latin (Arabic, Ethiopic, Chinese) are still not supported.

Your checks: (1) open an old project: the captions sit clear with each platform overlay on; (2) export a line with an emoji and a ₦ and compare with the preview.

# Web saving and data (audit of Section 15, round 1)

Run the migration `20270102000100_resumable_uploads.sql` FIRST (the staging deploy refuses without it), then deploy
the API Worker and the web app. An older web page keeps working with the new Worker, and the other way round.

Fixed:
- A status check that failed took down the editor ("Project not found") and lost undo history; a failed clip query
  emptied the media list for good. What is on screen now stays, and the read is retried.
- A request with no answer froze autosave. Every request now times out, and a "success" that is not ours is refused.
- An expired sign-in showed "Retrying…" for ever. It is renewed once; if that fails the editor says so and links to
  sign-in in a new tab, keeping the changes. A signed-out visitor is asked to sign in.
- A 408 stopped saving for good. A failed last save after closing the editor is tried three times.
- Failed download links and transcripts can be asked for again. Results says "run the migration" only when the server
  answered in a way this page does not expect.
- Moving the 4:5 or 1:1 caption box no longer marks a 9:16 video out of date.
- Many errors that read "Something went wrong" now say what happened.
- A long cover title is broken or ends with "…" instead of being squashed or cut.

Added:
- Uploads over 16 MB go in 8 MB parts and can be continued by choosing the same file again. Leaving mid-upload asks
  first, and there is a Cancel button.
- Edits the server never got are kept in this browser and offered back (Restore or Discard). Saved when the page is
  hidden. Removed on sign-out.
- A banner when the site was built without its settings.

Changed, TELL ME IF NOT WANTED:
- A failed large upload now stays in the list (and counts towards storage) for up to 24 hours.
- Unsaved transcript text can be held in the browser's storage until restored or discarded.

Not verified: real R2 multipart (the S3 calls are tested against a stub), real Supabase sign-in expiry, iPhone Safari.
A project too large for browser storage gets no local copy.

Your checks:
- Upload a clip over 16 MB; turn the network off halfway, reload, choose the same file: it should continue.
- Sign out in another tab while editing: the editor should say so and keep your changes.

# Sound and effects (audit of Section 12, round 1)

No migration. Deploy the API Worker BEFORE the web app (a saved project can now carry `music.tempo`, which the old Worker does not know). Redeploy the media-worker too.

Fixed: a sound on a cut follows the cut when the words beside it change; a nudge whose cut is gone is dropped, so it can no longer block a split or move a trim; auto-cut to beat no longer freezes the page on long videos; the voice and music mix is written in float, so peaks are not flattened before loudness; a riser cut off by the start of the video fades in; a failed hit-point search says so; an emptied level or start box changes nothing; an edit made while a hit point is found keeps its own undo step; shake and flash can be turned off without music; the preview fades the music where the export does when there is an end card; sound and B-roll marks sit under their clips when short clips are widened.

Added: "Use this line again" copies the line's cut sounds; the Export section says when shake or flash would be left out; "Tempo sounds wrong?" counts the beats at half or double speed.

Not verified: nothing was listened to; with loudness normalisation off, a mix above full scale can still clip.

Known, not from this audit: three browser checks fail on the commit this was built on (56874f8): the 1280 x 720 layout, the split-caption template switch and the caption drag.

Your checks: (1) put a sound on a cut, then cut the word before it: the sound stays; (2) pick half tempo on a fast track and listen to Loop beat.

# Framing and publishing (audit of Section 13, round 1)

No migration. Redeploy the API Worker, then the web app. The media-worker image too, as core changed.

Fixed: a few missed face detections no longer hand the crop to another person; a second Auto-reframe no longer says the clip is gone; pacing sees a panning or vertically moving crop; "voice starts" reads speech, not captions; a path or split at the 400 crop-position limit is fitted instead of refused; another shape's framing no longer marks the 9:16 export out of date.

Added: up and down framing for videos taller than 9:16; "Reframe every clip" (only clips with no crop of their own); "Find faces again"; the end card as cover; a title check in the editor's pre-flight.

Changed: the export fingerprint of a project with 4:5 or 1:1 framing is different. A saved post result under the older one is renamed when it is entered again.

Not verified: a real browser; the face following on real two-person footage.

Your checks: (1) a two-person clip: Auto-reframe stays on the main speaker; (2) a 1080 x 2340 video at 9:16: the face is not cut; (3) choose the end card as cover on the Post screen.

# Web playback (audit of Section 16, round 1)

No migration. Redeploy the web app only.

Fixed: pause or seek during a cut hand-over is obeyed; a readied next piece is re-readied after an edit; an error on the parked video no longer freezes captions and cuts; a video, music or B-roll link that stops working is fetched again; music comes back after a short track ends, on a track change and when play beats the link; a failed B-roll link is not asked for every frame; a failed sound effect is retried on play; an interrupted play() is not reported as blocked; a loop ending on a cut no longer starts the next piece; a loading video no longer reads as paused; the incoming clip is framed with its own crop; cutting every line stops the video.

Added: a "Loading…" label, with music, effects and B-roll waiting while the video does; on iPhone, music level and ducking through Web Audio, and sound readied on the first tap.

Changed, TELL ME IF NOT WANTED: hiding the browser tab pauses the preview (cuts cannot run there).

Not verified: a real iPhone (all of the iPhone work is from Apple's documentation and tests with fakes); real R2 CORS for music on iPhone.

Your checks, on an iPhone: (1) music is quieter under speech; (2) music and effects start on the first Play; (3) a cut between two videos has no stall.

# Web picture tools (audit of Section 17, round 1)

No migration. Deploy the API Worker BEFORE the web app (the web app calls a new route, `POST /api/assets/:id/faces/cancel`). The media-worker needs no redeploy.

Fixed: hook checks count only footage that is in the video, follow speed ramps, and read pictures as framed and punched in; the face check updates after faces are found; scopes follow the playhead; the caption box cannot go where captions cannot, and resizing keeps the other edge still; a fully cut line has no thumbnail and one bad seek no longer loses a video's thumbnails; only a blocked request is reported as a CORS problem; a corrupt face file is found again; the font can be retried.

Added: "Stop looking" for Auto-reframe, "Measure again" in Checks, "My brand" kept per account in the browser.

SPEC 13.3 now says what the app does: templates keep their own margins; the profile grid is 3:4 (current third-party guides; no official Meta figure found).

Checked in real Chromium on an invented video: framed picture reading, and the CORS versus load message. NOT checked: against R2 (pictures, thumbnails, scopes), or on a real phone (iPhone Safari may not load a hidden video).

# Timeline and cuts (audit of Section 9, round 1)

No migration. Redeploy the media-worker image, then the API Worker, then the web app, in that order: a split can now store a
span that the old validator refuses.

Fixed: a split next to a cut or a shortened pause is no longer refused (it was, at about one playhead position in six after
clean-up); cut words are not heard when there is silence beside them; dragging a trim handle with a MOUSE works (it never
did: the browser dragged the whole clip instead); a small drag no longer throws away cut words at a clip's edge; drag on a
ramped clip lands where dropped; a trim cannot leave a clip that plays nothing; a command cannot delete the last line; the
preview shows the right video after an edit; no fade between two halves at the same speed; a ramp starts at the first word
heard; the split check accounts for fades; snapping is worked out once per edit, from the captions on screen.

Added: use a line again; join a line with the next; a trim drag says which word the edge will land on and the new length.

Changed, TELL ME IF NOT WANTED: cuts sound different (less of the cut word is kept), so an export made before this can
differ slightly from a new one. A split may move among cut words and pauses to stay exact; the same words stay on each side.
The last clip cannot be removed (a script can still be removed under "Videos in this script").

Checked: unit tests, the render tests with real FFmpeg, and the browser tests in desktop Chrome. One older browser test
(Media tab) failed before this work and is fixed. Not checked: a phone, Safari, real footage, how cuts sound by ear.

# Storage access (audit of Section 3)

NEEDS YOU. ONE MIGRATION. Run `supabase/migrations/20261231000100_storage_retention.sql` after `20261230000100`, then deploy the API Worker, the web app and the media-worker image.

Changed: only the newest finished video per project, shape and opening keeps its files (an older one goes an hour after it is replaced); the files of exports that failed over a week ago are removed, and those can no longer be retried (export again). The 5 GB quota now counts finished videos and the files made from each upload, not only the uploads. Clips processed before the migration count their upload only.

Fixed: the container can write only small JSON files (the Worker reads them into memory) and at most 200 parts per upload; an undeclared body is cut off as it arrives; a storage blip is retried instead of restarting the whole render; the Hook lab can refresh expired download links.

NOT checked against real R2 or Supabase. Worth checking on staging: that an upload of the wrong size is refused by the signed link.

# Transcript and captions (audit of Section 10, round 1)

No migration. Redeploy the API Worker and the web app; the media-worker image too, as core's caption rules changed.

Fixed: cutting the first word of a caption no longer joins it to the one before; pasted SRT cues follow the template's limits; a long edited word is refused; a spelling paste corrects the take that was kept; a paste too large to save is refused; Join always joins; nothing at a guessed time is cut without being ticked; subtitle entities, dialogue dashes and music notes; a cut word is never highlighted; faster spelling review; no edits to captions or cuts while listening to a preview.

Added: add a word by hand; hide or show words; estimated words are marked; misheard words offered as unticked replacements; Ctrl+Enter and Ctrl+Shift+Enter split and join at the text cursor; Left and Right move between words.

Changed, TELL ME IF NOT WANTED: split and join now change exactly one break and pin the others (new token fields `joined`, `pin`); an SRT cue is no longer one caption past the template's limits (reverses Session 18b, so a long cue does not round-trip); replaced-speech re-alignment is removed from the spec and the code. Scripts pasted before this keep their old flags: paste again in a new project.

Not verified: Playwright (no browser in the sandbox; the specs were only read); 23 of the 29 slow export render tests.

# Paid AI calls (audit of Section 5, round 1)

No migration. Redeploy the API Worker and the web app; the media-worker image too, as core's caption rules changed.

Fixed: provider error bodies are no longer logged by the command and voice routes; a word over 100 characters no longer makes a project unsaveable; "U.S." and "p.m." no longer force a caption break; a lone dash no longer breaks a quoted command; a second "start with" finds a split line; a microphone allowed after the bar closed records nothing; no false unexpected-language warning; a silent clip, or a storage blip after the answer, is not paid for twice; a reply cut off mid-read counts as a network error; a model reply with no text still logs its tokens.

Added: the other spoken languages are sent to the provider; transcript warnings are shown; a clip is refused before payment when its words would not fit the project; a saved answer uses none of the daily allowance; words without timing are kept with a warning; voice gives up after 45 seconds; Haiku 5.5 runs at low effort.

Not verified against the live providers, above all `secondary_language_codes` (if refused, the clip is sent again without it). Open: a request that times out is retried, and the provider may bill each try; a failed transcription still counts against the day; the room check is an estimate (35 KB per minute).

# Media intake (audit of Section 6, round 1)

NEEDS YOU. ONE MIGRATION. Run `supabase/migrations/20261230000100_media_intake.sql` after `20261229000100`, then redeploy the media-worker image, then the API Worker, then the web app.

Fixed: sound or picture that starts late no longer shifts in the waveform, transcript audio and export; browser recordings (no length in the header) are accepted; the length is measured, not believed; odd, anamorphic and HDR sources; only the expected container formats are opened; a failed download is not reported as a broken file; a `null` request body no longer crashes the container and two requests cannot start two jobs; half-finished multipart uploads are dropped.

Changed: a job or export may now run longer than one queue delivery (10 minute waits, continued by a new message, 45 minutes per attempt; one FFmpeg run 30 minutes). A media job that times out is not run again.

New: "Try again" on a clip that failed for a passing reason; its file is kept and counts against the quota.

Not verified: real Cloudflare (above all that the container survives between deliveries: `setInactivityTimeout`), R2, the production FFmpeg 5.1 image (tested with 6.1), real phone and HDR footage.

Your checks: (1) upload a portrait iPhone HDR clip: colours as on the phone? (2) a WebM recorded in the browser; (3) a job or export that takes over 10 minutes: it finishes, and the log shows one attempt.

# Audit of Section 1 (database and access rules), round 1

NEEDS YOU. ONE MIGRATION. Run `supabase/migrations/20261229000100_audit_database_rules.sql` after `20261228000100`, then deploy the API Worker, then the web app.

Fixed: a job must have its asset's owner; the browser can write only a project's name; a transcript save that fails no longer pays the provider again; the setup guide lists every migration; the database tests now copy Supabase's default grants and a non-superuser migration owner.

Added: cost records that survive deletion (`usage_log`); project rename; non-negative media facts; indexes and cheaper row-level policies; faster file cleanup.

Not verified against real Supabase, R2 or Cloudflare. Decisions open: sign-up is open to anyone, so a new account gets a new daily allowance; exports are kept until their project is deleted.

# API hardening (audit of Section 2, round 1)

NEEDS YOU. ONE MIGRATION. Deploy in this order: run `supabase/migrations/20261228000100_api_hardening.sql`, then the API Worker (it now has a 5-minute cron), then the web app. Redeploy the media-worker image too (FFmpeg time limit is now 13 minutes).

Fixed: quota and asset count are reserved in one database step; upload links bind the file size; a swapped file is not used; failed and deleted files are removed from storage; a failed queue send or a killed consumer is recovered by the sweeper (`apps/workers/src/sweep.ts`); jobs and exports are claimed before they run; duplicate transcripts; documents the database refused; repeated saves; auth outage is 503; body and filename limits.

New: delete a clip, sound, project or account; daily limits (120 transcription minutes, 40 face searches, 40 exports; `LIMITS` in packages/media); 100-project cap enforced.

Not verified against real services: the signed content-length on R2, the PostgREST filters in `supabase.ts`, the cron, the auth admin delete, R2 list and delete. Files of projects deleted BEFORE this migration stay in R2 and need removing by hand.

Your checks: (1) upload a clip on staging; (2) delete it, wait 5 minutes, see its folder gone in R2; (3) transcribe and export once; (4) delete a test account.

# Progress
SESSION 29 (results and the prediction test) built; NOT DONE by its "Done when": there are no real post results, so the test has never run on real data. ONE MIGRATION. Deploy in this order: run `supabase/migrations/20261227000100_post_results.sql`, then the API Worker, then the web app. The media-worker needs no redeploy. NEEDS YOU: "Your checks (Session 29)".

## Done (Session 29)
- Core `results.ts`: entry checks, measures of a video, baseline, ridge model, the gate, an estimate with a range.
- Tables `result_consent` and `post_results` (row-level security; withdrawing consent or deleting the project deletes results).
- Worker: `GET/POST /api/results`, `PUT /api/results/consent`, `DELETE /api/results/:id`. Measures come from the export's saved snapshot. CORS now allows DELETE.
- Web: card "5. Results, after you post" on Export for posting. No estimate unless the test passes. No score anywhere.

## Decisions (Session 29)
- Approved: share watched per app; baseline by similar length; 50 posts, newest 20 held out, 10% better; typed in by hand.
- Changed while building, TELL ME IF NOT WANTED: the test runs every 20 posts, not after every post, and uses a 99% interval, not 95%. With invented pure noise, the approved version passed at some point between 50 and 150 posts in 63% of runs; every 20 posts 22%; with 99% as well, 10%. Also: posts under 100 views are saved but not counted.
- The price: it is slow to believe a real effect. Invented data, 10 points of noise, cuts worth 4 points per cut per 10 s: passes at 50 posts 9%, at some point by 150 posts 59%. At 6 points: 28% and 95%. With 95% instead (RESULT_RULES.tail 0.025): 18% and 87% for the 4-point case.

## Verified (Session 29)
- Typecheck clean. Tests: core, web, workers, db-tests (migration in PGlite). Chromium: e2e results (2 new), post and phone specs. Web build.

## Not verified (Session 29)
- Real results, real apps (what each calls "average watch time"), the migration and the new PostgREST calls on hosted Supabase, a real phone, OpenNext build, the other e2e specs.

## Your checks (Session 29)
1. Run the migration, deploy the API Worker, then the web app.
2. Export a project, open Export for posting, switch on "Save my post results", enter one post's numbers, reload: still there?
3. Delete it; switch the setting off and on.
4. Check that TikTok, Instagram and YouTube each show an average watch time for your posts. If one does not, tell me what it shows.

---
SESSION 28 (phone layout) built. Web app only: no migration, no new routes, no new dependencies. Tested in Chromium phone emulation, NOT on a phone. NEEDS YOU: "Your checks (Session 28)".

## Done (Session 28)
- Under 700 px wide (`lib/use-phone.ts`, same figure in globals.css): one fixed screen with top bar, preview, clip strip, one scrolling section, command field and tabs Script | Media | Captions | Sound | Effects (`app/project/phone.tsx`).
- Captions tab holds style, keywords, position and Brand. Checks opens from the top bar. Redo, Hook lab, playback speed and Theme are under "⋯".
- Touch: tapping a word gives Cut, Start caption, Join captions, Fix spelling, Keyword, Select more. Each line has Trim (one word edge a press, Split, Remove), Swap clip, Retime. Trim handles show on the selected clip.
- Beside the preview: safe zones, shape, Reframe, full-screen Preview; beat sync, loudness and pacing only when measured.
- Same-framing warning with "Add punch-in" and "Dismiss", labelled a rule.
- Fixed: under 1100 px wide the preview had no size at all, so it did not show.

## Decisions (Session 28, approved)
- No hook score, hold line or "likely drop": Checks shows how many checks pass.
- On a phone, lines are reordered with their arrows; dragging the strip scrolls it.
- Dismiss lasts until the page is reloaded. The desktop layout is unchanged.

## Verified (Session 28)
- Typecheck clean. Web tests 401. Other packages not rerun (not changed; you had run them).
- Chromium: all 76 earlier e2e checks and 16 new in e2e/phone.spec.ts (390 x 844 and 360 x 640: open, play, cut, caption, trim with buttons and a touch drag, export, every section). Web build and OpenNext build.

## Not verified (Session 28)
- Any real phone, iPhone or Safari, Android Chrome itself. The on-screen keyboard, the microphone, pinch and system gestures.
- Landscape phones get the old one-column layout.
- Beat sync and loudness figures beside the preview were not seen in a browser with values.
- Export, upload and share against real services (the backend is faked).

## Your checks (Session 28)
1. Deploy the web app. On your phone open a real project: is the whole preview there, and does Play work with sound, also past a cut?
2. Tap a word: Cut, bring it back, Start caption, Fix spelling (does the keyboard open?).
3. Trim a line with its buttons, then drag a handle on the strip. Undo.
4. Captions, Sound and Effects tabs; Export a video and download it.
5. Turn the phone sideways and back.

---
SESSION 27 (Brand) built. No migration, no new routes, no new dependencies. Redeploy in this order: media-worker, API Worker, then web app (old ones silently DROP the brand and the end card). NEEDS YOU: "Your checks (Session 27)".

## Done (Session 27)
- Core `brand.ts`: `Project.brand?`, strict parsing, one-step undo, `brandedStyle` (what preview and export draw with), `endCardSpec`.
- Templates: brand colours and font override any of the eight. Text on an accent box turns black or white.
- Renderer `drawEndCard`: one drawing for the Brand tab's still and the export.
- Export: `plan.endCard`; the media worker encodes it as one more piece; `durationMs` in the plan is still the video without it.
- Web: Brand tab (colours, font, logo, end card, save/apply "my brand", remove). Length checks count the card.
- One old test expected no "Brand" text anywhere; that entry was removed.

## Decisions (Session 27, approved)
- Brand is stored per project, logo included. "Save as my brand" uses browser storage.
- Logo on the end card only (no watermark). Playback does not show the card.

## Verified (Session 27)
- Typecheck clean. Tests: core 514, templates 148, renderer 75 (9 skipped), workers 228, media 39, web 394, media-worker 84 (1 skipped; run file by file). db-tests not run.
- Real FFmpeg: the card adds its frames, matches the renderer's picture, nothing before it moves; silent without music; with music it plays on and fades.
- Chromium: all 76 e2e checks, spec by spec (one new: e2e/brand.spec.ts). Web build, OpenNext build, media-worker bundle and smoke (the first smoke run failed because the server was not listening within its 800 ms wait; the second passed).

## Not verified (Session 27)
- Safari, Firefox, phones, staging. The exported end card has not been watched by a person.

## Your checks (Session 27)
1. Deploy in the order above. Open a project, Brand tab: set colours and a font; do the captions change?
2. Add your logo and an end card, export, and watch the last seconds (with and without music).
3. "Save as my brand", open another project, "Apply my brand".

---
SESSION 26b (Reels and Shorts) built and tested with a fake API, plus real Chromium on an invented picture. No migration, no new routes, no new dependencies, no publishing. Redeploy the WEB APP only. NEEDS YOU: "Your checks (Session 26b)" and, if not done yet, those of Session 26.

## Done (Session 26b)
- "Export for TikTok" is now "Export for posting" with a TikTok / Reels / Shorts switch. Files renamed: `post-screen.tsx`, `post.test.tsx`, `post.spec.ts`.
- Per app: caption safe zone and length checks, text checks, wording. Profile-grid shading on the cover for TikTok and Reels only.
- Core `platformText`: five hashtags for TikTok and Reels (counting those typed in the caption); the saved list is not cut. Shorts: title (100) and description (5000 bytes, no < >) copied separately.
- The Title box moved from Cover to Post text, so it can be typed before there is a video.

## Decisions (Session 26b, approved)
- One title, caption and hashtag list for all three: no data model change. One video for all three.
- Also changed TikTok: it now copies five hashtags, not all of them (third-party reports of a five-tag cap since 2025).
- Limits are from third-party pages read 2026-12-26; none was tried in an app.

## Verified (Session 26b)
- Typecheck clean. Tests: core 510, web 394. Workers, templates, renderer, media, db and media-worker tests were not rerun (not changed).
- Web build. Chromium 138: e2e/post.spec.ts (3) and e2e/layout.spec.ts (13) pass. The other e2e specs were not run.

## Not verified (Session 26b)
- Instagram and YouTube themselves: share sheet, cover upload, text limits. Phones, Safari, Firefox, staging.

## Your checks (Session 26b)
1. Deploy the web app. Open a project, Export > "Export for posting", try each tab.
2. If "Captions clear of ..." fails, move the caption box (editor, Safe zones) and export again. The default position fails; the zones are ad zones, so stricter than an ordinary post needs.
3. On your phone, send the video to Instagram and to YouTube. Are they listed, and does it arrive?
4. Paste the text; see whether the app accepts it and the cover.

---
SESSION 26 (Export for TikTok) built and tested with a fake API, plus real Chromium on an invented picture. No migration, no new routes, no new dependencies, NO publishing. Redeploy in this order: API Worker, then web app (an old Worker silently DROPS the title, caption, hashtags and cover when the project is saved). The media-worker needs no redeploy. NEEDS YOU: "Your checks (Session 26)".

## Done (Session 26)
- Core `publish.ts`: title, caption, hashtags, cover moment; limits; `renderKey`, a fingerprint of everything that can change the video.
- Model (approved): `Project.publish?`. The cover is stored as a source moment, so edits move it; if its moment is cut the screen says so.
- Worker: `GET /api/exports/:id/downloads` also returns `renderKey` of the export's snapshot (null for Hook lab openings).
- Web: Export > "Export for TikTok": 9:16 export, cover (frame of the finished video, optional title, JPG), caption and hashtags with Copy, checks, share sheet. Keys of the editor are off while it is open.
- "Out of date" now compares the fingerprint, not the version, so typing a caption does not ask for a new export. Undoing an edit back to what was exported also counts as current again.

## Decisions (Session 26, approved)
- Personal tool: no draft upload, Direct Post, scheduling, TikTok app registration or mock TikTok API. Reasons and sources are in SPEC 13.12. SESSIONS 26 and 26b and acceptance test 14 were rewritten.
- "Send to another app" is the device's share sheet. It is not the "Share" button of SPEC 13.17.
- Sharing takes two presses: the video is fetched first, because a browser opens the share sheet only straight after a press.
- 2,200 characters is the post-text limit TikTok's posting API documents; the app may allow more.

## Verified (Session 26)
- Typecheck clean. Tests: core 508, workers 228, web 389. Templates, renderer, media, db and media-worker tests were not rerun (not changed).
- Real Chromium: all 75 specs pass in one run (3 new in e2e/tiktok.spec.ts: cover is a 1080x1920 JPG of the chosen moment; no CORS, checked with a real local server; share gets the MP4).
- Web build.

## Not verified (Session 26)
- The share sheet on a real phone, and whether TikTok is listed there. Safari, Firefox.
- Whether TikTok accepts the JPG as a cover.
- A real export (H.264) in the cover picker: the test video is VP8. R2 CORS on staging. A long video's memory use when sharing.
- One web test, reframe-ui "Go moves the playhead to a key", failed once in a full run and passed alone and in the next full run.

## Your checks (Session 26)
1. Deploy in the order above. Open a project, Export > "Export for TikTok", export.
2. Choose a cover frame, tick the title, download the JPG. If it says the storage CORS setting blocks it, fix R2 CORS (docs/STAGING-SETUP.md).
3. On your phone: "Get the video ready to send", then "Send to another app". Is TikTok listed, and does the video arrive?
4. In TikTok, see whether you can use the JPG as the cover; if not, pick the same moment. Paste the copied text.
5. Edit a word, go back to the screen: it should say to export again.

---
SESSION 25 (command bar) built and tested with mocked model and transcriber, plus real Chromium with a fake microphone. NO real model or ElevenLabs call was made. ONE MIGRATION. Deploy in this order: run `supabase/migrations/20261226000100_command_log.sql`, then the API Worker, then the web app. The media-worker needs no redeploy. The bar says "not set up" until a provider, model and key are set. NEEDS YOU: "Your checks (Session 25)".

## Done (Session 25)
- Core `commands.ts`: fixed operation list, strict checker (one bad operation refuses the whole reply), apply step (one new version). `planner.ts`: `Planner` interface with Anthropic, OpenAI and Google adapters. `planner-models.ts`: prices and data terms.
- Worker: `POST /api/projects/:id/command` and `/command/voice`; table `command_log` (no command text); 50 requests per user per 24 h.
- Web: Ctrl/Cmd+K and a Command button; type or speak (15 s), review with tick boxes, Preview, Apply (one undo step).
- `apps/workers/scripts/plan-eval.ts`: 20 sample commands (`plan-cases.ts`) against two or three real providers.

## Decisions (Session 25, approved)
- Voice goes to the existing transcriber (not browser speech recognition). The text is shown before sending.
- Not in the list: export, publish, upload, reframe, B-roll. Such requests are refused.
- The model sees the command, numbered script lines and a few settings; no ids, file names or times.

## Verified (Session 25)
- Typecheck clean. Tests: core 498, workers 226, web 376, db 37, templates 139. Renderer and media tests were not rerun.
- Real Chromium: the new e2e/command-bar.spec.ts passes. Existing specs pass, run in small batches, except speed.spec.ts "playing", which fails now and then, also on unmodified main (seen 1 of 6 runs). broll "playing" failed once in a batch and passed alone.

## Not verified (Session 25)
- The provider request formats, model names and how well any model understands commands. The mocked 20 only prove the pipeline.
- LLM prices and data terms are from third-party listings, not the providers' pages (ElevenLabs price is from its own).
- Real microphone, Safari (records mp4), Firefox, phones, staging, the migration on hosted Supabase.

## Your checks (Session 25)
1. Run the migration.
2. Put at least two of ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY in `.env` (Gemini: paid key only), then `pnpm --filter @reelwright/workers plan-eval`. It costs money, though little at listed prices. Check prices and terms on the providers' pages, then choose.
3. Set the provider, model and key on staging (docs/STAGING-SETUP.md, "Command bar"), deploy, and try typed and spoken commands, also in Swahili if you use it.
4. In a real project: apply a few changes, listen, then Undo.

---
SESSION 24 (hook lab) built and tested offline, plus real Chromium on an invented picture and a real FFmpeg export. ONE MIGRATION. Deploy in this order: run `supabase/migrations/20261225000100_export_opening.sql`, then the API Worker, then the web app (the new Worker reads the new column; an old Worker ignores an opening and exports the normal video, and refuses to save a start-of-video sound). The media-worker needs no redeploy. NEEDS YOU: "Your checks (Session 24)".

## Done (Session 24)
- Core `openings.ts`: three rules (command, result first, object first) that move one of your own sentences to 0:00 and may add one or two extras; `buildOpening` makes a derived project that is never stored.
- Web: "Hook lab" screen (current opening + three: still, safe zones, first 3 s, checklist), Preview without saving, Use this opening (one undo step), Export all three.
- Worker: `POST exports` takes `opening`; the Worker builds it from the SAVED project and stores that as the export's snapshot.
- Model (approved): sound anchor `{ on: "start" }`, also a button in Sound effects. Column `exports.opening` (approved).

## Decisions (Session 24)
- No score and no "best predicted" from the mock: cards count checks passed. No automatic cuts onto beats.
- Command: an instruction word first. Result first: a Payoff line, else a number, else a result word. Object first: "this", "these", "here's". English word lists only; any line can be chosen by hand.
- Extras (each can be switched off): punch-in and hit at 0:00; riser into the cut; whoosh on the cut. B-roll for object first only if you pick the video.
- "Export all three" runs in the browser, one at a time (one live export per project). Closing the tab stops what has not started.

## Verified (Session 24)
- Typecheck clean. Tests: core 498, web 371, workers 176, db 36, templates 139, renderer 84, media 39; media-worker passes run in parts (1 opt-in test skipped).
- Real FFmpeg: an exported command opening starts with the moved line; its hit is at 0.00 ms.
- Real Chromium: 71 specs run (2 new, e2e/hook-lab.spec.ts). 69 pass. Two older ones are timing-unreliable in this sandbox on unmodified main too: broll.spec.ts "playing: the B-roll comes up" and speed.spec.ts "playing: the video runs at the clip's speed". Not fixed.
- Web build, OpenNext build, media-worker build and smoke pass.

## Not verified (Session 24)
- The rules on real speech; nothing for Swahili. Safari, Firefox, phones, staging. The migration on hosted Supabase.
- Card stills are not compared pixel by pixel with the export.
- "Export all three" against a real renderer (tested with a fake API).

## Your checks (Session 24)
1. Deploy in the order above, open a real project, open Hook lab: are the suggested lines sensible?
2. Preview each opening and listen. Use one, then Undo: everything should be back.
3. Export all three with the tab open. Each file should open its own way, and the Export panel should still show your normal video.

---
SESSION 23 (sound effects) built and tested offline, plus real Chromium against the real exporter on invented sounds. No migration, no new routes, no new dependencies. Redeploy in this order: media-worker, API Worker, web app (an old container exports WITHOUT the effects and says nothing; an old Worker drops them on save). NEEDS YOU: "Your checks (Session 23)".

## Done (Session 23)
- Core `sfx.ts`: built-in riser, hit and whoosh (generated by our code), hit-point detection, placement on cuts or beats (`placeSfx`), the effects track (`sfxTrack`).
- Model (approved): `Project.sfx[]` (built-in or uploaded file, licence, hit point, cut or beat, level -30 to +6 dB). At most 100.
- Export: `ExportPlan.sfx`; one effects track mixed after music and before loudness. Uploads over 10 s are refused.
- Worker: a sound effect file must be this project's audio, at most 10 s, with a licence.
- Web: "Sound effects" section, a timeline lane, preview playback, `sfx_too_long` message.
- Separate fix (approved): the export rounded each cut's piece to whole frames on its own, so errors added up (a 100-cut test came out 40 frames, 1.3 s, short). It now rounds the running position.

## Decisions (Session 23)
- A sound's HIT POINT lands on the mark. A sound on a cut follows the cut; if the cut goes, the sound is listed as not played. A sound on a beat stays at that music time and is flagged if the music changes.
- Effects are not lowered under speech.
- One licence per uploaded file. Own effects are uploaded under Music in the Media tab.
- Splitting a line keeps sounds on their cuts; duplicating a line does not copy them.
- An effect in the first second now counts as the "sound hit within the first second" hook check.

## Verified (Session 23)
- Typecheck clean. Tests: core 482, web 359, workers 170, media 39, templates 139, renderer 75 (9 skipped, needs RW_CHROMIUM). media-worker passes run one file at a time (1 opt-in test skipped); db-tests not run (nothing changed there).
- Real FFmpeg: 14 effects in exports each within 10 ms of its cut or beat (worst measured 0.00 ms); loudness -14.1 LUFS with loud effects added.
- Real Chromium: all 69 specs, run file by file (1 new, e2e/sfx.spec.ts: an effect on an 840 ms cut began at 556 ms of 540 wanted).
- Web build, OpenNext build, media-worker build and smoke pass.

## Not verified (Session 23)
- How the three built-in sounds SOUND: never listened to.
- Preview timing is looser than the export (16 ms in the one browser test), and pitch changes at preview speeds other than 1x.
- Real footage, staging, Safari, Firefox, phones. The Docker image.
- A piece can now differ from its source span by up to one frame (33 ms), was half a frame. No test failed; not listened to.

## Your checks (Session 23)
1. Deploy in the order above, open an existing project: nothing should look or sound different, except that a long cut-heavy export may be slightly longer (the rounding fix).
2. Put a riser, a hit and a whoosh on three cuts. Play, export, LISTEN: do they sound good, sit on the cuts and not bury the voice?
3. Add music with a steady beat, put a hit on a beat, export and check it.
4. Upload your own short sound, give its source and licence, check the hit point it found.
5. Try the preview on a phone.

---

SESSION 22 (clip speed) built and tested offline, plus real Chromium against the real exporter on an invented picture. No migration, no new routes, no new dependencies. Redeploy in this order: media-worker, API Worker, web app. NEEDS YOU: "Your checks (Session 22)".

## Done (Session 22)
- Core `speed.ts`: speed keys in source time and the one curve (`warp`) behind the time map, preview and export.
- Model (approved): `Clip.speed?: {t, pct}[]`, 50 to 200. One key is constant, two are a ramp. `ExportPlan.segments[].speed`. `Segment.lead`/`tail` are now output ms.
- Followed speed: crossfades, ducking, B-roll positions, Nudge to beat, clean-up savings, hook checks, trim dragging.
- Export: the picture is retimed with `setpts`; the sound of each sped piece is stretched first by `packages/media/src/stretch.ts` and keeps its pitch.
- Preview: the video's `playbackRate` is the clip's speed times the preview button, in steps of 0.05 along a ramp.
- Web: "Clip speed" in the inspector, a badge on the timeline.

## Decisions (Session 22)
- Not FFmpeg's tempo filters, although rubberband was in the plan. On test bursts (FFmpeg 6.1.1) `atempo` ended up to 59 ms short, and `rubberband` through a ramp was up to 79 ms out. Our stretcher places each window from the time map: exact length, worst burst error 22.5 ms.
- Speed is per line; split to speed up part of one. A ramp runs across the whole line.
- B-roll and music stay at 1x.
- Times are rounded from one function of source time, so a split or reorder moves nothing.

## Verified (Session 22)
- Typecheck clean. Tests: core 471 (the Session 12 property test now with random speeds and ramps), web 353, media 39, workers 167, templates 139, renderer 75 (9 skipped, needs RW_CHROMIUM), db-tests 35, media-worker 77 (+1 opt-in skipped).
- Real FFmpeg: in sped exports each sound tested lands within one frame of the time map, and each picture frame tested is within two source frames.
- Real Chromium: all 68 specs, run in groups (2 new in e2e/speed.spec.ts: preview and export show the same source moment, to about one source frame). Web build, media-worker build and smoke pass.
- `editor-ui.test.tsx` is flaky under load: one test stops at about 4 s. It also failed in 3 of 6 runs of that file on main before this session.

## Not verified (Session 22)
- How stretched speech SOUNDS: measured for timing and pitch on tones and bursts, never listened to.
- The preview uses the browser's own pitch keeping, so it will not sound exactly like the export.
- Real footage, staging, Safari, Firefox, phones. OpenNext build and the Docker image.
- Export time, memory and temporary disk (about 0.4 MB per second of source, plus the same per second of output) on long sped clips.

## Your checks (Session 22)
1. Deploy in the order above, open an existing project: nothing should look or sound different.
2. On a real talking clip set one line to 1.5x, one to 0.5x and one to a 1x to 2x ramp. Play, export, and LISTEN to the export for warble, echo or clicks, especially at 0.5x.
3. Check the lips and captions against the voice in all three.
4. Split a ramped line, move one half, undo.
5. Try it on a phone, with the 2x preview button on a 2x line.

---

SESSION 21 (B-roll) built and tested offline, plus real Chromium against the real exporter on invented pictures. No migration, no new routes. Redeploy in this order: media-worker, API Worker, web app (an old container exports WITHOUT the B-roll and says nothing). NEEDS YOU: "Your checks (Session 21)".

## Done (Session 21)
- Core `broll.ts`: where B-roll shows (`overlaySpans`, `brollAt`), add / swap / change / remove, and what split, copy and delete do to it. Preview and export ask the same `brollAt`.
- Model (approved): `Project.overlays` (clip, first and last token, video, start in that video, `fit`). Added while building: `fromStart` and `toEnd`, "reaches the line's start / end". Without them a split could change what was on screen. `ExportPlan.broll`.
- Export: B-roll is laid over the voice's picture before the effects and captions; its sound is never used. B-roll inputs count towards the 40 per FFmpeg run.
- Worker: a B-roll video must belong to the project and must not be a music file.
- Web: B-roll section in the inspector (Add to picked words, Swap clip, start time, whole picture, remove), a timeline lane, covered words marked in the script, two muted preview videos.
- Checks: B-roll starting or ending counts as a new shot; face, motion and loop checks say "not measured" where B-roll covers what they read.

## Decisions (Session 21)
- One lane: B-roll cannot overlap B-roll. It moves with its words and plays straight through a cut in the voice. If its video is too short, the voice's picture comes back.
- Effects act on whatever picture shows. Captions stay on top.
- At most 60 pieces per project (each is one more video open in the exporter).
- Video only. Fill is a centre crop, the same setting for all three shapes; no position slider.
- The picker appears once the project has two videos.
- Beat sync and Nudge still work on the voice's cuts, including ones hidden under B-roll.

## Verified (Session 21)
- Typecheck clean. Tests: core 463 (the extended lock property also at 50x), web 349, media 35, workers 167, media-worker 73 (+1 opt-in skipped). Templates, renderer and db-tests were not run: nothing in them changed.
- Real Chromium: all 66 specs, run in groups (9 new in e2e/broll.spec.ts). Web build, media-worker build and smoke pass.
- Deliberate bugs, one at a time, were each caught: export one frame late, effects under the B-roll, split losing the video offset, line end not reached, delete keeping B-roll, preview ignoring the start point, Worker not checking for music.

## Not verified (Session 21)
- Real footage, staging, Safari, Firefox, phones. The golden frames are stills of black/white/grey pictures.
- B-roll in motion on your machine: two more videos decode during playback, and a slow phone may show the voice's picture for a moment before the B-roll comes up.
- From reading the code, not measured: when B-roll starts between two frames of its source video, the export may show the next source frame where the preview shows the current one.
- Export time and memory with many pieces of large B-roll. OpenNext build and the Docker image were not built.

## Your checks (Session 21)
1. Deploy in the order above, open an existing project: nothing should look different.
2. Upload a second clip (no need to transcribe it), add B-roll to a few words, swap a whole line, play, export, compare by eye.
3. Cut a word under B-roll, move the line, split it, undo.
4. Try a phone clip shot in the other orientation, with "Whole picture" on and off.

---

SESSION 20 (effects) built and tested offline, plus real Chromium against the real exporter on an invented grid. No migration. Redeploy BOTH Workers (API and media-worker) and the web app: saved projects and export plans have new fields. NEEDS YOU: "Your checks (Session 20)".

## Done (Session 20)
- Core `fx.ts`: one function of time, `fxAt`, for punch-in (115%), shake, glow flash and whip-pan. The preview calls it each frame; the exporter calls it for each output frame.
- Model (approved): `Clip.fx`, `Token.emphasis`, `Project.music.triggers` (beat and hit times; dropped when the track changes). `ExportPlan.fx`.
- `detectHits` for "on hits". The beat cache version went up, so tracks are analysed again once.
- Export: `perspective` (zoom, shift), `gblur` (whip), `eq` (flash), switched on only for frames that need them. Container self-test checks the three filters.
- Highlight keywords (on by default) and Pop on stress (off by default): mark words in the script, or review suggestions (numbers, capitalised names, words said 3 or more times).
- Pacing fix (a rule): "Punch in from there" splits a long shot at the word 5 s in and changes the zoom of the second part.
- Golden frames: e2e/effects.spec.ts compares preview and export for every effect, and checks that each comparison would notice the effect missing.

## Decisions (Session 20)
- Triggers are saved in the project (not sent with the export), so preview and export use the same numbers on any device.
- Flashes are at least 334 ms apart (no more than three a second), at 60% white at most. Captions are never moved or flashed.
- A shake and a whip zoom in slightly so no edge of the picture shows.
- No whip into the first clip. Splitting a clip leaves the whip on the first half.

## Verified (Session 20)
- Typecheck clean. Tests: core 446, web 342, media 32, templates 139, db-tests 35, workers 163, renderer 84 (with RW_CHROMIUM), media-worker 68 (+1 opt-in skipped).
- Real Chromium: 57 specs (+10 golden-frame comparisons). Web build, OpenNext build, media-worker build and smoke pass.

## Not verified (Session 20)
- Real footage, real music, staging, Safari, Firefox, phones. The golden frames are stills on a black/white grid, so colour under a flash and motion during playback were not compared.
- Whether the effects feel right. Nobody has watched them in motion; all strengths are first guesses (constants at the top of fx.ts).
- Whip-pan preview shows a thin dark fringe on one side edge at its strongest moment; the export does not.
- Hit detection has only heard invented sounds.
- Export is slower with effects. On 2 cores, 20 s at 1080x1920: filters plus encode 8 s plain, 16 s punched, 20 s with punch, shake and flash. The FFmpeg limit is 20 minutes; a long project full of effects could reach it.
- Found, unchanged (Session 16): splitting a clip clears the long-shot warning even when nothing visible changes.

## Your checks (Session 20)
1. Deploy both Workers and the web app, then open an existing project (nothing should look different).
2. On a real clip, try each of the four effects, play it, export it and compare by eye. Say which are too strong or too weak.
3. With music, set Shake and Glow flash to beats, then to hits. Reload, then export: the timing must match the preview.
4. Mark a few words, turn on Pop on stress, export and check them.
5. Watch a whip-pan in the preview on your own browser, and Safari or a phone if you have one.

---

SESSION 19 (beats) built and tested offline, plus real Chromium on an invented click track. No migration. The API Worker must be redeployed (saved projects have a new field). NEEDS YOU: "Your checks (Session 19)".

## Done (Session 19)
- Core `beats.ts` (new, no dependency): onset strength, tempo, beat tracking; `detectBeats`, `matchBeats`. No steady beat = null, never a guessed BPM.
- Core `beat-cuts.ts` (new): `cutsOf` (every jump in the picture, between clips or inside one), `beatSync`, `nudgeCut`, `suggestBeatCuts`, `loopRange`. On a beat = within 50 ms.
- Model (approved): `Clip.cutAt?: Record<wordId, sourceMs>`, where the piece ending with that word stops. Applied by the time map, so preview, captions, music ducking and export follow. Kept by split, trim and duplicate; ignored once it no longer fits.
- "Never into a word": a cut end stays between the word's end (or the end of a held pause) and 15 ms (the crossfade) before the next word, cut or not.
- Web: Beats section in the inspector (only when there is music): BPM, sync %, off-beat cuts with Go and Nudge to beat, Auto-cut to beat (tick list, one undo step), Loop beat and Loop 4 beats. Timeline: beat marks on the clips and Snap to beats. "Last cut on a beat" added to the hook checks (left out in Session 16).
- Detection runs in a Web Worker on the preview copy of the track and is cached in this browser (localStorage), not saved in the project.
- Script: `pnpm --filter @reelwright/core beats -- <folder>` compares detected beats with Audacity labels.

## Decisions (Session 19)
- Auto-cut to beat only re-times cuts that exist. It does not add cuts.
- A move shifts every later cut (the music does not move), so suggestions are worked out first to last. Nothing is suggested unless it puts more cuts on a beat.
- Nudge refuses next to estimated (SRT) word times.
- Snap to beats affects clicks on the timeline. Trim handles still land on word edges.
- "Late cuts" (SPEC 13.2 pre-flight) is still not built: it is not defined.

## Verified (Session 19)
- Typecheck clean. Tests: core 433, web 333, media 29, templates 139, db-tests 35, workers 163, renderer 81 (9 browser-match run with RW_CHROMIUM), media-worker 68 (+1 opt-in skipped).
- Real Chromium: 47 specs (+5 in e2e/beats.spec.ts). Web build, OpenNext build and media-worker smoke pass.
- Detector on invented drum tracks 72 to 174 BPM: at least 95% of beats within 50 ms. Silence, noise, a tone and random hits give no beat.

## Not verified (Session 19)
- Beat accuracy on real music (SPEC 11 test 10). Expect failures on swung, syncopated, tempo-changing or drumless tracks, and possible half or double tempo.
- How often Nudge can reach a beat on real speech. Tight speech leaves little silence.
- How a nudged cut sounds, and an exported MP4 with one (the export plan is tested, no new FFmpeg run for it).
- Safari and Firefox (decoding, the worker), and staging. Loop is approximate: it jumps back on an animation frame.
- Auto-cut takes about 1.3 s on an invented 10-minute project with 250 cuts.

## Your checks (Session 19)
1. Redeploy the API Worker (Deploy staging). An old Worker drops `cutAt` on save, so nudges vanish on reload.
2. Label five tracks in Audacity into clips/beats/ and run the script. Send me its table.
3. On staging: add music, cut a few words, Nudge and Auto-cut, reload (the moves must stay), export, and listen to the moved cuts.
4. Try Loop beat with a real track and say whether the jump is acceptable.

---

SESSION 18b (paste a transcript or SRT) built and tested offline, plus real Chromium on a test video. No migration, no Worker or container API change. NEEDS YOU: "Your checks (Session 18b)".

## Done (Session 18b)
- Core (packages/core/src/paste.ts, new): `parseSrt`, `addPastedCues`, `reviewSpelling`, `applySpelling`, `PASTE_LIMITS`.
- Spelling: pasted words are aligned to transcribed words in recording order, or script order if that fits better. Same letters, or a near match (not for words under 3 letters or with digits), is listed with a tick box. Applying is one undo step and changes text only. Extra and missing words are reported, never added or cut.
- SRT without a transcription: word times spread evenly inside each cue, marked `estimated`; `break` "force" on each cue's first word and "forbid" inside, so one cue is one caption even past the template's limits. The clip starts at the video's start.
- Changed behaviour: a caption whose last word is `estimated` gets no 250 ms hold (also applies to hand-added words, which no screen creates yet). This keeps SRT end times exact.
- Web: `app/project/paste-panel.tsx` in the Script tab. A clip with a pasted script shows "Script from SRT"; its Transcribe button is hidden and "Make a draft" is off, so nothing is paid for that the script would ignore.
- Tests: core 410, web 319, plus e2e/paste.spec.ts (42 Chromium specs pass). Round trip is checked through the real export plan and `toSrt`, on fixtures/paste-invented.srt and random cue lists.

## Decisions (Session 18b)
- Round trip means: clean SRT in, same cue times and words out (no overlaps, no cuts, a template that keeps case and punctuation).
- Overlapping cues: the later one starts where the earlier ends, and the panel says how many.
- To replace a pasted script with a real transcription, Undo the paste first. After a reload there is no Undo, and no screen removes a script.

## Not verified (Session 18b)
- A real SRT from another tool, a real transcript of your speech, the deployed site, Safari and phones.
- The finished MP4 of a pasted project (the export plan and SRT are tested; no FFmpeg render of one).

## Your checks (Session 18b)
- Deploy the Worker and then the web app, and reload open tabs. The Worker builds the export plan, so it needs the new hold rule. The container does not change.
- Paste your own correct text over a transcribed clip and read the review list: are the names right, is anything offered that should not be?
- Paste a real SRT on a clip you have not transcribed, play it, export it, and compare captions with the sound.

SESSION 18 (script lines) built and tested offline, plus real Chromium on a test video. The script shows one line per clip with a thumbnail and a section label; lines move by dragging the thumbnail or with up/down buttons. NEEDS YOU: deploy the Worker BEFORE the web app (see "Your checks (Session 18)"). No migration.

## Done (Session 18)
- Data model (approved): `Clip.label?` (30 characters at most); no schema version change. Split, reuse, trim and reorder carry it. The document parser keeps it and refuses an over-long one.
- Core: `setLabels` (one version step), `suggestLabels` (by position: Hook, Setup, Proof..., Payoff, CTA; only unlabelled lines; stored only when accepted). "Accept all" is one undo step. Neighbouring lines with the same label share a heading.
- Web: `app/project/script-lines.tsx`, `lib/use-thumbs.ts` (pictures read in the browser, never stored).
- Tests: core 390 (the Session 12 property test now also labels lines at random and checks labels stay on their clips), media 29, templates 139, db-tests 35, renderer 81, workers 163, web 317, media-worker 68 (+1 skipped, run file by file). Real Chromium: 41 specs (+1 e2e/sections.spec.ts). Typecheck, web build and media-worker smoke clean.
- One test changed: draft-ui reads the words of the script only, not the new line headers.

## Decisions (Session 18)
- A line is a clip. An unsplit recording is one line (press S to split).
- A label is free text with the five names offered. The browser's list filters by what is in the box, so clear it to see all five.

## Not verified (Session 18)
- Your deployed site, Safari and phones (dragging by touch is untested; the buttons are the fallback).
- Thumbnails against your R2: they need the same CORS header as Session 16. Without it a line shows its number.
- Long projects (many lines).

## Your checks (Session 18)
- Deploy the Worker, then the web app, then reload open tabs. An old Worker accepts the save and silently drops the labels. The container needs no change.
- On a real clip: split it into lines, label them, move one, reload, and check the labels and captions.

SESSION 17 (other ratios) built and tested offline, plus real Chromium and real FFmpeg. A 9:16 / 4:5 / 1:1 switch above the preview; 4:5 (1080x1350) and 1:1 (1080x1080) export from the same project with the captions laid out again, and each shape can have its own framing and caption place. 9:16 output is unchanged. NEEDS YOU: run the new migration BEFORE deploying, then deploy the container, the Worker and the web app, in that order (see "Your checks (Session 17)"). Not tried on your deployed site or on a phone.

## Done (Session 17)
- Core (ratio.ts, new): the three shapes and their sizes, and which framing a shape uses. Data model (approved): `clip.reframeAt["4:5" | "1:1"]` is absent (follow 9:16), `{ keys }` or "fit"; a key may carry `y` (up/down, 1/10000); no schema version change. Old documents read as before.
- Framing: if 9:16 is "Whole picture", a shape that follows it is too. The first edit on a following shape copies the 9:16 keys, then changes them. Removing the last own key gives "Whole picture", not "follow"; "Same as 9:16" goes back. Split and duplicate carry it.
- Auto-reframe on 4:5 or 1:1 also plans up/down when the picture is cut in height (a tall video).
- Templates: `captionStyle.boxes["4:5" | "1:1"]`, a caption box per shape; without one, the 9:16 box (or the template's place) is used. Words, breaks and letter size are the same in every shape.
- Export: `buildExportPlan(project, captionOptions, ratio)`; the plan accepts exactly the three sizes; the FFmpeg crop gets a y expression only when a key has `y`; captions are drawn at the output size.
- Worker: POST export takes `ratio` (bad value: 400), stores it on the row, names downloads `-4x5` / `-1x1`. The export list limit went to 30.
- Migration `supabase/migrations/20261221000100_export_ratio.sql`: `exports.ratio`, default '9:16'.
- Web: the shape switch, the per-shape preview, height slider and up/down buttons for the crop, "Same as 9:16", timeline diamonds per shape, the Export panel shows the latest file for the chosen shape.
- Tests: core 387, media 29, templates 139, db-tests 35, renderer 81 (all 9 browser-match run, with RW_CHROMIUM), workers 163, web 317, media-worker 68 (+1 opt-in skipped). Real Chromium: 40 specs (+4 in e2e/ratios.spec.ts). Typecheck clean.
- "Done when": a golden frame per shape from the real exporter matches the shared renderer's picture (apps/media-worker/test/export.test.ts), and e2e/ratios.spec.ts compares a screenshot of the Chromium preview with a frame from the real exporter for 9:16, 4:5, 1:1, a tall video cut to 1:1 near the top, and a whole picture at 4:5. The script it uses is apps/media-worker/scripts/export-file.ts.
- Mutation checks, all caught: the plan ignoring the shape's framing, the Worker ignoring the shape's caption box, the preview ignoring it, captions drawn at 9:16 size, FFmpeg dropping the up/down position, removing the last key falling back to follow, the panel showing another shape's export.
- Tests that had to change: layout-ui "nothing is built for features that do not exist yet" no longer lists /9:16/. The exporter's blank-frame threshold in the golden test is 38 dB (measured 39.5 against the earlier 40; two separate encodes).

## Decisions (Session 17)
- Safe zones (Reels, TikTok, Shorts, Grid) and their pre-flight warnings apply to 9:16 only; the screen says so.
- One shape is exported at a time. There is no "export all three".
- The switch is a view. It is not saved; it resets to 9:16 on reload.

## Not verified (Session 17)
- Anything on your deployed site: the migration, the Worker and the container were run against test doubles (the SQL against a local test database).
- Safari and phones.
- Auto-reframe's up/down on real footage.
- The preview comparison uses black, white and grey bars and one short caption. It does not cover colour or long multi-line captions.

## Your checks (Session 17)
- Run the migration in Supabase. Then deploy the container, then the Worker, then the web app. An old container refuses a 4:5 or 1:1 plan; an old Worker would make 9:16 and drop a saved per-shape framing. Reload open editor tabs afterwards.
- On a real clip: press 4:5 and 1:1, Auto-reframe each if the head is cut, export both and watch them on your phone.
- Still open from Session 16: Grid is 3:4 here, SPEC says 4:5. Tell me which.

SESSION 16 (safe zones, caption box, checks, sound as exported) built and tested offline, plus real Chromium and real FFmpeg. The preview has a Safe zones switch (Reels, TikTok, Shorts, Grid) drawn from one dated table; the caption block can be dragged, resized, nudged and moved out of a platform's covered area. The inspector has a Checks panel: a six-item hook list ("N of 6", no score), pacing, a pre-flight list, scopes, and the loudness and true peak of the FINISHED export. NEEDS YOU: "Your checks (Session 16)" below (R2 CORS, real phones) and "Decisions (Session 16)" (zone figures are third-party-quoted ad numbers; Grid is 3:4).

SESSION 15 (One-click draft) built and tested offline, plus real Chromium on the real project page. "Make a draft" on a clip chains: transcribe (skipped if a transcript exists), find faces (skipped for an already tall video), then the editor builds the draft in ONE undo step: fillers cut, long pauses shortened (Session 10), framing on the main face (Session 14). A card says what was done and offers ONE opening line at a time to accept or reject. SPEC 11 was run: see docs/ACCEPTANCE.md. NEEDS YOU: nothing to migrate or redeploy beyond Session 14's (no new job kind, no new field). NOT shown: that a draft of YOUR footage is good, that the real transcription and face services run end to end from this button, and test 1 (word timing on your voice), which needs your labelled clips.

SESSION 14 (Reframe) built and tested offline, plus real Chromium and the real face model on ONE public-domain portrait. A clip can now be "Fill the frame" with a crop that moves along editable keys; "Auto-reframe" finds the main face and plans the keys. Existing projects and exports are unchanged (checked). NEEDS YOU: run the migration, rebuild the container image (it grows by about 330 MB), and run `reframe-report` on your own clips. "Faces stay framed without jitter on my clips" is NOT shown: no real footage was available. What was measured is below.

SESSION 13 (music, ducking, five more templates) built and tested offline, plus a real-Chromium check. The three templates became eight. Music is an uploaded audio file under the video; the exporter mixes it in after noise reduction and before loudness; it is lowered under speech from the word times. NEEDS YOU: run the migration before deploying (see "Your checks (Session 13)"). Nothing was heard by a person: the sound is checked with synthetic tones only.

SESSION 12b (Layout) built and tested: the editor is now the three-column layout (script | preview | inspector, timeline below, preview always visible) with Script / Timeline / Split views, timeline zoom and Fit, preview speed buttons, and dark and light themes from one set of tokens. No feature was added or changed; every existing control moved. First run of the browser specs: a real headless Chromium WAS available this time (see "Browser" below).

SESSION 12 (timeline half only) built and tested offline: trim, split clip, ripple delete, reorder, snapping, and a property test that captions stay locked after every operation. The "fix blocking feedback" half was NOT done: Session 11 is not in this repo and docs/FEEDBACK.md did not exist (a template is now there). Session 10 and earlier checks below are still open.

PLAN UPDATE (docs only, no code changed): the target layout and the features missing from the plan were added. docs/design/ holds the target layout (PDF and PNGs) with a README that maps every screen area to a session. SPEC section 13 lists the planned features, with tags for what is measured, needs outside approval, needs real data, or needs an owner decision. docs/SESSIONS.md has new sessions 12b and 16 to 29, in build order. SPEC 3 gained one principle: no invented numbers. Open questions for you are in SPEC 13.16.
DECISIONS (from you): paste a transcript or SRT replaces "Add a beat" (new Session 18b); scopes, Loop beat and preview speed buttons are in; TikTok first (Session 26, Reels and Shorts in 26b); dark and light themes; the name is Reelwright. Still open: the command-bar provider (decided by a test in Session 25) and what the Share button is for (not planned). TikTok rules were checked from its official developer docs in December 2026; Session 26 must check again.

## Done (Session 16, part 2)
- Core (checks.ts, new): the rules, every number written in `HOOK_CHECK_LIMITS` / `PACING_LIMITS`: `hookChecks` (motion, caption by 0.4 s, face by 0.8 s, voice by 0.3 s, sound within 1 s, loop), `firstSoundHit`, `firstFaceMs`, `meanAbsDiff`, `pacingReport`, `preflight`, `summarize`, `parseExportLoudness`, `loudnessCheck`. A measurement that was not taken is "unknown" with its reason, never a pass or a fail. Renamed from HOOK_LIMITS because Session 15 already has that name.
- Templates (zones.ts): each platform entry also has `maxSeconds` and `lengthBasis` (Reels 180, TikTok 600, Shorts 180; sources disagree, see Decisions).
- Web: `lib/frame-stats.ts` (histogram, luma waveform, clipping), `lib/frame-source.ts` (reads pictures from a HIDDEN second video element with crossOrigin="anonymous", so playback is never touched), `lib/measure.ts` (measures the first and last piece; every dependency injected), `lib/measure-live.ts`, `app/project/checks-panel.tsx`, wiring in editor.tsx. Faces are read only if already found; nothing here starts a job. Scope canvases exist only after a picture was read.
- Sound as exported: the container now measures the FINISHED file (loudnorm analysis of the output, not of the mix before normalising: the two differ by 8 LU on the test file, -22.3 versus -14) and uploads `loudness.json` next to the video. Best effort: if it fails the export still succeeds. `keys.exportLoudness`; the gate allows exactly that key for writing and never for reading; the Worker's `/downloads` returns `loudness`, re-validated with `parseExportLoudness` (a damaged file becomes null); the Export panel and the Checks panel show it. No migration.
- Tests: core 376, media 29, templates 135, db-tests 34, renderer 81, workers 160, web 307, media-worker 61 (+1 opt-in skipped). Real Chromium: 36 specs (+7 in e2e/checks.spec.ts).
- Chromium on REAL video made to fail each check: frozen picture fails motion and loops cleanly; sound that starts at 1.8 s fails the sound check (peaks computed from the file's real audio); a face at 2 s fails the face check, none found is "not measured"; scopes on flat grey show 0% clipped and on colour bars show both; the exporter's loudness shows and a quiet one is a Fix. Also a REAL local HTTP server with no CORS header: motion, loop and scopes say CORS, sound and faces still run, and playback still works.
- Real FFmpeg: the loudness report with normalising on (within 1 LU of -14, true peak under -1.5, and matching an independent ffmpeg ebur128 measurement), with it off (a quiet source is reported as quiet), and with no sound (reported silent).
- Mutation checks, all caught: a limit changed from <= to <, the lookback removed, shot tolerance widened, shots no longer split by clip, unknown counted as pass, the loudness measured from the mix, the report not written, the gate key removed, the Worker not validating, the loop compared with itself, the sound read from the file start.
- A calibration the real file found: my first threshold for "a sound" was 20% of full scale, which called a standard test tone (peaks 0.125) silent. Real phone recordings can be that quiet. Lowered to 10% (about -20 dBFS; a quiet room is 0.01 to 0.03) and pinned with a test.
- A test that would have lied: my first Chromium "no CORS" test passed when it should not have, because Chromium does not enforce CORS on responses Playwright fabricates (probed). Replaced by a real local server.
- Regression found and fixed: two always-present scope canvases broke 24 older specs that use a bare `locator("canvas")`; the canvases now exist only after a read.
- Tests that had to change: layout-ui "nothing is built for features that do not exist yet" no longer lists hook or scopes (they exist). `/\/100` (a score) stays on the list.

## Decisions (Session 16, part 2)
- THE HOOK RULES ARE MINE where SPEC gives only names. Numbers I chose and wrote down: motion = mean difference of at least 2 (of 255, small picture) between the first frame and one 200 ms later; loop = last frame within 12 of the first; a sound hit = a peak of at least 10% of full scale that is not the tail of something louder (or sound already there at the first sample); a shot is a stretch with the same framing (crop centre within 3% of where the shot began, same clip), flagged over 5 s. Change them in checks.ts; the screen prints the numbers it used.
- "A sound hit" counts ANY sound: speaking in the first second passes it. The voice and music are not separated, and effects arrive in Session 23.
- The face check says a face is THERE in the first 0.8 s of the source piece; it does not check that the crop keeps it in picture.
- Motion and loop are measured on the SOURCE pictures, before any crop, and only the first and last pieces (the loop compares the last piece's final frame with the first piece's first frame).
- The pacing "fix" is a button that jumps 5 s into the long shot, plus advice. There is no one-click fix: the crop only moves sideways and punch-in and B-roll are Sessions 20 and 21. I would rather say that than add a fake button.
- NOT BUILT, because they need things that do not exist yet: "last cut versus the beat" and "late cuts" (beats are Session 19; I could not define "late" without them) and "missing titles" (there is no title field before Session 26). The sound card has no beat sync.
- Platform length limits are a dated table too, and sources disagree: Reels is quoted as 90 s, 3 minutes, and up to 20 minutes; TikTok 10 minutes; Shorts 3 minutes. I used 180 / 600 / 180 and said so on the screen. Check each in the app.
- Loudness is measured by the container, not estimated in the browser, so before your first export (and for exports made before this session) the panel says "not measured". It says when the figure is from an older version of the project.
- One line of product code knows about tests: the frame reader returns "unsupported" under jsdom instead of waiting for a video that can never load.

## Not verified (Session 16, part 2)
- That reading pictures works against YOUR R2. It needs a CORS header on the video links. Without it the panel shows the CORS message (tested), but I never saw it against R2.
- The hook rules on real phone footage, and whether 2, 12 and 10% are good numbers. They are first guesses, checked against synthetic video and one real calibration.
- Safari and phones (the frame reader seeks a hidden video; Safari can be slow or refuse).
- Long projects: the worst-case caption block and the checks re-run on every edit (the block is deferred, but I measured nothing above a few captions).
- Loudness of exports made on your real container (only the test FFmpeg here).

## Your checks (Session 16)
- Open a real project, press Reels, then "Keep captions clear of Reels", and compare with a real Reels post on your phone. Do the same for TikTok and Shorts. Tell me which figures are wrong and I will change the table (one file).
- Open the editor on your deployed site with a project that has a video. In Checks, do motion and loop say "not measured ... CORS"? If so, add a CORS rule to the R2 bucket allowing GET from your site's address, and reload.
- Export one video, then open the editor again. Does "Sound as exported" show LUFS and a true peak close to -14 and under -1.5? Export with loudness switched off and check it says quieter.
- Grid: SPEC says 4:5 and I used 3:4 (see Decisions part 1). Tell me which.
- Deploy order: the Worker and the container both changed (the gate key and the new file), so deploy both before exporting; an old container just produces no report and everything still works.

## Done (Session 16, part 1)
- Fixed first: nothing failed at the start. Baseline was green (typecheck; core 317, media 29, templates 114, db-tests 34, renderer 62 + 9 skipped, workers 150, web 240, media-worker 58 + 1 opt-in). My first full test run lost media-worker to a background process being killed when the command returned; I re-ran media-worker in three foreground parts and it passed.
- Templates (packages/templates/src/zones.ts): the dated zone table. Each entry has inset shares, extra blocked rectangles (the button columns), what the numbers ARE (`basis`), where they came from (`source`) and the day checked (`checkedOn`, 2026-12-21). `coveredRects` (what the overlay draws), `openRect`, `touchesCovered` and `holdInside` all read this one table.
- Templates (schema.ts, resolve.ts): data model change, the one you approved: `captionStyle.box = { cx, cy, w }` (shares of the frame, rounded to 4 decimals, validated on read, damaged values mean "template's own place"). It resolves into `position.centerYRatio`, `position.maxWidthRatio` and a new optional `position.centerXRatio`. `withBox(style, box | null)`; `sameStyle` compares it; switching template keeps the box. No migration, no schema version change, words and breaks untouched.
- Renderer (layout.ts, draw.ts): a block with `centerXRatio` is centred there and held inside the template's left and right safe margins. WITHOUT it the layout is exactly what it was (a test pins this, and all 14 golden export tests pass unchanged). `paintKey` includes the position so a move repaints. New `worstBlock`: the widest and the tallest block over all captions.
- Web: `lib/caption-box.ts` (pure: move, resize an edge, nudge, `fixForZone`, `touchesZone`), `app/project/stage-overlay.tsx` (ZoneSwitch, ZoneOverlay, CaptionFrame), wiring in editor.tsx. A drag shows live and commits ONE undo step on release (none if nothing moved). Inspector "Caption position": Up, Down, Left, Right, Narrower, Wider, "Template's own place", and with a zone chosen "Keep captions clear of <platform>" with a warning or an OK line. Arrow keys on the focused frame nudge 1%, 5% with Shift. Colours are tokens (`--zone-a`, `--zone-b`).
- The fix uses the WORST case: the widest and tallest caption of the whole project, not the one on screen. It keeps the width you chose and moves the centre. Rounding to 4 decimals once made valid fixes fail by 0.0001; fixed and pinned by a property test (a caption that clearly fits is never refused).
- Export: golden test with a moved box on real FFmpeg: the finished video matches the shared renderer's picture, the words are centred at 30% across and 25% down, and not where the template would put them.
- Tests: core 317, media 29, templates 135 (+21), db-tests 34, renderer 81 (+10, all 9 browser-match run), workers 150, web 275 (+35: caption-box 15, zones-ui 20), media-worker 59 (+1). Real Chromium: 29 specs (+4 in e2e/zones.spec.ts).
- Chromium spec: the overlay of every platform measured against the stage's real pixels; a real mouse drag moves the painted words by the distance dragged as one undo step; dragging the right edge narrows it; after "Keep captions clear" NO painted pixel of the real canvas lies inside any hatched area (Reels), and Undo brings the overlap back.
- Mutation checks, all caught: holdInside doing nothing (3 templates tests and 5 web tests fail), the renderer ignoring the horizontal centre (the golden export test fails: centre 0.20 instead of 0.30), the rounding step removed (the never-refused property fails).
- A regression the browser found: my first placement of the Safe zones row above the preview made the preview too short at 1280 x 720 in Timeline view (layout spec failed). The buttons now share the speed-button row. The four buttons are in the layout spec's reachability list at all three sizes.
- Test that had to change: layout-ui "nothing is built for features that do not exist yet" listed /safe zone/; removed from that list because it now exists (hook, beat, scopes, share, brand stay).

## Decisions (Session 16)
- ZONE FIGURES ARE NOT FROM THE PLATFORMS' OWN TEXT. I searched on 2026-12-21. Meta states its Reels rule in words; the percentages (14% top, 35% bottom, 6% sides, a 21% x 40% bottom-right block) come from third-party pages quoting Meta's ads guide. TikTok and Google give diagrams or downloadable zips for ads that I could not open; I used the pixel values third parties measured (TikTok In-Feed 240 / 660 / 120 px, button column 300 px from 840 px down; Google's vertical video ad image 288 / 672 / 48 / 192 px). All are AD zones, larger than organic ones, so captions that clear them are safe organically too, but they are stricter than they need to be, and other pages quote smaller organic TikTok margins (about 130 / 480 / 140 px). Each entry says so in `basis` and the panel shows it with the date.
- GRID IS 3:4, NOT 4:5. SPEC 13.3 says "4:5 profile-grid crop". A third-party size guide says Instagram's profile grid now shows a 3:4 centre crop and the feed shows 4:5. I used 3:4 for the Grid button (one line in zones.ts: `cropRatio`) and flagged it unconfirmed. Tell me if you want 4:5.
- Captions do NOT move by themselves when you pick a zone. Choosing a platform is a view only (nothing is saved). If the captions reach into the covered area the panel says so, and one button moves them (undoable). I chose this over silently moving them so every automatic decision stays visible and reversible (SPEC principle 3). The cost: an export made without pressing it can have captions under a platform's buttons.
- The fix can say "too big". With the Subtitle template the longest caption is about 80% of the frame wide; TikTok keeps 22% clear on the sides and Shorts 22%, so there it asks you to press Narrower (and the test proves that works). It does not narrow the box for you, because narrowing changes where the lines wrap.
- Resizing changes how wide the text may be (wrapping), not the letter size.
- Zone choice is not saved with the project; it resets on reload.

## Not verified (Session 16, part 1)
- That any figure matches what the apps really cover today. Nothing was measured on a device. Check each platform on your phone with a test post before trusting a zone.
- Phones, Safari, touch dragging (the frame sets `touch-action: none` but only a mouse was used), keyboard use in a real browser beyond the jsdom test.
- The Grid crop (see the decision above).
- Part 2 of this session: no hook checklist, no sound panel (loudness and peak as exported), no pacing, no pre-flight list, no scopes yet.

## Done (Session 15)
- Core (packages/core/src/draft.ts): `applyDraft(project, assetId, faces)` is pure. For the clips of ONE video it applies Session 10's suggestions (all fillers and pauses) and, if a face path was found, Session 14's `applyReframePath` to each clip that has no framing yet. It returns the project and a `DraftReport` (fillers cut, pauses shortened, time taken out, framing: followed / kept / tall / no_face / unavailable). The transcript tokens are never touched. A second run changes nothing (same object back).
- Core (packages/core/src/hook.ts): `suggestHooks(project, rejectedIds, limit)` and `acceptHook(project, candidate)`. It is a RULE over the person's own words, not a model and not a prediction: a sentence (ends . ? ! …) of 3 to 18 words and at most 7 s that asks a question, holds a digit, or uses a strong word (never, stop, nobody, why, how, ...; `HOOK_WORDS`; Swahili list empty on purpose, SPEC 6). Question first, then number, then strong word, then script order. The first sentence of the video is never offered. A line is offered only if accepting it works (dry run). Accepting = two splits and a reorder (existing Session 12 operations), so words keep their times and captions stay locked.
- A bug the tests found in my first version: after the draft's clean-up, EVERY hook was refused (`timing_would_change`), because a pause shortened by clean-up cannot be split exactly. `acceptHook` now gives the pause at each edge of the line its full length back for the split and shortens it again at the new clip edges. The set of shortened pauses is the same before and after (tested, including 80 random projects with clean-up applied first). Cost: at the two new edges the shortened pause keeps only its 125 ms next to the word (the clip-edge rule), so the opening line starts without the 125 ms lead-in it had.
- Web (apps/web/lib/draft.ts): `prepareDraft` does what needs the network and is tested with fakes like `findFaces`: has transcript? (never transcribe twice) else start the job and poll every 3 s (give up after 20 min, a retrying job is not a failure, a blip is retried) then faces (skipped when the picture is already 9:16 or taller, from the asset's width and height). A transcription problem stops the draft with a sentence; a face problem does NOT: the draft is made without framing and the card says why.
- Web (app/project/page.tsx, editor.tsx, draft-card.tsx): a "Make a draft" button next to Transcribe and Play on each ready clip with sound; progress "Draft: transcribing… / looking for faces…" in its place; one draft at a time. The editor applies the draft once the transcript is merged into the project (one commit). The Draft card sits at the top of the Script tab: what was done, "Undo draft" (enabled while the draft is still the newest edit; after that it says to use Undo), "Hide this", and the opening-line suggestion with "Use as the opening" (one undo step) and "Not this one" (next line; rejections last for the session and are not saved). It shows no score or percentage (a test checks the real page).
- No data model change, no migration, no new Worker route, no container change.
- Fixed first (before any new code): `reframe-ui.test.tsx` "says so, and changes nothing, when no face was found" failed on every run here: a race in the TEST (it read `object-fit` before the player's next animation frame). Now waits like its neighbours; 3 of 3 full runs pass.
- SPEC 11: docs/ACCEPTANCE.md maps tests 1 to 9 to the tests that prove them. All run and pass except test 1 (not runnable without your labelled clips). The 9 renderer browser-match tests, skipped in earlier sessions, ran here with RW_CHROMIUM and pass.
- Tests: core 317 (+14), media 29, templates 114, db-tests 34, renderer 71 (all 9 browser-match run), workers 150, web 240 (+20: draft-lib 14, draft-ui 6), media-worker 58 (1 opt-in skipped). Browser (real Chromium): 25 specs, 1 new (e2e/draft.spec.ts). Typecheck clean; `next build` passes.
- Mutation check: about 17 deliberate breaks in core and the web library. Caught: filtering clips of other videos, keeping existing framing, the reorder, the second split, rejected lines, the 7 s limit (after I added its test), restoring the pause, shortening it again, paying for a second transcription, ignoring a failed job, the tall-video check, start errors, face failure. Survivor, understood: the "skip the first sentence" guard in `suggestHooks` (acceptHook refuses it anyway; it is a second guard).

## Decisions (Session 15)
- The hook suggestion is a rule over your own words, labelled as one. No model, so no provider or data-terms question (SPEC 12). It cannot tell a good hook from a bad one; it finds lines that ask a question, hold a number or use a strong word.
- Accepting MOVES the line to the start (it is not copied, so the line is not heard twice). The Hook lab (Session 24) is where openings are built as copies and compared.
- "Make a draft" is the consent to pay for a transcription (the button's tooltip says so). If a transcript already exists nothing is paid again.
- Auto-reframe in a draft runs for every clip of the video, but only where no framing is set yet.
- After a reload there is no saved "this was a draft" record. Each part has its own control: Bring all cuts back (cleanup), Whole picture (framing), drag or Alt+arrows on the timeline (the moved line). Whole-draft Undo works only in the session that made it, while it is the newest edit.
- The tab must stay open while a draft is waiting (transcription up to 20 minutes, faces up to 25). Every step checks for finished work first, so pressing the button again continues.
- Rejected opening lines are forgotten when the page is reloaded.

## Not verified (Session 15)
- Any real footage, any real transcription: whether scribe_v3 returns "um" and "uh" so the clean-up finds them, whether the shortened pauses sound natural, whether the suggested opening line is one you would use.
- The button against the real Worker and Supabase: the unit and browser tests use fakes for the transcribe route, the jobs table and the face route. The job status names ("queued", "running", "done", "failed") were taken from the Worker's code.
- Safari, phones, the stacked layout under 1100 px for the new card (seen at 1280 x 720 in Chromium: the card fits the left column; its buttons are visible without scrolling).
- Hook suggestions in Swahili: the strong-word list is English only. Questions (?) and numbers work in any language the transcriber punctuates.
- Test 1 of SPEC 11 (word timing on your voice) and the hosted-database half of test 9.

## Your checks (Session 15)
1. Upload a raw clip (a landscape one if you have it), open Media, press "Make a draft". Watch "Draft: transcribing…" then "looking for faces…". It should open the Script tab with a Draft card.
2. Read the card against the video: are the fillers it cut really fillers, do the shortened pauses sound natural, does the crop follow your face? Tell me what to change (the constants are in cleanup.ts, quiet.ts, REFRAME_TUNING).
3. Press "Undo draft" right away: the plain transcript should come back in one step; Redo brings the draft back.
4. Look at the suggested opening line. Press "Use as the opening", play it, then Undo; try "Not this one". Tell me whether the rule picks lines you would use; this is the real test of the feature.
5. Press "Make a draft" a second time on the same clip: it should not transcribe again (check your ElevenLabs usage) and should change nothing.
6. Close the tab during "transcribing…", reopen the project, press the button again: it should continue, not start a second transcription.
7. Try a clip with no sound (button disabled) and a portrait phone clip (the card should say the video is already tall).
8. Run the Session 14 checks you still have open: the migration, the container image, `reframe-report` on your own clips.

## Done (Session 14)
- Data model (core/reframe.ts, types.ts, document.ts, validate.ts): `Clip.reframe = { keys: [{ t, x }] }`. `t` is source ms; `x` is the crop CENTRE as 1/10 000 of the picture width (the crop is held inside the picture). No keys = Fit, the letterbox of every earlier session. Between keys the position moves in a straight line, so a key added on the line (a split, a plan-segment edge) changes nothing. At most 400 keys per clip, strictly increasing. Optional in saved documents; `DOCUMENT_SCHEMA_VERSION` unchanged. An old Worker would drop the field: deploy Worker, container and web together.
- ONE function of time and ONE layout: `pathAt` and `cropOrigin` / `objectPositionPercent` (core). The preview and the exporter both use them. Layout is "cover, then a window".
- Edits (core/reframe-edit.ts): set / move a key, remove a key (the last one goes back to Fit), replace all keys, apply a planned path to a clip. Each is one undo step and says why when nothing happens. Split gives both halves the same path (a key on the line at the split); duplicate copies the keys; trims keep them (a key trimmed away draws no marker and comes back if you trim back).
- Export plan (core/export.ts): each plan segment may carry `crop` (source ms, running exactly from its start to its end; two keys at one time are a jump). Touching pieces of one video are joined only when both have a path or neither. The parser refuses a path outside its segment, out of order, or over 20 000 keys.
- FFmpeg (media/ffmpeg.ts): a Fill piece is `fps` first (so the crop is worked out per output frame), then a cover `scale`, then `crop` with `exact=1` and an x expression built from the keys as a balanced `if(lt(t,..))` tree (400 keys cost about 9 comparisons a frame). Fit pieces are untouched: the 13 export golden tests still pass.
- Planner (core/reframe-plan.ts, pure, no model): chooses ONE face (the largest; another takes over only if it is 1.6 times larger or the first has been missing 1.5 s), median-filters, then a virtual camera that stays still while the face is inside a dead zone (15% of the crop width) and glides (critically damped, speed limit 50% of the width a second) to re-centre when it leaves. The result is simplified to few keys. `reframeMetrics` reports: share of frames with the whole face inside the crop, changes of direction, fastest speed. The constants are in `REFRAME_TUNING` and are NOT measured on real footage.
- Face job: new job kind `faces`. Worker: `POST /api/assets/:id/faces` (queues; not ready or audio is refused; one live job per asset), `GET /api/assets/:id/faces` (the track, re-checked and rebuilt by `parseFaceTrack`; 404 until a job has written one). Queue handler: three tries for ffmpeg_failed, storage_failed, output_failed; at once for timeout, detector_failed, proxy_missing, not_video, not_ready. Container route `/faces` and a narrow gate (read the one proxy, write the one `faces.json`; no credentials). Migration `20261219000100_faces_jobs.sql` widens the job kinds.
- Container (apps/media-worker/src/faces.ts, face-detector.ts): decodes the 720p proxy at 5 frames a second (coarser only for very long videos: `faceSampleMs`), 640 px wide, and runs the detector on each frame. The detector is behind a `FaceDetector` interface; the adapter is `@vladmandic/face-api` 1.7.15 (MIT) with its tiny model on the TensorFlow.js WASM backend, input size 416. Only boxes leave the file.
- Web: a Framing section in the inspector (Whole picture / Fill the frame, Auto-reframe, a position slider that adds a key at the exact playhead when released, 2% nudge buttons, a list of keys with Go and Remove), diamond markers on the timeline, and preview framing applied at every animation frame. The waiting logic for the job (`lib/faces.ts`) gives up after 25 minutes and turns every failure into a sentence.
- Owner script: `pnpm --filter @reelwright/media-worker reframe-report -- clip.mp4` runs the same detector and planner on your machine, prints the numbers and writes `<clip>.reframe-debug.mp4` with the crop window drawn. Run here on a test video (the portrait sliding across a landscape frame): face inside the crop 100%, 0 changes of direction, fastest camera 10% of the width a second; the green window sat on the face in the frame I looked at.
- Tests: core 303 (+37), media 29, templates 114, db-tests 34, renderer 62 (9 skipped here), workers 150 (+9), web 220 (+29), media-worker: export golden 13, pipeline 11, gate 7, clicks 1, audio 4, music 9, faces 7 (+1 opt-in), reframe export 6. Browser (real Chromium): 24 specs, 5 new in e2e/reframe.spec.ts.
- The flaky web test "plays with the video, is lowered under speech" (it failed about 1 run in 5) was a race in the TEST, not the app; it waited on the volume, which was already right at t=0, and read the position before the next frame resynced it. Fixed; 30 of 30 runs pass.
- Mutation check: about 40 deliberate breaks across core, media, Worker, container and web. Survivors, all understood: the deep copy of keys in duplicate (every edit builds a new array, so it is a guard); a second identical commit in the Auto-reframe apply step (commit is a no-op for the same project); the Worker `StorageGate` class dispatching the faces gate (it imports `cloudflare:workers` and cannot run in unit tests). Four real gaps were found this way and closed with tests: a split leaving the old keys on the first half, a drag committing on every input event, a trimmed-away key drawing a marker at the clip start, and the vertical origin for pictures taller than 9:16.
- Bugs I made and fixed on the way: a React updater read for a result (it would always have said "no longer in the timeline"); a button named "Fit" clashing with the timeline's zoom Fit; text containing "9:16" (a test guards that the ratio selector, Session 17, is not shown early); an invalid face box in a test fixture.

## Decisions (Session 14)
- "Speaker tracking" is FACE tracking: it follows the largest steady face. There is no voice or lip data, so with two people it does not know who is talking. The button says "follows the main face".
- Fill is opt-in (Auto-reframe, or "Fill the frame"); nothing changes for current projects.
- Horizontal panning only. A picture taller than 9:16 is cropped top and bottom, centred. Punch-in zoom is Session 20; per-ratio keys are Session 17 (the keys will need to become one set per ratio).
- Linear moves between keys; the planner puts eased ramps into the keys it writes.
- Auto-reframe acts on the SELECTED clip only (else the clip under the playhead), and reuses a track that already exists; there is no "analyse again" button yet.
- The crop moves in whole output pixels (1 px steps with `exact=1`; a slow-pan test checks it). Crop positions are worked out per output frame, after the frame-rate filter.
- The tiny detector at input 416: it found a face from about 12% of the picture's height (16% at input 320, 9% at 512 with low confidence), about 140 ms a frame on one core. Measured on ONE portrait. A smaller face, a profile or a hidden one gives "no face" for that frame and the camera holds.
- No stage dragging yet (drag the picture to set a key); the slider, nudge buttons and key list do the job.
- The picture is enlarged when a landscape video fills a tall frame, so it looks softer; the panel says so.

## Not verified (Session 14)
- ANY real footage. Faces in your clips (glasses, hands, turning away, two people, a dark room), whether the camera feels smooth or jittery to a person, and whether the constants in `REFRAME_TUNING` suit you.
- The container image: the Dockerfile now installs the detector packages next to the bundle, and I ran the same layout by hand (clean folder, same pinned versions, the production esbuild settings): it loads and finds the face. Docker itself was not run here. Face finding takes about 7 minutes for a 10-minute clip on one core in this sandbox; the container's speed and the Cloudflare Containers time limit for a job that long are unknown.
- The migration on the real database; the Worker `StorageGate` dispatch for the faces gate; the three new Worker routes against real Supabase row-level security.
- Safari and phones. The preview shows a wrong crop for at most one frame at a cut between a Fill clip and a Fit clip (the next picture is positioned on the next animation frame). The export is exact.
- The face model's licence for its TRAINED weights (the code is MIT; the training-data terms are not stated by the package).
- The planner's numbers (`inCrop` 95%+, direction changes) are my targets, not measured standards.

## Your checks (Session 14)
1. Run `supabase/migrations/20261219000100_faces_jobs.sql` on staging BEFORE deploying.
2. Rebuild and deploy the container image (it now installs TensorFlow.js, about 330 MB of node_modules), Worker and web together. Watch the first Auto-reframe on a long clip for the job time and for a timeout.
3. On your own machine, run `pnpm --filter @reelwright/media-worker reframe-report -- your-clip.mp4` on three to five of your real clips (one steady talker, one who moves, one with two people if you have it). Send me the printed numbers and tell me what the green window in the debug video does wrong. That is the real "done when" for this session.
4. In the app: upload a landscape clip, press "Fill the frame", move the position slider at different times, press Auto-reframe, press Play. Export, and compare the finished file with the preview. Try Undo after Auto-reframe (one step), and Whole picture.
5. Open and export an old project that has no reframe: it should be exactly as before.
6. Decide whether you accept the face model's weights licence, or send me another model (YuNet is MIT but its file is stored with Git LFS on a host the chat could not reach).
## Done (Session 13)
- Data model (core/types.ts, music.ts, document.ts): `Project.music` is `null | { assetId, gainDb, duck: { on, amountDb } }`. Whole dB; gainDb -40..0 (default -18), duck amount 0..30 (default 12). Optional in saved documents; `documentAssetIds` includes the music asset. `DOCUMENT_SCHEMA_VERSION` unchanged. An old Worker would drop the field: deploy Worker, container and web together.
- Ducking (core/music.ts): `speechSpans` = every surviving word on the timeline through the time map; `duckBlocks` joins speech across pauses under 600 ms; `createMusicGain` / `sampleMusicGain` give ONE curve (music level, duck, 1 s fade-out) used by the export and the preview. Ramps: starts falling 150 ms before a block, fully down at its first word, rising from its last word, back in 300 ms. These numbers are tunable constants (`DUCK_TIMING`), not measured.
- Plan (core/export.ts): `ExportPlan.music` carries the asset, levels and the duck blocks, so the container needs no project. The parser checks ranges, order, a 600 ms gap between blocks, and that the music file is not also a clip.
- Assets: kind `audio` (mp3, m4a, wav, ogg; 50 MB; 10 min). The kind follows from the extension. Migration `20261217000100_audio_assets.sql` adds `assets.kind`, widens `ext`, and requires kind and ext to agree (db tests run it in PGlite).
- Worker: upload, playback (an audio asset returns `audioUrl`, not a video), no transcription of music (`not_a_clip`), document save checks the music is an audio asset of the project and no clip is one (only when the document has music), export start and run check each input's kind. Consumer sends `kind: "audio"` to the container and stores no picture size for music.
- Media worker: `processMusic` (stereo 48 kHz AAC copy and waveform, no proxy; a cover picture is dropped; a video or a file with no sound is refused). Export: the curve is written as raw 1 kHz float, multiplied into the music with `amultiply`, mixed with `amix` (no normalising), then loudness is measured on the mix. Self-test covers the new filters and all eight templates.
- Web: Music panel in the inspector, music upload and list in the Media tab, music lane (with duck marks) under the clips, preview through a separate `<audio>` element that follows the player clock and uses the same gain curve. Each change is one undo step and is autosaved.
- Templates: Impact Stack, Editorial Serif, Lime Bar, Typewriter, Hand Marker (names and looks are mine). New OFL fonts: Anton, DM Serif Display, Space Grotesk, Space Mono, Caveat Brush (latin subset, @fontsource 5.3.1, licences beside them). Tests check contrast of text on its outline, box or highlight (at least 4.5), that all eight differ, and that the first three are exactly as Session 7 shipped them.
- Bugs found by the new tests and fixed: Impact Stack painted about 4 px above its own block (line height 1.05 to 1.14); the music path returned without `await`, so its temp folder was deleted before FFmpeg ran; the level clamp let NaN through.
- Tests: core 266, media 29, templates 114, db-tests 34, workers 141, web 191, renderer 71 (browser-match runs with RW_CHROMIUM), media-worker pipeline 11, gate 7, clicks 1, audio 4, music 9, export golden 13. Browser (real Chromium): 4 new specs in e2e/music.spec.ts.
- Mutation check: about 80 deliberate breaks across core, media, Worker, media worker and web. All caught, except two redundant guards on purpose: the cap on the number of duck blocks (a plan cannot hold more than the duration limit allows anyway) and the media worker's own "music is also a clip" check (core's plan parser refuses it first).

## Decisions (Session 13)
- A track shorter than the video stops (no loop). Longer is cut at the end. Music starts with the video; there is no offset yet.
- Music is mixed after noise reduction (denoise is for the voice) and before loudness.
- Ducking is decided only by word times, not by listening to the sound.
- The preview is an approximation (browser timers and volume); the export is the exact one, and the panel says so.
- Music is your own upload only. The UI says to use music you have the right to use; nothing about licences is stored.

## Not verified (Session 13)
- How the music and the ducking SOUND on real music and real speech. The tests use a 1000 Hz "voice" and a 200 Hz "music" tone and measure single-frequency levels.
- The ducking constants (150 / 300 / 600 ms, 12 dB) on real speech.
- Safari and phones (audio autoplay rules, the element's volume steps).
- The migration on the real database; Cloudflare Containers reading the second input file.
- All 19 browser specs pass in the sandbox Chromium (15 older, 4 new). The web suite had one timeout once under heavy parallel load; it passes alone and in repeated full runs.

## Your checks (Session 13)
1. Run `supabase/migrations/20261217000100_audio_assets.sql` on staging BEFORE deploying. The project page now selects `assets.kind`.
2. Deploy Worker, container and web together.
3. Upload an mp3 in the Media tab: it should go Preparing, then Ready, and appear under Music in the inspector. Try a video renamed to .mp3 (should fail: "not an audio file") and a 60 MB file (too big).
4. Choose it, press Play: the music should come in with the video, drop under your voice and come back in the pauses. Try the level, "Lower by" and the tick box.
5. Export and listen to the finished file with headphones: is the music clearly lower under speech, does it come back too slowly or too fast, any clicks? Tell me what to change in DUCK_TIMING.
6. Cut a sentence out: the music should come back where it was cut.
7. Check all eight templates in the preview and in an export (look for clipped letters; Impact Stack and Hand Marker are the tallest).
8. A track shorter than the video should stop, not loop.

## Done (Session 12b)
- Tokens (apps/web/app/tokens.css): the only place colours, type and spacing are defined. Dark (default, lime accent) and light use the same names. globals.css has no colour of its own (a test enforces that, except the black behind video).
- Themes (lib/theme.ts, app/theme-switch.tsx): System (follows the device, also while open), Light or Dark; the choice is kept in localStorage; a tiny script in <head> sets the theme before first paint. Blocked storage still works (the choice lasts until reload).
- Layout (app/project/editor.tsx, globals.css): top bar (home, project name, save state, Script / Timeline / Split, Undo, Redo, Theme, Export), left column (tabs Script | Media), centre preview (always on), right inspector (Caption style, Sound), timeline below with toolbar. Export opens the export panel as a drop-down from the top bar. Wide screens (1100 px and up) are one fixed-height editor and each panel scrolls itself; narrower screens stack in one column (the real phone layout is Session 28).
- Views: Split = everything; Script = timeline hidden; Timeline = script hidden and a taller timeline (the preview gets smaller there, about 200 px high at 1280 x 800). The preview and inspector are in all three; the player is never rebuilt when you switch.
- Timeline zoom (lib/zoom.ts, timeline.tsx): slider 1x (Fit) to 8x and a Fit button; zoomed, the strip scrolls sideways and keeps the playhead in view. Zoom is a view setting, not saved, and changes no clip or caption.
- Speed buttons: 0.5x, 1x, 1.5x, 2x on the existing player rate.
- Moved, not changed: the word buttons, clean-up and the script are in the left column; caption template, letters and punctuation and the two sound options are in the inspector (CleanupPanel's sound settings are now `AudioPanel`); Split clip and Remove clip are the timeline toolbar. The page's upload and clip list is the Media tab (`media` prop of Editor). Keyboard shortcuts are untouched.
- Left out on purpose (the features do not exist yet): Hook card, sound and beat card, safe zones, the 9:16 / 4:5 / 1:1 switch, Share, the command bar, B-roll, music and SFX lanes, scopes, the left icon rail.
- Fixed on the way: the caption selects now use real for/id labels. Playwright's label lookup also reads the option text inside a wrapping label, so "Template" matched three selects and the second browser spec could not run.
- Tests: web 170 (was 88), total 762 passed, 4 skipped. New: contrast in both themes (reads tokens.css), theme logic and switch, views and zoom helpers, layout UI (views, speed, zoom, export, media, keys in every view, follow-the-playhead), and 13 browser tests.
- Mutation check: about 55 deliberate breaks in tokens, theme, views, zoom, the editor and the timeline. All caught, except one on purpose: the zoom slider's own clamp (a browser slider cannot send an out-of-range value, so the clamp is a second guard).

## Browser (Session 12b)
- The sandbox had Chromium 1243 (headless shell) in /opt/pw-browsers, not the version Playwright expects. `PW_CHROMIUM=<path to chrome-headless-shell>` in the environment makes playwright.config.ts use it; leave it unset on a normal machine or in CI.
- Run: build with the NEXT_PUBLIC_* values from .github/workflows/browser-check.yml, then `pnpm --filter @reelwright/web e2e`. 15 tests pass: the two Session 6 and 7 specs (their first real run) and 13 new ones in e2e/layout.spec.ts.
- e2e/layout.spec.ts measures real geometry at 1280 x 800, 1440 x 900 and 1280 x 720: three columns side by side, timeline below and inside the window, no page scroll, the preview whole and 9:16, controls reachable, each view. It also checks both themes, speed, zoom following the playhead, the export panel, the Media tab, and the contrast of every visible piece of text on the colours really painted (open panels, a cut word and a split included). Screenshots go to apps/web/test-results/layout/ (not committed).
- Found by it and fixed: in Timeline view the preview was only 177 to 214 px high; the top row is now 54 percent of the window.

## Decisions (Session 12b)
- Left column has two tabs, Script and Media; the mock's icon rail waits for features that exist. Below 1100 px the editor stacks in one column. Accent lime is #c8f53c (sampled from the mock); in the light theme text and outlines use a darker olive (#4d6b00) and the lime stays as a button fill with dark text.
- Speed: pausing puts the speed back to 1x, as the K key always did. So 1.5x lasts until you pause. If you want it to stay, say so; it is a small change.
- Export is a drop-down in the top bar, not a panel in the inspector.

## Not verified (Session 12b)
- Safari and Firefox, a touch screen, and any real phone. Only headless Chromium 1243 was used, with a fake backend and a test video (colour bars), not your footage.
- Widths other than 1280, 1440 and the 1280 x 720 case; the stacked layout under 1100 px was not looked at in a browser.
- Real project names, long scripts and many clips: the layout was seen with one short clip. A long script scrolls inside its panel by design; not tried with hundreds of words.
- Drag and drop reorder and pointer trimming (still open from Session 12; a browser is now available, so this can be tested next).
- Flaky under load: in ONE full `pnpm test` run (all packages at once) two editor-ui tests ("autosaves the split" and the templates DONE WHEN) hit their 4 s wait and failed; the same tests passed on the next three runs (web alone twice, full once). They were not touched by this session; if it repeats on your machine, raise `asyncUtilTimeout` in those test files.
- The look of the export panel in a finished state (download links): only the failed state was seen in the screenshots.

## Your checks (Session 12b)
1. Open a project on your real machine at 1280 and 1440 px wide, in Chrome and in Safari, with your own footage and a long script. Look for: three columns side by side, the whole preview, the timeline at the bottom, no page-level scrollbar.
2. Press Script, Timeline and Split in the top bar. The preview and the right column must stay in all three.
3. Click 0.5x, 1.5x, 2x while playing; pause and notice the speed goes back to 1x (decision above).
4. Zoom the timeline with the slider, press play, and see that the playhead stays in view; press Fit.
5. Switch Theme between System, Light and Dark; reload; it should keep your choice. Set your computer to dark or light with Theme on System and see the page follow.
6. Press Export in the top bar, make an export, and look at the finished state (download links) in both themes.
7. Check the old keys once in the new layout: Space, K, L, J, Enter, Backspace, Delete, S, Alt+arrows on a clip, Ctrl+Z and Ctrl+Y.
8. If you want speed to stay after pausing, or the Timeline view to give the preview more room, say so.

## Done (Session 12)
- Core (packages/core/src/timeline.ts, snap.ts): `splitClip`, `trimClip`, `nearestTrimToken`, `rippleDeleteClip`, `reorderClip`, `dropIndex`, `splitTokenAt` (the S key), `captionSyncProblems`, `snapPoints`/`snapTime` (80 ms tolerance). All pure, one undo step each. When an operation cannot be done it returns the SAME project and a reason (`TIMELINE_MESSAGE`).
- Saved format: `Clip.spanStart?` / `Clip.spanEnd?` (source ms), optional, no migration, `DOCUMENT_SCHEMA_VERSION` unchanged. They reach only into the silence next to a clip's own tokens (validated). Needed because silences under 200 ms have no token: without them a split between two words would drop that silence and move every later caption. As with Clip.tightened, an OLD Worker drops unknown fields from the whitelist, so deploy the Worker, media container and web app TOGETHER.
- Split is exact or refused: it tries two boundaries and PROVES the merged source spans are unchanged before accepting. Cuts and shortened pauses go to the clip they sit in. Export of a split project is identical (touching pieces play straight through), tested.
- Captions: a clip start always starts a caption, so a split inside a caption breaks it there, the same result as Enter on that word. No break flag is stored, so reused lines are not touched.
- Trim moves a clip edge to any token of the same video, inside or outside the clip. Cuts and shortened pauses outside the new range are dropped (Undo brings them back).
- UI (apps/web/app/project/timeline.tsx, lib/timeline.ts): a strip of clip blocks as wide as they play, caption ticks, playhead. Click selects and seeks (snaps to clip edges and caption starts). S splits at the playhead; Delete on a selected clip removes it and closes the gap (Delete in the script still cuts words); Alt+Left/Right or drag reorders; trim handles by drag or arrow keys, one word edge at a time. The last clip cannot be removed. Buttons for split and remove too.
- "Done when" test (packages/core/test/timeline.test.ts): 400 random sequences of split, trim, delete, reorder, cut and shorten-pause. After EVERY operation the project is valid and captions are locked to the time map (words at the time-map time, in order, no overlap, inside their clip). Split: nothing moves (duration and every word time equal). Other clips: captions unchanged relative to their clip. Reorder, delete: same, and lengths add up. Run it harder with `FC_SCALE=20`.
- Tests: core 246 (was 218), web 88 (was 72); total 680 passed, 4 skipped (Chromium, as before). Typecheck clean, `next build` fine.
- Mutation check: about 17 deliberate breaks in core and 11 in the UI. Every one is caught now except those listed under "Not verified".

## Decisions (Session 12)
- Feedback half skipped, Session 11 left for you (you said OK to this).
- Trim handles may extend into neighbouring words (that adds words to the captions).
- Splits only at token edges (word or pause edge), not mid-word.
- A split is refused (note "timing_would_change") where it cannot be exact: right next to a cut where there is no silence to spare, because the cut's 40 ms fade lives inside the cut word. Pick a spot one word further on. A split between two cut words is refused ("between_cuts").
- Trimming does not remember cuts that were trimmed away; use Undo.

## Not verified (Session 12)
- Drag and drop reorder and pointer drag trimming: only the keyboard paths and the pure functions are tested. Real Chrome and Safari (and touch) not tried. The pointer-to-time maths uses block widths, which jsdom reports as zero.
- No waveform on the strip (needs the waveform data from the API; not built).
- Playing across a split in a real browser (touching pieces should play straight through; tested in the player logic only).
- Hold of the last caption before a split at a spot that is not a caption start can end up shorter, since a clip end limits the hold. Sync is checked, the hold length is not.
- Two mutations survive on purpose: the "not while previewing a clean-up suggestion" guard (buttons are disabled then, key path untested) and snapping on click (needs real layout).
- Everything from Sessions 9 and 10 that was listed as not verified.

## Your checks (Session 12)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: 680 passed, 4 skipped without Chromium.
2. Deploy Worker, media container and web app together (new optional clip fields).
3. On a real clip: play, press S in the middle of a caption, check the caption breaks there and nothing else moves; play across the join and listen for a click or jump.
4. Drag a trim handle on desktop Chrome and on your phone; it should land on word edges. Drag a clip to a new place; Alt+arrows too.
5. Split next to a cut word. Is the refusal message clear, or should it pick the nearest allowed spot for you?
6. Export a project with a split, a reorder and a trim; compare with the preview.
7. Session 11 is still to do, then Session 12's feedback half: put five creators' notes in docs/FEEDBACK.md (template inside).

## Done (Session 10)
- Review before anything changes (apps/web/app/project/cleanup-panel.tsx): "Clean up fillers and pauses" lists suggestions with a tick box and a Listen button each. "Remove N ticked" is ONE undo step. Nothing is saved until then; Listen plays the clip with that one suggestion applied and saves nothing.
- Fillers (packages/core/src/cleanup.ts): um, uh, er, erm and drawn-out spellings (umm, uhh, uhm), also "Um,". Not proposed: like, you know, "ER" in capitals, "uh-huh". `SWAHILI_FILLERS` is an empty list on purpose (SPEC 6: real recordings only). Removing a filler is the same cut as Session 9 (`clip.removed`), so one click on the crossed-out word restores it.
- Pauses: new `Clip.tightened` (ids of pause tokens). The whole silence between two kept things (surviving words or held pauses), including the pauses around a cut filler, plays at most 250 ms: 125 ms after the word before and 125 ms before the word after. At the very start or end of a clip, 125 ms next to the word. Never inside a word; the cut only ever takes from the silence. Pauses already within 50 ms of the target are not suggested. In the script a shortened pause shows "2.0s → 0.25s"; one click gives that silence back (`restorePause`). A pause that has a cut filler inside can end a little under 250 ms when the real quiet around the filler is shorter than that.
- Held pauses: click any pause to hold it (clean-up skips it); click again to let go. `Token.hold` already existed. Keyboard: Enter/Space on a focused pause click it.
- Sounds that are not words: new transcriptions automatically hold any pause that overlaps a sound event (laughter etc.) by 100 ms or more, because pauses come from word times and a laugh would look like silence. Transcripts made before this session are not changed.
- Loudness and noise reduction: project setting `audio: { loudness, denoise }` (absent = loudness on, denoise off), two tick boxes in the editor, saved and undoable. EXPORT ONLY: the preview plays the original sound (the editor says so). Loudness is two-pass `loudnorm` to -14 LUFS (true peak -1.5), skipped for silent sound. Noise reduction is FFmpeg `afftdn` (nr 12, floor -50 dB), no model file, no licence issue. The filter delays sound, by 25 ms in FFmpeg 6.1; the exporter measures the delay with a test click in the container's own FFmpeg and trims it, and fails the export rather than ship sound that may be out of step with the picture.
- Export in batches (packages/media/src/ffmpeg.ts, apps/media-worker/src/export.ts): 40 pieces per FFmpeg run, each with its own caption frames, final-quality picture and uncompressed sound; then one sound file (batches crossfaded exactly as pieces are), loudness, and the pictures joined without re-encoding. Piece limit raised from 300 to 1500. Sound lengths are now whole samples, not rounded milliseconds. One 20-minute deadline for the whole export.
- Saved format: `Clip.tightened?`, `Project.audio?`, `ExportPlan.audio?`, all optional. No migration, `DOCUMENT_SCHEMA_VERSION` unchanged. The API rebuilds documents from a whitelist, so an OLD Worker would silently drop the new fields: deploy the Worker and the media container together with the web app.
- Tests: media 21, db 30, core 218, templates 90, workers 126, renderer 52 (+4 skipped), web 72, media-worker 27 = 636 (was 611, which counted the 4 skipped). Typecheck clean; `next build` and the media-worker bundle plus smoke test pass.
- Real-FFmpeg checks on invented sound: quiet clip comes out at -14 LUFS within 1 (and unchanged with loudness off); silent clip survives; noise reduction takes about 11 dB off steady noise, leaves the tone within 1 dB and the onset within 5 ms; 100 cuts (three batches): every frame present at 1/30 s steps, sound length right, no click at any join (tone detector). Golden-frame and Session 9 click tests still pass.
- Mutation check: 10 deliberate breaks (padding size, held pauses, restore, plan audio, document parser, duplicate clip, the "ER" rule, the laughter hold, listening with ticked fillers, pause button keys). One survived (copying shortened pauses when a clip is reused); that test now exists and catches it.
- Measured here (1 CPU): a 60 s 1080p export with 120 cuts, loudness and noise reduction took 125 s and FFmpeg peaked at 1.2 GB (the container has 8 GiB).

## Decisions (Session 10)
- Defaults: loudness ON, noise reduction OFF. This also changes future exports of existing projects (they get loudness).
- Preview sound is the original; loudness and noise reduction are export only.
- 250 ms target, 125 ms per side, 50 ms minimum saving, 100 ms overlap for a held sound: constants in one place each (quiet.ts, cleanup.ts).
- Pauses are suggested as if the ticked fillers were already cut; unticking a filler can change the pause suggestions.
- Captions break after a pause over 350 ms measured on the timeline (Session 3 rule), so shortening a long pause to 250 ms can join two captions that a pause used to separate. Break flags you set are kept.
- "like", "you know" and other sometimes-fillers are not proposed.

## Not verified (Session 10)
- Everything on real speech. All sound tests use tones and generated noise: whether the suggestions and the shortened pauses sound natural, whether afftdn at these settings is good on your phone clips, and whether -14 LUFS with a -1.5 dB peak ceiling sounds right.
- Whether scribe_v3 really returns "um" and "uh" as words and sound events with usable times (the adapter was never run against the live API).
- Listen and the preview in a real browser, Chrome and Safari. Pieces shorter than about a second may not be ready in time for a gapless swap, so dense cuts may fall back to a seek and stutter in the PREVIEW (the export is unaffected).
- Debian's FFmpeg 5.1 in the container (tests ran FFmpeg 6.1): `loudnorm`, `afftdn`, `acrossfade ns=` and the delay probe. CI's selftest now checks the filters exist.
- Export speed on long clips: a 10-minute clip is about 10 times the measured 60 s case.
- The renderer's browser-match tests (4) were skipped here: the sandbox Chromium is the wrong version. CI runs them. This session did not change the renderer.

## Your checks (Session 10)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: 636 passed, 4 skipped if Chromium is missing (all pass on CI).
2. No migration. Deploy the Worker, the media container and the web app TOGETHER. Confirm CI is green, especially the container-image job's /selftest.
3. Transcribe a NEW rough clip (um, uh, long pauses, a laugh if you can). Open "Clean up fillers and pauses". Do the fillers listed match what you hear? Is anything listed that is not a filler? Is a laugh or a deliberate silence listed as a pause? (It should show as held.) Tell me missed Swahili fillers and I will add them.
4. Press Listen on three suggestions. Does the cut sound natural? Untick one and Remove the rest. Click a crossed-out word and a shortened pause: do they come back exactly? Undo: does it undo the whole removal?
5. Hold a pause by clicking it; reopen the list: it is not suggested.
6. Export with loudness on and noise reduction on, then off. On your phone with headphones: is the level steady and about as loud as other reels? Is the noise reduction better or worse than the original? Any click, clipped word start or sound out of step with the lips or captions?
7. Time a 5-minute export with many cuts and tell me the minutes. If it nears 20 minutes I will change the batch size or the instance.
8. Tell me the first thing in the pause or filler list that looks wrong on a real clip; every threshold is one line.

## Done (Session 9)
- Cut and restore in the script: click a word, Shift+click another to pick the stretch between; Delete or the "Cut" button cuts the picked words (or the word being spoken) and the pauses between them. A cut word shows crossed out; one click on it brings back the whole unbroken cut. "Bring all cuts back" restores everything. Everything is undoable and autosaved. (apps/web/lib/cuts.ts, editor.tsx)
- Time map (packages/core/src/timemap.ts): each side of a cut keeps up to 40 ms of the cut (never more than a quarter of it per side, so at least half of any cut is really removed; none at the very start or end of a clip). Padding only shrinks a cut, so it can never trim a word that stays. Neighbouring cut words are now one cut together with the short silence between them (before, a sliver of that silence stayed behind each pair).
- Crossfade: every join that is not "plays straight on" gets 15 ms: `tail` ms of sound after the end of one piece and `lead` ms before the start of the next. The timeline and every word time are exactly what they were without it. Constants CUT_PADDING_MS and CROSSFADE_MS in one place.
- Export: the plan carries `lead`/`tail` per segment (old plans without them read as 0). FFmpeg joins the sound with equal-power `acrossfade` of exactly tail+lead ms, 5 ms fade at the very start and end; the picture is still hard cuts. The picture is put on whole-frame timestamps before the caption overlay: without this the overlay sometimes paired a picture frame with the previous caption frame (found by the golden test when padding made gaps between captions).
- Preview: a second, parked video element is made ready for the next piece and swapped in at the cut (with a 15 ms volume blend) instead of seeking; if it cannot be made ready, or the browser refuses to play it, it falls back to the old seek.
- Tests: 611 (was 580). media 15, db 30, core 206, templates 90, workers 125, renderer 56, web 66, media-worker 23. Typecheck clean.
- "No clicks" check: five invented tones (180 to 1100 Hz), five cuts each, through the real export: with the crossfade 0 clicks; the same cuts without it click every time (the control).
- Mutation check: 23 deliberate breaks; all caught except one that I judge equivalent (picture trimmed to the real start vs showing the frame that is on screen 0-8 ms before it: both are within the half-frame limit of Session 8).

## Decisions (Session 9)
- 40 ms padding, 15 ms crossfade, hard video cut (SPEC says audio crossfade only). Preview and export use the same padded pieces.
- Where two cuts are separated by a word that stays, its silences stay.
- Preview crossfade uses timers on two media elements, so it is approximate; the export is the exact one.

## Not verified (Session 9)
- The preview swap in a real browser (Chrome, Safari): only the controller logic is tested, with fakes, plus the editor in jsdom. Safari may refuse to play the parked element without a tap; the fallback is a seek, as before.
- Whether the crossfaded joins sound clean on real speech: the test uses pure tones. Everything from Session 8's "not verified" list still stands.

## Your checks (Session 9)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: 611 green.
2. No migration this time. Redeploy staging as usual.
3. Open a project with a transcript. Click a word, Shift+click a word three words later, press Delete. Play across the cut in Chrome and in Safari: no stall or jump at the cut? Click a crossed-out word: it comes back? Undo works?
4. Export that project and play the MP4 on your phone with headphones. Listen at each cut on five different clips (speech): any click or pop? Is the beginning of the word after a cut intact (not clipped)? Tell me the cut and the clip if not; padding and crossfade lengths are one line each.
5. Check a caption at a cut in the exported MP4: it still changes on the beat.

## Done (Session 8)
- packages/core/src/export.ts: `buildExportPlan` (pure data: segments from the same time map, captions from `deriveCaptions`, captionStyle), strict `parseExportPlan`, limits (15 min, 300 segments, 20,000 captions, 4 MB plan), `frameSchedule` (each segment = whole frames; captions drawn at the plan time of each frame so rounding never builds up), `toSrt` / `toVtt`.
- packages/renderer/node (`@reelwright/renderer/node`): font registration and a frame generator using the SAME `drawCaption` as the preview, on `@napi-rs/canvas`.
- apps/media-worker: `POST /export` (renders 1080x1920 H.264/AAC, letterboxed, from original uploads, `removed` words cut), `GET /selftest`. The container gets no URLs or credentials; the storage gate has exact per-job read/write lists and the export can write only `export.mp4`.
- apps/workers: `exports` API (start with expected version, list, retry, signed downloads), queue consumer with up to 3 attempts for temporary errors; permanent errors (bad plan, font, timeout, empty, too long, too many segments/captions, invalid project, asset not ready) fail at once. Plan, SRT and VTT are written by the Worker.
- supabase/migrations/20261214000100_exports.sql: `exports` table with a document snapshot (retry renders the same snapshot), one live export per project, owner trigger, select-only RLS, no read access to `document`.
- apps/web: Export panel (start, progress, downloads for video/SRT/VTT, Try again, "the project changed since" note).
- Tests: media 15, db 30, core 191, templates 90, workers 125, renderer 56, web 52, media-worker 21 = 580 (was 497). Typecheck clean.
- "Done when" (golden frame matches preview): media-worker runs real FFmpeg and real fonts and compares exported frames with the shared renderer for all three templates; timing is pinned to one frame at word changes, across 12 short cuts, with source-frame and audio checks. A real-Chromium test compares browser canvas with Node canvas (mean error limit 6, ink box within 1 px) with negative controls (other template, 2 px shift both fail).
- Mutation check: 20 deliberate breaks, all caught after two extra tests (12-cut golden test; API ownership test with a broken data layer; retry error body pinned).

## Decisions (Session 8)
- Letterbox, not crop (matches preview; reframing is Session 14). Export from originals, not 720p proxies. `removed` tokens are hard cuts; padding/crossfade stay in Session 9. SRT/VTT use the template's case and punctuation.
- Known limit: the video can drift up to half a frame per segment from the exact cut times; captions do not.

## Not verified (Session 8)
- Docker image build and the CI `/selftest` step; Cloudflare Container/Durable Object export run and gate; real Supabase migration; R2 presigned download with a file name; Export panel in a real browser; Safari; speed on long clips (raw frames are 8 MB each through a pipe); A/V sync beyond the tested cases.
- The browser-match test skips without a browser; CI now installs Chromium for it.

## Your checks (Session 8)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: 580 tests green (browser test runs if Chromium is installed).
2. Run supabase/migrations/20261214000100_exports.sql yourself, then redeploy staging (the container image changes: it now contains fonts and @napi-rs/canvas).
3. Push; confirm CI is green, especially the container-image job's "can render an export" step. If it fails, send the error text.
4. On staging, press Export on a 30-60 s clip with a few cuts. Does it finish? Play the MP4 on your phone: is the caption where the preview showed it, with the same template, and do the words change on the beat?
5. Open the SRT and VTT in a player; check a few cue times against the audio.
6. Time a 5-minute export and tell me the minutes; if it is slow I will change how frames are piped.
7. Press Export, change the project, press Retry on a failed one: it should render the old snapshot and show the "changed since" note.

## Done (Session 7)
- packages/templates (new): the template schema (font, size, colours, outline, box, position, safe zones, case, punctuation, word limits, animation, active word), `validateTemplate` (readable errors), three built-in templates (First Pop Highlight, Boxed Word, Subtitle), the text rules (`displayWords`: case as typed / UPPER / lower / capitalised; punctuation keep / remove all / remove at the end), `resolveTemplate`, `captionOptionsOf` (template limits for the chunker) and `sameStyle`.
- Fonts: Montserrat 800, Poppins 700, Inter 600, all SIL OFL, Latin subset, copied unchanged from the @fontsource npm packages into packages/templates/fonts with their licences. apps/web copies them to public/fonts before `dev` and `build` (`scripts/sync-fonts.mjs`; the copy is git-ignored). `lib/fonts.ts` loads the chosen template's font; the canvas redraws when it is ready, and a message shows if it fails.
- packages/renderer: `drawCaption(ctx, caption, size, template, timeMs)`. Words are placed one by one (needed for the spoken word), wrapped, centred, shrunk to fit the width and the safe zone, then moved inside the safe zone. Draws the caption box, the spoken word (colour or box), the outline and the pop/fade animation. `paintKey` says when a redraw is needed. Same code for preview and, in Session 8, export. `PLACEHOLDER_LOOK` and `CaptionLook` are gone.
- packages/core: `Caption.words` (each visible word with its timeline times), `setCaptionStyle` (changes only `captionStyle`, bumps the version, returns the same project when nothing changes).
- apps/web: Template, Letters and Punctuation pickers. Each choice is one undoable, autosaved edit. The template's limits now feed captions, the script's caption bars, and Enter/Backspace, so all of them agree. Choosing what is already shown is not an edit.
- Saved format: `captionStyle` holds only `{ templateId, case?, punctuation? }`. No migration. Unknown or damaged values fall back to Subtitle.
- Tests: core 172 (+9), renderer 44 (+35, replacing the old 9), templates 90 (new), web 42 (+18), db 22, media 15, media-worker 10, workers 102. Total 497 (was 345). `next build` and the OpenNext (Cloudflare) build both succeed, and the fonts are in the Cloudflare bundle.
- "Done when" is tested at two levels: core + templates (switch through all templates and back after splits and joins; the captions come back exactly; a property test over random edits and switches, also run 20,000 times once), and the real editor in jsdom (switch, the break stays, the words stay, undo walks back, autosave saves only the choice).
- Real pixels: the renderer tests draw each template at 1080x1920 in Node with the real font files and check that nothing is painted outside the block or the safe zone, that the spoken word is yellow or on violet, and that the pop-in starts invisible and settles.
- Mutation check: 25 deliberate breaks (layout, drawing, text rules, resolver, core, editor, player, font loader); all are caught. One survived at first (nothing tested that the caption is redrawn when its font finishes loading); that test now exists.
- Found by the tests and fixed: (1) the box behind the spoken word stuck out past the text block, so on the first or last word of a line it could cross the safe zone; the block now includes it. (2) `trim_end` on `.'…` needed two passes to finish; it now finishes in one. (3) My own split/join property was stricter than core's documented rule about "dead" flags; the test now follows core's rule.

## Decisions (Session 7)
- With no template chosen (every project before this session), captions use Subtitle. Its limits (7 words, 32 characters, 3 s) are exactly the old chunker defaults, so existing projects keep their captions. A test checks this. Change `DEFAULT_TEMPLATE_ID` in packages/templates/src/builtin.ts if you want First Pop as the default.
- The names come from SPEC 7; the looks are my reading of them: First Pop Highlight = heavy UPPER CASE, thick outline, spoken word yellow, quick pop-in. Boxed Word = spoken word in a violet rounded box. Subtitle = plain text on a dark box, punctuation kept.
- What a user can override: case and punctuation only. They stay when the template changes, and "Template's own" goes back. Limits, colours and positions are not editable yet (the schema has bounds for them, so adding them later is safe).
- Safe zones (top 12%, bottom 20%, sides 6%) are ESTIMATES of how much of the screen phone apps cover. No platform publishes one exact figure. They are one line per template to tune.
- The boxed word has no outline (a dark outline inside a coloured box looks dirty).
- Active word = the last word that has started; it stays lit through short pauses until the next word.
- Fonts are the Latin subset (English, Swahili). Other scripts use the system font.
- The chunker balances captions: under First Pop the six words "one two three four five six" become 3 + 3, not 4 + 2, because 18 characters is over that template's ideal of 16. That is the chunker's existing rule, now with the template's numbers.

## Known problems (Session 7)
- NEVER RUN IN A REAL BROWSER. Chrome and Safari have not drawn these templates. The tests use real fonts in Node and a recording canvas in jsdom; they do not prove how the fonts, the pop-in or the colours look on a phone. The new Playwright test (apps/web/e2e) was not run and may itself be wrong on its first run.
- The first caption can flash in the system font for a moment while its font loads, then redraw.
- A template's limits change which captions exist, so a break you set under one template can be "dead" under another (the template would break there anyway). It stays saved and comes back when you switch back; it just looks automatic meanwhile.
- A web test (autosave, from Session 6) failed once in a full parallel run and passed on every rerun since. I widened its wait to 8 s. If it fails again on CI, send me the name.
- Safe-zone fit shrinks the text. A very long unbroken word can still end up wider than the zone at the smallest size (the renderer reports `overflow`; nothing shows it to the user yet).
- Still open from Session 6: letterbox vs crop, Backspace as join, Safari playback permission, split on the first word of a clip, reused lines, transcript warnings.

## Your checks (Session 7)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: all green, 497 tests. `pnpm --filter @reelwright/web build` works (it copies the fonts first).
2. In Chrome, with a transcribed clip: pick each of the three templates. Do they look like what the list above says (First Pop: UPPER CASE, yellow spoken word, pop-in; Boxed Word: violet box on the spoken word; Subtitle: dark box)? Play a few seconds of each.
3. Is any caption hidden behind where your phone's app would put its buttons? Look at the bottom fifth and the top eighth of the picture; tell me what you see on TikTok, Reels and Shorts (these are the numbers I guessed).
4. Set a break with Enter on a word. Switch to another template and back: is the break still there, and are the captions the same as before? Reload the page: is the template still chosen?
5. Try Letters and Punctuation. Does your script text stay exactly as transcribed?
6. Ctrl+Z after a template change goes back to the previous one.
7. Repeat 2 and 4 in Safari (desktop, and your phone if you can).
8. Run "Browser check" under Actions. If it fails, send me the first error (it may be the spec, not the app).
9. Questions for you: do you want First Pop as the default for new projects? Do the three looks match what you had in mind from the names?

## Done (Session 6)
- packages/renderer (new): one caption renderer for preview now and export later (Session 8). `drawCaption(ctx, caption, size, look)` clears the frame, wraps and centres the words, outlines then fills them. The look is a placeholder until Session 7 templates. Works with the browser canvas and with @napi-rs/canvas in Node.
- packages/core: `playback.ts` (which part of the timeline the media is in, when to jump, which caption is up at a time, where a word sits on the timeline, a one-part playlist for a clip with no transcript) and `caption-keys.ts` (`splitAtWord`, `mergeAtWord`: what Enter and Backspace do, with a reason when nothing happens). `buildSourceIndex` can group by clip, so a reused line lights up the copy being played.
- apps/web: ONE player. The video's audio is the clock; a canvas over it shows the caption from the renderer. `lib/player.ts` is the controller (no React, tested with a fake clock), `lib/use-player.ts` wraps it. The clip list's Play button now drives this same player (a clip with no transcript plays without captions). The script shows where every caption starts (a bar; hover says why). Keys: Enter splits at the word being spoken, Backspace joins its caption to the one before, Space play/pause, K pause, L play (again = faster, up to 2x), J back one second, Ctrl+Z / Ctrl+Y as before.
- Playwright: spec, fake backend and a MANUAL-ONLY workflow ("Browser check"). It could not be run here (no browser could be downloaded).
- Tests: core 163 (+17), renderer 9 (new), db 22, media 15, media-worker 10, workers 102, web 24 (+20). Total 345 (was 299). `next build` succeeds.
- The tests were mutation-checked: 4 breaks in core playback, 4 in the renderer, 5 in the controller, 4 in the editor were tried and all are caught. This found two weak spots (a controller guard no test reached, now tested) and one real bug (below).
- Bug found by the browser-like test and fixed: while the script loaded, the editor rendered no video or canvas, and the player attached to them only once, so the preview would have stayed dead. The stage is now always on the page.

## Decisions (Session 6)
- Preview engine: `<video>` as the audio clock plus a canvas for captions (not WebCodecs), as you agreed. The renderer does not depend on this, so it can change later.
- Clip seams: a jump to a different video, or over a cut in the same video, may stutter for a moment. Gapless is Session 9.
- Backspace joins a caption to the one before (SPEC names no merge key). It acts on the caption that holds the word being spoken, not only on a caption's first word. Delete stays free for cuts in Session 9.
- The word being spoken is the chosen word; there is no separate selection. Clicking a word moves the playhead there, so both agree.
- The 9:16 stage shows the video letterboxed ("contain"). The reframe is Session 14, so a landscape clip has black bars with captions over them.
- The page publishes the caption on screen as `data-caption` on the canvas, for browser tests.

## Known problems (Session 6)
- NEVER RUN IN A REAL BROWSER. The editor is tested in jsdom with a fake video clock and a recording canvas: that proves the logic, not Chrome or Safari. The Playwright spec (apps/web/e2e) is untested and may itself be wrong on its first run.
- Safari may refuse to start playback after the Play button in the clip list, because the video link is fetched first and the click's permission can run out. If so you see "The browser did not allow playback. Press Play again." Pressing Play again works. Needs a check.
- One test failed once in the full suite and passed 14 times in a row afterwards; I could not reproduce it. I widened the wait in that file. If a web test fails again on CI, send me the name.
- Opening a project with a transcript fetches a playback link and starts loading the video (metadata only) to show the first frame.
- Video links are reused for 45 minutes; an expired link shows "The video could not be loaded" and retries on the next click.
- Captions use the system font and a placeholder look. Real fonts come with templates (Session 7); export needs the same fonts (Session 8).
- Split and merge on a reused line change both copies (Session 3 problem, still open).
- A caption cannot be split on the first word of a clip, and nothing says "Enter" is available while the playhead is inside a pause (it says to click a word).
- J goes back one second; there is no reverse play. Speed is 1x to 2x only.
- Transcript warnings are still not shown (Session 5).

## Your checks (Session 6)
1. `pnpm install`, `pnpm typecheck`, `pnpm test`: all green, 345 tests.
2. In Chrome, with a transcribed clip: press Play. Do the words appear on the video at the moment they are spoken (watch a few, by eye)? Click a word: does the video jump to it?
3. Click a word in the middle of a caption, press Enter. A bar appears before the word. Play across it: the new caption must start exactly on that word. Press Backspace on a word of the second caption: they join. Reload: your split is still there. Ctrl+Z undoes it.
4. Press Space, K, L (twice), J. Do they do what the help line says?
5. Press Play on a clip in the list: it plays in the same picture. Try a clip you have not transcribed: it plays without captions.
6. Repeat 2, 3 and 5 in Safari (desktop, and your phone if you can). Tell me if you see "The browser did not allow playback".
7. Run "Browser check" under Actions once. If it fails, send me the first error (it may be the spec, not the app).
8. Two questions for you: is Backspace OK for "join captions"? Do you want the video letterboxed or cropped to fill in the preview for now?

## Done (Session 5)
- Backend: transcribe job, raw response kept in R2, transcripts and project_documents tables with RLS, document API with version check.
- Web: Transcribe button with language choice and job errors; script panel (click to jump, highlight, typo edit, pauses, low-confidence underline); autosave; undo/redo.
- Deploy sends ELEVENLABS_API_KEY; staging e2e covers transcription, document save, stale write and second user.
- Tests: core 146, db 22, media 15, media-worker 10, workers 102, web 4.

## Known problems (Session 5)
- Never run against real ElevenLabs, Supabase, Cloudflare or GitHub. The browser check used a fake backend in Chromium only.
- If a save succeeds but its reply is lost, the retry reports a false "changed in another tab"; reloading fixes it.
- Transcript warnings (for example an unexpected language) are stored but not shown.
- The UI check script is not in the repo (Playwright arrived in Session 6, untested).

## Your checks (Session 5)
1. Run the second migration (20261213000200) in staging.
2. Add the GitHub secret STAGING_ELEVENLABS_API_KEY.
3. Push, confirm CI is green, run "Deploy staging"; it must end with every e2e check passing.
4. Transcribe one English and one Swahili or mixed clip. Click ten words: does each jump to the right place?
5. Fix a word, wait for "All changes saved", reload: the fix is still there.

## Decisions
- Session 1 (timing spike) postponed.
- Provisional transcriber: ElevenLabs scribe_v3. NOT YET VALIDATED on our clips.
- Desktop web first. No payments, collaboration or graph editor.
- Session 2: only packages/core was created. renderer, templates, apps/web, apps/workers come in their own sessions. Playwright is added when there is a UI to test.
- Scribe `spacing` tokens are dropped; gap tokens come from word times (200 ms threshold, tunable). Audio events (laughter etc.) are kept in the raw output and in `TranscriptResult.audioEvents`, but are not tokens.
- Time mapping model: a clip plays its source span minus its removed tokens' spans, back to back; clips are laid end to end in sequence order. Silence under the gap threshold is not a token, so it is kept. Segments are half-open: `edge: "start"` = [a,b) for word starts, `edge: "end"` = (a,b] for word ends. 40 ms padding and 15 ms crossfades are Session 9 and will change segment edges only.
- All edit operations are pure (return a new Project, bump `version`). `removed` is kept in token order so cut then restore is exact.
- Scribe adapter: `no_verbatim` is never sent (fillers kept). `secondaryLanguages` is NOT sent to the API (no known parameter); it only produces a warning when the detected language is not main or secondary. Word `conf` = exp(logprob), rounded to 3 decimals.
- Session 3, break flag meaning: `break` on word W is "break BEFORE W". Split and merge act on the word that starts the second caption. A cut or hidden word's flag applies to the next surviving visible word at display time (that word's own flag wins); storage is never moved.
- Session 3, chunker (src/chunker.ts): user flags, sentence end and a pause over 350 ms (measured on the TIMELINE, so cutting a word closes the gap) are hard breaks; `forbid` beats all of them. Between hard breaks, template limits and readability are decided together by a small search (dynamic programming) over break costs: cheap at a pause, after a comma, before and/but/because/na/lakini; expensive after the/to/of/kwa/ya, before of/to, inside numbers ("twenty five", "$ 5,000") and names ("John Smith"). Limits cost far more than any readability cost, so readability never makes a caption longer than the template allows. Defaults: 7 words, 32 chars, 3000 ms, ideal 20 chars (placeholders until Session 7 supplies templates).
- Session 3, split/merge: split on own `forbid` clears it if the chunker then breaks there, else sets `force`; otherwise sets `force`. Merge on own `force` clears it, and sets `forbid` if the chunker would still break; on an automatic break it sets `forbid`. Both do nothing (same project object, reason given) when already in that state or at a clip start. Cursor inside a word snaps to the nearer boundary (first half before the word, second half after).
- Session 3, undo/redo restores content but sets `version` = current + 1, so version never goes backwards (autosave in Session 5 relies on that). No typing coalescing yet.
- Session 3, hand-added words take time from (1) uncovered silence between the neighbours, (2) an adjacent gap token (keeps 40 ms), (3) a share of a neighbouring word's span by character count; in case 3 both words are marked `estimated`. Re-alignment itself is external: `applyRealignment` applies an aligner's answer or failure (failure keeps old timing and sets `timingFlag: "realign_failed"`).
- Added to Token: `estimated?: boolean`, `timingFlag?: "realign_failed"` (not in SPEC 4).

## Decisions (Session 4)
- Worker host: Cloudflare Containers first (your call), Fly.io as the documented fallback. The container speaks plain HTTP (`GET /health`, `POST /run`), so only `apps/workers/src/container.ts` would change. See docs/STAGING-SETUP.md.
- Container sandbox: no internet; its only route out is `http://storage.internal`, handled by the Worker `StorageGate`, which lets it read one original and write three outputs under one job prefix. No credentials in the container.
- Object keys are never stored. They are built from (owner, project, asset, ext) ids by packages/media, so a bad row cannot point at another user's file.
- RLS: users get full CRUD on their own projects and READ-only on assets and jobs. All asset/job writes go through the Worker with the service role, after ownership and limit checks. anon has no table privileges.
- Worker reads (project, asset) use the USER's token so RLS decides; the API also re-checks `owner_id === verified user` (defence in depth, tested).
- Limits (packages/media/src/limits.ts): 2 GB per clip, 10 min, 5 GB per user, 50 clips per project, 4096 px side. Upload URL 15 min, playback URL 1 h. Formats: mp4, mov, webm (container checked by ffprobe, not just by extension).
- Proxy: H.264/AAC, short side 720, constant 30 fps, rotation baked in, +faststart, keyframe each second. Audio: 48 kHz mono AAC, no loudness change yet (Session 10). Waveform: 50 peaks/s, 0..255, JSON.
- Queue: 1 message per job, max 3 attempts; permanent errors (not a video, too long, ...) fail at once, transient ones retry. Only one live job per asset (unique index), so "complete" is idempotent.
- Sign-in: email magic link. Playback and upload use signed R2 URLs straight from the browser (Content-Type is part of the upload signature).
- Web app is deliberately plain (sign in, projects, upload, play). Playwright is still not added.

## Done (Session 4)
- packages/media: limits, keys, job types, ffprobe parser, FFmpeg argument builders, waveform peaks, storage gate (what the container may touch). 11 tests.
- supabase/migrations/20261213000100_core_schema.sql: profiles, projects, assets, jobs, RLS, triggers. packages/db-tests runs the real migration in an in-process Postgres (PGlite) with stand-ins for Supabase's auth schema and roles: 9 tests. Six deliberate policy breaks were all caught.
- apps/workers: API (signed uploads, complete, playback), queue consumer, StorageGate, MediaContainer, PostgREST client, R2 presigning, wrangler config (validated by `wrangler deploy --dry-run`). 35 tests; eleven deliberate security breaks were tried; three survived the first round (the owner re-checks behind RLS and the user-id format check) and are now caught by two added tests.
- apps/media-worker: pipeline (probe, proxy, audio, waveform, upload), HTTP server, Dockerfile. 10 tests, 7 of them run REAL FFmpeg on synthetic clips: rotated phone clip comes out upright 720x1280, variable frame rate becomes 30 fps constant, no-audio clip, junk/HLS/concat files rejected, audio-only and over-long files rejected, keys outside the job prefix refused. `pnpm --filter @reelwright/media-worker smoke` runs the built server bundle against a fake gate.
- apps/web: Next.js app, builds with `next build` and with the OpenNext Cloudflare build.
- apps/workers/scripts/e2e-staging.ts: 18-check staging test (written, typechecked, NOT run) (upload, process, play, tamper, second user locked out).
- CI: FFmpeg install, media-worker smoke, web build, and a container-image job (build, non-root, /health). .github/workflows/deploy-staging.yml: deploys API+container and web, sets secrets, runs e2e. It never runs migrations.
- Total tests now 178 (core 111, media 11, db-tests 9, media-worker 10, workers 35, web 2). The Session 3 note said 105 core tests; the real count was 111.

## Done (Session 3)
- packages/core: lexicon.ts (English and Swahili word lists), chunker.ts, captions.ts (`deriveCaptions`, each caption carries `startReason`: clip_start, user_break, sentence_end, pause, auto), caption-edit.ts (splitCaption, mergeCaption, snapCursor, splitAtCursor, mergeAtCursor, editWordText, applyRealignment, insertWord), history.ts (createHistory, commit, undo, redo).
- Tests: 64 new (105 total): example tests, one minimal test per readability rule, property tests (random projects, 300 to 600 runs each; also run at 15x, three times, clean): split/merge restore exactly, every word in exactly one caption, no overlap, hold at most 250 ms, flags honoured, limits respected, purity, undo/redo round trip.
- The tests were mutation-checked: 12 deliberate bugs in the chunker and edit rules are all caught. It found six readability rules that no test pinned down (each now has a minimal test), a clitic rule that could never fire (a bug, now fixed), and duration overflow rounded to 100 ms buckets so a limit could be missed by up to 99 ms (a bug, now fixed).
- `pnpm --filter @reelwright/core captions -- out/<name>.tokens.json` prints derived captions for a real transcript, with why each starts.

## Done (Session 2)
- pnpm monorepo, TypeScript strict, Vitest, GitHub Actions CI (.github/workflows/ci.yml).
- packages/core: types (SPEC 4), buildTokens, validateProject, clip operations (create, remove/restore, duplicate = reuse, move = reorder, delete), time map (toTimeline / toSource), Transcriber interface, ScribeV3Transcriber + parseScribeResponse.
- Tests (41): tokens/gaps, clip ops, cuts, reorder, reuse, round-trip time mapping (example and property tests), adapter against an invented response.
- scripts/transcribe.ts: real-run script (see README of packages/core usage below).

## Known problems
- Session 4 was NOT run against real Cloudflare, Supabase, R2 or GitHub. The Durable Object container code (src/container.ts) follows the docs and type definitions; wrangler accepts the config, but whether a real job runs inside Cloudflare Containers is unknown. `ctx.exports` and `start({image, instance})` are cast because the installed type definitions lag the docs.
- The Dockerfile was not built here (no Docker daemon in the chat sandbox). CI has a job for it.
- Session 4 uploads use a single signed PUT (R2 allows up to 5 GB). A flaky mobile connection restarts the upload from zero; resumable multipart upload is a later improvement.
- A user can upload up to a file's declared size before `complete` runs; `complete` checks the exact size and deletes mismatches. Objects of uploads that never complete are orphaned until Session 11 cleanup, and their rows count toward quota.
- Deleting a project removes database rows only, not R2 objects (Session 11).
- Rate limiting per user on the API is not implemented (limits are size, quota and count only).
- No resumable job heartbeat: a job whose container dies is retried by the queue (3 attempts), not resumed.
- The web app has no tests beyond error text, and no Playwright.
- `pnpm install` prints an unmet-peer warning from wrangler (wants vitest 4 for an optional feature). Harmless.
- The adapter is written from the public docs, which mostly show the Scribe v2 response shape. It has NOT been run against the live scribe_v3 endpoint.
- CI has not run on GitHub yet.
- Unknown: whether scribe_v3 returns ISO 639-1 ("en") or 639-3 ("eng") language codes. The adapter accepts both for en and sw only.
- Break flags live on tokens (SPEC 4), and a reused line is two clips over the same tokens, so a split or merge in one clip also changes the other clip. If you want a reused line captioned differently each time, the flag has to move to the clip (a data model change). Decide before Session 5.
- Split/merge restore stored state exactly only while a flag is "live" (it changes the result). A dead flag (for example `force` where the chunker would break anyway) comes back as no flag: what you see is restored, only the "user_break" label becomes "auto". Tested and documented.
- The English and Swahili word lists in src/lexicon.ts are from general knowledge and have NOT been checked on real recordings. Sentence-punctuation rules assume punctuation stays attached to the word text (it does in the invented fixture; unconfirmed on the real API).
- A sentence end always breaks (SPEC priority 2), so "Yes. I know." gives one-word captions. That is the SPEC order; say so if you want short sentences allowed to join.
- Filler words (um, uh) are still captioned; filler handling is SPEC 6.
- Hand-added word after a clip's last token extends only that clip.

## Your checks
1. Locally: `pnpm install`, `pnpm typecheck`, `pnpm test`. All should pass.
2. Push and confirm the CI job goes green on GitHub.
3. Put your key in `.env` at the repo root (ELEVENLABS_API_KEY). Run on one short English clip and one Swahili or mixed clip:
   `pnpm --filter @reelwright/core transcribe -- path/to/clip.wav --lang en --lang2 sw`
   Check: it finishes without an error; the language reported is what you expect; the words and gap count look sensible; ten word start times match the audio in Audacity.
4. If step 3 errors with "bad_response", send me the error text (not the transcript). The raw response is in `out/<name>.raw.json`; look at the shape of `words` (fields `text`, `start`, `end`, `type`) and compare with `packages/core/fixtures/scribe-v3-invented.json`.
5. Check ElevenLabs pricing and data terms for your account (SPEC 9 asks for this before first release). I did not check them.
6. Session 3: run `pnpm --filter @reelwright/core captions -- out/<name>.tokens.json` on your real English and Swahili transcripts. Read the output: are breaks at natural places? Tell me the bad ones (text only, no need for audio) and I will tune src/lexicon.ts and the costs.
7. Do not commit `out/`, `.env`, or real transcripts. `.gitignore` already excludes them.

### Session 4 checks (needed before Session 5)
8. Follow docs/STAGING-SETUP.md (Supabase, Cloudflare, GitHub). Run the SQL migration yourself.
9. Push to GitHub; confirm CI is green, especially the `container-image` job (first real Docker build).
10. Run "Deploy staging". Send me the first error text if it fails. If the container is the problem, say so and I will switch to Fly.io.
11. The last deploy step is the e2e check. It must print `E2E OK`.
12. Phone test: upload a clip recorded on your own phone (portrait, with sound) and press Play. Check it plays upright with sound and seeking works. Then sign in as a different user and confirm you see none of it.
13. Open `wrangler tail --env staging` once during an upload and check there are no stack traces or tokens in the logs.
14. Decide the FFmpeg licence question and the data region (docs/STAGING-SETUP.md, last section).
15. Two Session 3 decisions are still open: whether break flags move to the clip (reused lines), and short-sentence joining.

## Section 4 (background jobs) audit, round 1
Fixed: a container could be stopped between two deliveries of one job when the queue was busy; a retried job could
reprocess and then fail a clip that was already ready; a late run could overwrite a newer outcome; a storage blip
while finding faces failed the job for good.
Added: cancel for exports, render progress, output checks for media and face jobs, containers destroyed when given up on.
No new migration. NOT checked against real Cloudflare.
Deploy the Worker and the container image together (the container now writes progress.json).
Open: progress and cancel cover exports only; no hard limit on the number of containers running at once.

## Section 8 (saved documents) audit, round 1
Run migration 20270101000100 BEFORE deploying. Deploy the API Worker first, then the web app (an older Worker would
silently drop the new `excluded` field).
Fixed: B-roll start times, opening moves and splits could make a project that could not be saved; the parser could
throw on hostile nesting and passed NULs and half characters; the cover's video was not checked for ownership;
leaving the editor during a save dropped the newest edit; a refused save stopped saving for good; section names and
held pauses marked an export out of date.
Added: room for about two hours of speech (8 MB); "Videos in this script" with Remove script and Add to script; a warning
from 80% full; a page newer than the server is told so instead of losing fields.
NOT checked against real Cloudflare, Supabase or in a browser.

## Section 11 (automatic edits) audit, round 1
No migration. Redeploy the web app, the API Worker and the media-worker image.
Fixed: moving a line could leave a clip of pure silence that clean-up could not shorten; "don't", "here's" and other
contractions never matched the hook and opening word lists; "Dr." and "..." ended a sentence; half a sentence cut by a
split was offered as a hook; the 7 second limit ignored speed and cuts; a riser or whoosh could land on a cut inside the
line; emphasis missed thirteen to nineteen and suggested contractions and ordinary words as names; a rejected hook came
back after another was used; normWord kept a closing quote and dropped Hindi vowel marks; clean-up was slow on long videos.
Changed: silence with no word left beside it now moves with the line and is shortened (one Undo, or click the pause to
restore it). "Object first" says when it replaces B-roll already on the line.
Also: a template-switching property test failed now and then (it expected a useless automatic pin to come back); test only.
NOT checked in a browser or against real services. The media-worker's ffmpeg render tests were not all run.

## Section 7 (export rendering) audit, round 1
No migration. Redeploy the media-worker image, the API Worker and the web app.
Fixed: on the image's FFmpeg 5.1, every export whose loudness pass ran in dynamic mode (ordinary speech) failed at the
last step, and so did one with more than 100 separate flashes or shakes in a stretch; captions changed colour; exports
peaked above the loudness check's limit; a variable-rate source showed the next frame at a cut; a valid mp3 effect could
fail the export; sounds of 10.0 to 10.1 s were accepted and then refused.
Added: /selftest renders a real export; CI runs the media tests on Debian bookworm.
An untagged standard-definition video is now read as BT.601.
NOT checked: against Cloudflare, or with Debian's own FFmpeg package (tested on upstream 5.1.9 and 6.1); the new CI job
has not run yet. Still to audit: long-timeline memory and time limits, preview against export for effects and reframing,
and the section against SPEC line by line.

## Section 20 (shipping) audit, round 1
No migration. Redeploy the API Worker, the media-worker image and the web app (Deploy staging does all three).
Fixed: a deploy could upload missing or swapped settings, or run ahead of CI and the migrations; the e2e check never
touched the web page or CORS and kept polling after the upload had already failed; new Supabase secret keys were also
sent as a bearer token; the container ignored SIGTERM; a manual deploy:staging would have replaced live settings with
placeholders; the setup guide was out of date.
Added: settings and database checks before a deploy, face detection and stop checks on the image, image dependencies
from a lockfile, pinned actions, job timeouts, read-only workflow permissions, web logs and static file caching.
NOT checked: the workflows on GitHub, the Docker build, the schema check against a real Supabase project, or the browser
check (it now runs on pushes to main).

## Section 1 (database and access rules) audit, round 1
Run migration `20270103000100_audit_claims_retention.sql`, THEN redeploy the API Worker and the web app. Until both are
done no background job can finish. Clips and exports already failed as `timeout` can be tried again afterwards.
Fixed: a claim that worked was reported lost (PostgREST re-applies an `or=` filter to the row it returns), and "is this
still mine?" sent an empty update that matches nothing, so no media, transcription, face or export job could finish; an
older export tried again was deleted by the next sweep; a delete and a save at once could leave the project naming a
missing clip; a paid transcription with no speech left no cost record; the project cap told a stranger whether an
account was full; a long project name could be cut through an emoji.
Added: a contract test (real Postgres and PostgREST) in CI, Supabase's function and sequence grants in the test
database, export documents dropped once nothing can read them (`exports.results_meta` keeps what results need),
indexes for the sweeper, safer function search paths.
Local run of the contract test: `apps/workers/contract/stack.ts` says what it needs; use a throwaway server.
NOT checked: hosted Supabase, Postgres 17 (tested on 16), the new CI job on GitHub, account deletion through Supabase Auth.

## Section 18 (main editor) audit, round 1

Fixed: keys on a focused slider, dropdown, tick box, button or timeline mark act on that control only, and undo still
works from them; Enter and Space press cut words and "Accept all suggested labels"; Delete on a sound or B-roll mark
removes that mark; trim buttons and arrows work on a clip that starts or ends with cut words; Ctrl+K needs a script;
Split and Remove are off while a suggestion is previewed; one undo for a Ctrl+Enter edit; the timeline follows the
playhead when clips overflow at Fit; the caption frame follows a box moved while no caption is on screen; a cancelled
touch saves nothing; the phone menu closes on an outside tap; phone clips keep their 72 px minimum; waveform peaks
(0..255) were read as 0..1 by the hook's sound check.

Built: time ruler, section, caption and voice lanes; "Most words per caption" and "Active word colour"; the chosen
preview speed stays after Pause (K still returns to 1x).

Decisions to confirm: on a Mac the Delete key (sent as Backspace) cuts, and Shift+Delete joins captions; on a screen at
most 820 px high the help line under the timeline is hidden (the same text is under "Keys and tips").

Changed outside the section: `packages/templates` (two new caption style settings), so redeploy the API and media Workers
with the web app. No migration from this work.

Speed: the script is no longer rebuilt on each playhead step and off-screen lines are not laid out. Still not instant on
very long scripts (about 9,000 words).

Not verified: a real Mac, a real phone, Safari, a deployed site.

## Paid AI calls audit (Section 5)

Fixed: a sound "after line N" could land inside the line; an empty ElevenLabs account was reported as a refused key or bad
audio; a transcription that timed out was sent again by itself (up to three billed calls) with no record; command and
voice timeouts recorded no cost; a cut-off or refused model reply blamed the wording; a provider outage used up the day's
commands; an unreadable transcription was not refunded; a dropped second language was silent; untimed first words were
placed at 0 s; OpenAI ran at a higher effort than Anthropic; a mistyped planner model deployed; voice had no length limit.

Built: "Transcribe again" with other languages (the video's script is removed first); voice commands use the project's
languages; the model sees current speeds, effects, sounds and caption choices; new commands: duplicate a line, split a
line, cut one occurrence, words per caption, highlighting, pop, spoken-word colour.

Changed on purpose: a stored "no speech" answer is no longer reused. Pressing Transcribe again asks the provider again
and uses the day's allowance.

Migration: `20270107000100_paid_calls.sql`, before deploying. Redeploy API and web. Not verified against live providers
(including `reasoning_effort` on gpt-6-luna): run `plan-eval` and one real transcription.

## Media intake (audit of Section 6)

No migration of its own. Redeploy the media-worker image, the API Worker and the web app.

Fixed: a picture track that ended before the sound (a screen recording of a still screen) exported short, reported
success, and put every later picture out of step with its sound; a cut past the picture's end failed; clips a fraction
over ten minutes were refused despite the allowance; a short clip whose timestamps start late was called too long; face
positions were stamped up to half a sampling step early; face finding blamed the file when ffprobe could not run; RGB
and BT.601 sources previewed in other colours than they export; an empty sound track was offered for transcription.

Built: processing progress on the project screen ("Preparing… 42%"); the end of FFmpeg's errors is what gets logged;
cover pictures are never mapped as video. Exports now fail, instead of succeeding, if a rendered piece is short of frames.

Face tracks saved before this keep the old timing until faces are found again.

Not verified: real Cloudflare and R2, the Docker image itself, real phone recordings, a browser preview. Rendering was
tested on a conda build of FFmpeg 5.1.2 (no zscale or libvorbis there) and on 6.1.

## Background jobs (audit of Section 4, round 2)

Migration: `20270108000100_background_jobs.sql`, before deploying. Redeploy the API Worker (with its container class)
and the web app.

Fixed: a database blip while a container worked was recorded as an FFmpeg failure; a later delivery could process a
finished clip again and fail it; blips used up attempts; some failures left a container running; a busy queue could
fail healthy jobs (a delivery now waits 20 s for a container, not 10 min); the sweeper loaded whole export documents;
old progress showed on a new attempt; a message delivered twice made two chains.

Built: exports, face runs and media retries that fail on our side give the day's allowance back; a file cannot be
deleted while a waiting or running export reads it.

Known limits: a Worker that dies between passing a wait on and sending the message leaves the row to the sweeper (16
min); two copies of one message running at the same instant both ask the container.

Verified: typecheck; Worker, database and real Postgres + PostgREST contract tests. Not verified: real Cloudflare
(containers have never run there), Supabase, queue behaviour under load, web end-to-end tests.

Your checks, on staging: run the migration; export a long video and watch it finish; cancel one mid-render and check
the container stops; start more exports than Cloudflare will run containers and see what error and refund result.

## Framing and publishing (audit of Section 13, round 2)

Run `20270110000100_result_counted_at.sql` FIRST. Then deploy the API Worker, then the web app, and redeploy the
media-worker image. The Worker goes before the web app: the old one refuses more than 400 crop positions.

Fixed: auto-reframe lost detail on long videos (400 positions for the whole video; now 4,000 per clip and no early
cut); the loop check ignored the end card; "Reframe every clip" overwrote a "Whole picture" set in 4:5 or 1:1; edits that
do not change the 9:16 video marked it out of date and made a second saved result; the cover could be the frame after
the one paused on; auto-reframe claimed to follow a face on a video with nothing to crop; a split that changes nothing
hid a long static shot; a back-dated result re-ran the estimate test; older exports could not be picked for results;
drafts skipped up-and-down framing on videos taller than 9:16; two end cards with words in different places shared one
fingerprint; the player re-sent unchanged values every frame, which could stall the caption checks on a slow machine.

Added: "Face in frame" takes the crop into account; the camera jumps at a cut in the footage and sets off 300 ms early;
a pre-flight item for an end card with nothing on it.

Changed, TELL ME IF NOT WANTED: after its first run the estimate is tested again only when at least half of the newest
20 posts are new; entering a video that has two old result rows removes the extra one.

Known limits: two browser tests (B-roll playing, clip speed playing) fail now and then on a single-core machine, with or
without this change. FFmpeg took 20,000 crop positions on 4.2 and 6.1; the image's 5.1 was not tried.

Not verified: real Supabase, the built media-worker image, a real phone.

## Background jobs (audit of Section 4, round 3)

Run `20270111000100_container_slots.sql` FIRST, then deploy the API Worker. No web or media-worker change.

Fixed: a container that never started used up the job's three attempts; one bad row could stall the exports and upload
sweeps; the sweeper recorded a finished clip's job as `timeout` and refunded it; two copies of one follow-up message
could both reach the container; a transcription's closing write was not retried on the last attempt; queue errors did
not say which job.

Added: a limit on containers working at once (`LIMITS.maxContainers` 20, `maxContainersPerUser` 3; SET THE FIRST TO
WHAT THE CLOUDFLARE ACCOUNT ALLOWS); work over the limit stays queued at no cost; cancelling work that has not run
gives its allowance back.

Known limits: waiting work is not served strictly first come, first served; one user's clips, face runs and exports
share their 3 places. A follow-up delivery that crashes outright (not an error) now waits for the sweeper (16 minutes).

Not verified: real Cloudflare, including what a refused container start looks like there.

## Framing and publishing (audit of Section 13, round 3)

No migration. Deploy the API Worker and the web app together: a project may now hold `wholePicture` on a clip, which an
older build reads as a newer choice.

Fixed: auto-reframe glided through a cut that moved the face only up or down; pacing counted crop movement past the
picture's edge, missed the change from the whole picture to a centred fill, and read a fast pan on a sped-up clip as
cuts; some edits could make a nearly full project unsaveable (`history.commit` now refuses them for every edit and the
editor says so); "Reframe every clip" and the draft hid that the project had no room; the estimate left out posts typed
in since the last test.

Added: "Whole picture" at 9:16 is remembered, so "Reframe every clip" and the draft leave that line alone.

Changed: the estimate is fitted on every counted post; the pass test itself is as before.

Not verified: a real browser, real footage, FFmpeg 5.1, Supabase. In `apps/media-worker` (not touched) only part of the
tests was run.

## Storage access (audit of Section 3)

Run `20270114000100_storage_audit.sql` FIRST, then deploy the API Worker and the web app. No media-worker change.

Fixed: deleting your newest video of a shape also removed the one before it; an upload link could put back a file
after it was deleted, uncounted; cancelling in a second tab removed what the first tab was uploading; joining and
splitting a caption could move an earlier pin (core).

Added: unfinished multipart uploads are aborted when their record goes (also with a project or account); a scan for
files no record claims; storage is set aside for a clip still being processed (a quarter of its size) and for an export
being made; download links replace themselves before they expire; the file as it was sent can be downloaded again;
staging checks for uploads in parts, original downloads and export downloads.

Changed, TELL ME IF NOT WANTED: an upload needs 1.25 times its size free; an export is refused when its estimated size
(1 MB a second at 9:16) does not fit; "used" storage includes what is set aside.

The bucket scan only LOGS until `ORPHAN_CLEANUP` is set to `delete`.

Known limits: the estimates can be exceeded, so the limit can still be passed by a little; a single-piece upload that
starts inside its 15 minutes and finishes after them is only caught by the +24 h sweep.

Not verified: real R2 (the new staging checks have not been run), real Supabase.

## Audit: Automatic edits (Section 11, round 2)

Fixed, each with a test in `packages/core/test/section11-round2.test.ts`:
1. Half a sentence was offered as a hook or opening once its halves were apart, or one was deleted. `sentencesOf` now reads the
   transcript on both sides: only cut words may be missing from a whole sentence. A sentence whose first words were trimmed off
   the start of the video counts as half too.
2. A line with every word cut played its whole silence, and clean-up never offered to shorten it. It is now shortened to 250 ms
   like any pause. Footage that never had words is still left alone. A project that already marked such a pause shortened will
   now play it shortened, so deploy the web app and the media worker together.
3. A declined pause came back ticked when keeping a filler split it. The list now remembers choices per word and pause.
4. Keywords suggested words hidden from the captions.
5. Keywords suggested drawn-out fillers as repeated words.

Not verified: the deployed app; a real recording; the media-worker render tests `audio`, `export`, `music` and `sfx`, which ran
past the sandbox time limit (CI runs them). Still open: any tagged sound event holds the pauses under it (check on a noisy
recording); the Swahili filler and hook lists need real recordings (SPEC 6).

# Storage access (audit of Section 3, round 4)

Run `20270117000100_storage_round4.sql` FIRST, then deploy the API Worker and the web app. No media-worker change.

Fixed: a finished video lost its download and Delete buttons once a newer export of its shape was queued, running,
failed or cancelled; a cleared failed export still said "Try again"; `rippleDeleteClip` reported the wrong `removedMs`
(a core property test failed at random because of it).

Added: choosing an unfinished file on another device continues it (by a fingerprint of its size, start and end; an
upload active in the last 3 minutes is left alone); downloads are named after the project; a failed export's video is
removed at once; a storage removal that fails waits an hour instead of blocking the queue; the home page shows what
each project keeps.

Changed, TELL ME IF NOT WANTED: SRT and VTT now have the same name as the video (players pick captions up that way).

Not verified: real R2, real Supabase, a real browser or second device, the Playwright tests, and the media-worker tests
(that app is unchanged).

## Framing and publishing (audit of Section 13, round 4)

No migration. Deploy the API Worker FIRST or together with the web app: a clip may now hold `followed`, which an older
build reads as a newer field, and the fingerprint rule changed (old keys are still recognised).

Fixed: the video fingerprint ignored "keep this pause" where it changed the timing, and changed for edits that reach no
video (the bar line, a cut word's spelling, a sound whose cut is gone) — it is now built by the code that builds the
export plan; one odd picture moved auto-reframe to another face for good; an emoji left an invisible hashtag; too many
crop positions was reported as too many pieces; the framing panel judged the chosen clip by the video under the
playhead; "90.0 s is 0.0 s over".

Added: auto-reframed positions are marked (`followed`), so a line lengthened afterwards is reported, and "Reframe every
clip" follows it again; the hook's sound check counts the music; the cover title takes the brand's colours.

Known limits: lines framed before this release are not marked, so lengthening them is not reported; the music check
leaves out ducking and loudness normalisation.

Not verified: real footage with the face detector, Supabase, and these new screens by hand in a browser.


## Media intake (audit of Section 6, round 4)

Run `20270118000100_sound_tracks_and_mkv.sql` FIRST, then deploy the media container and the API Worker together, then
the web app.

Fixed: a recording whose picture changed size or pixel format part way was stretched in the preview, and in the export
lost the sound after the change and misplaced captions (every picture read from an upload is now kept at its first
shape, with black bars, without rebuilding the filter graph); an unused longer sound track raised "the end may be
missing"; cut-off music and effect files were accepted silently (WAV, M4A, OGG, and MP3 that states its length);
stereo whose two sides cancel was silent to transcription (one side is now used everywhere); a file with bad data was
retried as a passing fault.

Added: MKV uploads; choosing the sound track of a clip that has several. The choice prepares the clip again (counted
like a retry), keeps the clip usable and its length unchanged, and is used by export and transcription. A transcript
remembers its track, and the screen says when it is from another one.

Known limits: a rotated file that also changes size fails to process on FFmpeg 6.1 (the image's 5.1 handles it); clips
processed before this release have no track list; a sound change that fails while its files are being saved can leave
them mixed ("Prepare the current track again" puts it right); an MP3 with no stated length cannot be checked.

Not verified: real R2, real Supabase, the Docker image, real screen recordings, a real browser, the Playwright tests,
and HDR on FFmpeg 5.1.


## Storage access (audit of Section 3, round 5)

Run `20270121000100_storage_by_project_errors.sql` (any time), then deploy the web app. No Worker or media change.

Fixed: the storage breakdown by project left out clips that failed as `unavailable`; on a slow connection an upload
still being sent looked stopped, so another device could join it and cancel it (the page now says it is sending once a
minute); two files with the same length, start and end had one fingerprint (pieces from between are now read too).

Known limits: the fingerprint samples a file and does not read all of it. An upload begun by another device before this
release is not matched by fingerprint and starts again.

Not verified: real R2, real Supabase, a real browser (including a background tab), the Playwright tests.

## Export rendering (audit of Section 7, round 4)

No migration. Deploy the media container.

Fixed: a file whose sound changed channel count or sample rate part way (recordings joined without re-encoding) was
processed at up to twice its length, and in the export went silent after the change or failed. Such a file is now
found while it is listened to, and its sound is read everywhere from a plain 48 kHz stereo copy that keeps the
original timing (`media-worker/src/steady.ts`). Looped M4A/MP4 music repeated a few ms later each round.

Clips uploaded before this with a changing sound keep their wrong proxy and audio: upload them again.

Known limits: the plain copy takes about 0.7 GB of the container's disk per hour of such a file, twice that while it
is being made.

Not verified: real recordings, Cloudflare, the Docker image itself (checked against FFmpeg 5.1.6 built from source
and 6.1).

## Automatic edits (audit of Section 11, round 3)

No migration. No change to the saved format. Deploy the web app and the Worker together.

Fixed: a hook or opening moved out of a line, and a moment opened from the transcript, began and ended flush on its
words. It now keeps the half of a shortened pause that the split divided (125 ms), otherwise 40 ms, and never reaches
into another word. Spelled-out and hyphenated numbers count for hooks, openings and keywords. A cough, a breath or
background noise no longer holds a pause (newly transcribed videos only), and clean-up says how many long pauses are
held. The Hook lab's first three seconds list whip-pans and triggered effects. Keyword suggestions no longer take the
word after "I." or "..." for a name, or offer grammar words as repeated. A copy of the opening line is not offered as a
hook. Rebuilding an object opening with the same B-roll is no change. Clean-up times are times in the video. Clean-up
suggestions are quicker on long transcripts.

Known limits: deleting or dragging a line on the timeline still joins split pieces flush (the timeline promises that
nothing else moves). The sound labels are matched from general knowledge, not from a real transcript.

Not verified: real audio (nobody has listened to the new edges), real ElevenLabs labels, a real browser, the Playwright
tests, the whole media-worker suite (its opening and click tests were run).

## Web saving and data (audit of Section 15, round 5)

No migration. Deploy the API Worker and web app together (either order is safe).

Fixed:
- Face finding sent its ranges encoded twice, so the Worker never saw them: a recording over the search limit was
  always answered "choose a part", and shorter ones were searched whole.
- A running transcription or face search is now resumed even when the day's allowance is used up.
- A signed-out draft said "Network error".
- Restoring a browser copy too large to save did nothing and hid the offer.
- Browser copies now say whose they are: signing out leaves another person's on a shared browser.
- A lost reply to "Delete my account" is looked into (at once, and at the next visit), so the copies still go.
- Fetching a video to send to another app shows its progress, can be cancelled, and gives up after a minute of nothing.

Already fixed by storage round 4: a failed or cancelled re-export hiding the last video, and the 30-export list limit.

Audits of Section 15 are frozen after this round (five rounds).

Not verified: a real browser, real Supabase (including what `getUser` answers for a deleted account), real storage,
the Playwright tests.

## Section 1 (database and access rules) audit, round 2
Run migration `20270124000100_database_audit.sql` (after 20270123000100), THEN redeploy the API Worker and the web app.
Fixed: the deploy check could not see a skipped or half-run migration that only changes a constraint, trigger, function
body, index or permission; run-out storage holds stayed for ever; a second unreadable-file replacement overwrote the
first set-aside files; a remade transcript kept its old date; `moments` had no owner check; `sound_tracks` had no type
check; trigger functions without a fixed search path; row-level security not forced on four tables; sequence rights left
to the browser roles; two sweeper queries without an index; the contract test's copy of the browser's queries had fallen
behind, and two database methods (moments) were never tried, which fails the contract job.
Added: `schema_fingerprint()`, which `check:staging` now compares with the migrations; `set_aside_history` (five per
project), offered in the editor; tests that the numbers and lists SQL repeats from the code still agree.
Keep in mind: anything changed by hand in the Supabase dashboard on an object the migrations make now stops a deploy,
and the check names it. Extra objects of your own are ignored.
Verified locally: contract suite on Postgres 15, 16 and 17 with PostgREST 14.3.
NOT checked: hosted Supabase, PostgREST 12 (CI covers it), a real browser.

## Automatic edits (audit of Section 11, round 4)

No migration. Deploy the API Worker, the media-worker image and the web app together: a word may now hold `keep`, which
an older build reads as a newer field, and captions break differently where a sentence end was cut away.

Fixed: cutting the word that ended a sentence ("um.") joined it to the next one, for hooks, openings and captions; the
clean-up and the draft cut "um" and "er" in languages where they are real words; a draft refused for size still showed
its report and "Undo draft" took back the step before; the first word of quoted speech was suggested as a name.

Added: what is unticked in clean-up is remembered (a filler stays, a pause is held), and kept fillers can be offered
again.

Known limits: a video already in a project before this release carries no language mark (untick the word once and it is
remembered); an export whose captions change with the new sentence break reads as out of date.

Not verified: a real transcript or audio, a real browser, the Playwright tests, the whole media-worker suite (its
opening tests were run). The refused-draft fix has no screen test.
