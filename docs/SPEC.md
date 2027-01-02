# Reelwright spec (v2)

## 1. Product
Turns rough talking-head footage into a captioned, cleanly cut vertical video.
The script is the timeline. Target user (to test): solo creator speaking English,
Swahili or both. Reliability on real footage comes before features.

## 2. Scope
In v1: upload, transcription, word-accurate captions and templates, script cuts,
filler and silence removal, simple timeline, music with ducking, 9:16 reframe,
burned-in export, SRT and VTT. Desktop web.
Planned after that (section 13, target layout in docs/design/): everything the
target layout shows except what section 13.17 lists as not planned. Order is in
docs/SESSIONS.md.
Out: payments, collaboration, graph editor, extra workspaces, translation,
stabilisation, video enhancement.

## 3. Principles
Words and gaps are the truth for speech. Every automatic decision is visible and
reversible. One caption renderer for preview and export. Sources are never modified.
Looks like a familiar editor.
No invented numbers: a score, percentage or prediction is shown only if it is
measured from the project or computed from real data, and it says which (13.15).

## 4. Data model (integer ms; store source times, derive output times)
    Token  { id, assetId, kind: 'word'|'gap', start, end, text?, conf?,
             break?: 'force'|'forbid', captionHidden?, hold? }
    Clip   { id, assetId, firstTokenId, lastTokenId, removed: string[] }
    Project{ tokens, sequence: Clip[], music, captionStyle, version }
Silence of 200 ms or more is a gap token (tunable). A silent shot is a held gap.
A line reused twice is two clips, each with its own cuts.
All mapping goes through toTimeline(clipId, srcMs) and toSource(timelineMs).

## 5. Captions
Derived runs of surviving words, never stored. Start = first word start, end = last
word end; optional hold up to 250 ms without overlap, with an Exact switch.
Split: clear 'forbid' if present, else set 'force'.
Merge: clear 'force' if present; if the chunker would still break, set 'forbid'.
Split adds exactly one break and Merge removes exactly one: other breaks stay where they
are, and a merge holds even past the template's limits.
Split then merge (and reverse) restores state exactly. Cursor inside a word snaps.
A cut word's break flag and style override apply to the next surviving word at
display time; storage is not moved.
Auto breaks by priority: user flags; sentence punctuation; pause over 350 ms;
template limits; readability (no lone short word, don't split numbers or names).
Typo fixes change text only; the audio is never replaced. Hand-added words are marked
estimated; audio unchanged. A word can be hidden from captions and stays in the video.

## 6. Script cuts
Deleting adds ids to clip.removed. Keep 40 ms around surviving words where the gap
allows (from the silence first; from the cut word only what the silence lacks), never
trim into one; 15 ms audio crossfade. Propose um, uh, er; ambiguous
words only when clearly filler; Swahili fillers from real recordings; "um" and "er" are kept in
other languages; what is unticked is remembered. Silence removal
shortens gaps to 250 ms, skips held gaps. Preview removals; one click restores.

## 7. Features
Import MP4, MOV, WebM, MKV; normalise rotation and frame rate; proxy, audio, waveform.
Audio to -14 LUFS, optional noise reduction.
Templates: font, size, colours, stroke, box, position, safe zones, case, punctuation,
word limits, animation, active word. First Pop Highlight, Boxed Word, Subtitle; later
eight. Open-licensed fonts. Styling never edits the transcript.
Timeline: trim, split, ripple delete, reorder, snapping, undo.
Reframe follows who is talking where several people are in the picture, shows the whole picture when it cannot tell, with manual override. Export 1080x1920 H.264/AAC.
One-click draft opens a reviewable project, with an optional hook suggestion.
Shortcuts: J K L, S split clip, Enter split caption, Delete cut, Ctrl/Cmd+Z.
Every part of a template can be changed per project (see `packages/templates/src/custom.ts`); these settings win over
the brand kit and never change words or breaks.

## 8. Architecture
Next.js editor; Cloudflare Workers, R2, Queues; Supabase with row-level security;
container host for FFmpeg and reframing. Preview: WebCodecs/canvas, audio master
clock. Export: FFmpeg plus caption layer from the shared renderer.
    packages/core  packages/renderer  packages/templates  apps/web  apps/workers

## 9. Transcription
Behind a Transcriber interface; store raw output unchanged. Provisional: ElevenLabs
scribe_v3, word timestamps, no-verbatim mode OFF (keep fillers), configurable main
and secondary languages. Validate on 20-30 hand-labelled clips before first release:
accuracy, cost per minute, data terms. Switch if it fails.

## 11. Acceptance tests (proposed targets)
1. 90% of English word starts within 100 ms of hand labels; Swahili target after test.
2. Captions within one frame of stored times.
3. Split/merge restores state.  4. Template changes keep user breaks.
5. Cuts never trim a surviving word or click; undo restores.
6. Reused lines cut independently.  7. Held gaps survive.
8. Preview matches export.  9. No cross-user access.
Proposed for section 13 (targets set after a test on my clips, as for test 1):
10. Beat times within 50 ms of hand labels on five tracks; beat sync % is exactly
    the share of cuts within the tolerance (property test).
11. Effects, speed and B-roll: golden-frame match, preview vs export (as test 8).
12. Every command-bar result is a list of allowed operations; anything else is
    rejected; applying it is one undo step.
13. Safe-zone overlay and caption keep-out equal the platform table; each
    checklist item fails on a synthetic video built to fail it.
14. (Removed in Session 26: there are no scheduled posts.)

## 12. Safety and licensing
Signed uploads, limits, sandboxed media processing, user deletion. Review Kenya Data
Protection Act duties. Check FFmpeg GPL build options. Meter cost per exported minute.
Publishing: none (13.12). If it is ever added: platform tokens encrypted, least scopes, revocable by
the user, never logged; check the platform's current API rules and approval steps before building.
Command bar: the model sees only the text it needs; provider and data terms are an
owner decision; cost per command is logged.

## 13. Target layout and planned features
Target: docs/design/target-layout.pdf (PNGs beside it; docs/design/README.md says what
is placeholder). One editor: script | preview | inspector over a lane timeline, plus
export and publish page, hook lab, phone layout. A panel appears only when its feature
exists; no empty stubs. Each session that changes the data model proposes the change
first. Tags: [M] measured from the project, [E] needs outside approval or accounts,
[D] needs real data, [O] needs an owner decision.
Proposed model additions (final shape decided in their sessions): Clip.label?,
Clip.speed?, Clip.effects?, Project.overlays[] (B-roll, anchored to token ids),
Project.sfx[], Project.brand?, Project.publish? (title, caption,
hashtags, cover moment); beat grid derived from music, cached.

13.1 Layout. Dark editor, lime accent, three columns, preview always visible, lanes:
beats, advice, captions, B-roll, A-roll, voice, music, SFX. Words stay the timeline.
Dark and light themes from the same tokens (follows the system, with a switch); text
contrast checked in both. Preview speed buttons (0.5x, 1x, 1.5x, 2x). The product is
Reelwright: the mock's "Cadence" name is replaced. 9:16, 4:5 and 1:1 switch above the preview. Script, Timeline and Split views (Split is
the default). Timeline zoom and Fit. The caption box on the preview can be moved and
resized: a style override, never a transcript edit (see 13.3 for its limits).
13.2 Checks [M]. Hook (first 3 s): motion in first frame, caption on screen by 0.4 s,
face in frame by 0.8 s, voice starts by 0.3 s, no sound hit before 1 s, loop (last
frame vs first, last cut vs beat). Sound: loudness and peak as exported. Pacing:
mean shot length; same framing for over 5 s is flagged with a fix (a rule, labelled
as one). Pre-flight before export: fillers and silences left, late cuts, safe zones,
length per platform, missing titles. Scopes: waveform and histogram of the preview
frame, computed in the browser.
13.3 Safe zones [M]. Reels, TikTok, Shorts and the 3:4 profile-grid crop from one dated
table in packages/templates (source and "checked on" date; platform screens change).
At 9:16 a caption nobody has moved is placed clear of every platform's covered areas,
including their button columns, and centred on the middle of that area (left of the frame's middle). Caption templates have their own fixed margins, and a moved
caption box is held inside those. The platform areas are shown over the preview and checked, and "Keep inside"
moves the box out of them.
13.4 Other ratios [M]. 4:5 and 1:1 from the same project, captions laid out again.
13.5 Script lines. Labelled sections (Hook, Setup, Proof, Payoff, CTA, own labels;
suggested by position, always editable), a thumbnail per line, moving a line moves
its clips and captions.
Paste a transcript or SRT. Two uses. (1) Fix spelling: pasted words are aligned to the
transcribed words, matching words take the pasted spelling and keep their measured
times; I review the list of changes, one undo step. (2) No transcription: tokens are
built from the SRT cues, word times spread evenly inside each cue and marked
estimated (as in section 5). Pasting never moves a measured time.
13.6 Beats [M]. Tempo and beat times from the music track; snap to beats; beat sync %.
Nudge to beat moves a cut only inside the silence beside it, never into a word, else
says why not. Auto-cut to beat gives suggestions to review, as in Session 10. Loop beat repeats
playback over the beats or bar around the playhead (the person can say which beat starts a bar). A wrong tempo can be
counted at half or double speed. The music can start part-way into the track and can repeat until the video ends; beat
times follow it.
13.7 Effects [M]. Punch-in, shake, glow flash, whip-pan transition, triggered by beats
or by hits detected in the music. One function of time gives each effect; preview and
export both use it.
Highlight keywords and Pop on stress: I mark words (click), with suggestions from a
rule (numbers, names, repeated words) to review; styling only, never edits the
transcript.
13.8 B-roll and retime [M]. A second picture lane over the voice, anchored to words so
cuts and reorders move it. Swap clip replaces a line's picture, not its voice. Speed
per clip (0.5x to 2x) and ramps; pitch kept; time map includes speed.
13.9 Sound effects [M]. Riser, hit, whoosh: own uploads or open-licensed sounds (licence
recorded per file), placed on beats or cuts (or the start of the video, Session 24), mixed before loudness. A sound
on a cut stays with that cut through edits, and is copied when its line is used again.
13.10 Hook lab [M]. Three openings built from my own lines and footage: command, result
first, object first. Each is a derived project, shown with its own checklist; Preview
plays it without saving; Use this opening is one undo step; Export all three.
13.11 Command bar [O]. Cmd+K text or voice becomes a list of existing undoable
operations from a fixed list, checked against a schema, shown for review, applied as
one undo step. Anything else is refused. Behind a Planner interface like Transcriber;
the provider is chosen by a test of 20 sample commands on accuracy, cost per command
and data terms, run against at least two providers, with no preference built in.
13.12 Export for posting (decided in Session 26, Reels and Shorts added in 26b; replaces "Cover and
publish"). Reelwright is a personal tool: it prepares a post and the owner posts it in TikTok, Instagram or
YouTube. It never posts, uploads or schedules, and holds no platform account or token. The screen has: a
TikTok / Reels / Shorts switch; the 9:16 export, the same file for all three; a cover frame taken from the
finished video, with an optional title, downloaded as JPG; title, caption and hashtags with copy buttons;
checks before posting for the chosen app (its safe zone, length and text limits, and late cuts); download, and the device's
share sheet where the browser can share a video. The post details are saved in Project.publish, are shared
by the three apps and never change the video. TikTok and Reels copy the first five hashtags and say which
are left out. Shorts copies the title and the description separately.
Why no publishing (TikTok developer docs, read 2026-12-26): Direct Post rules list a tool that only
uploads to the owner's own accounts as not acceptable; app review rules say apps must not be for
private or personal use; without the audit every Direct Post is private.
13.13 Brand (built in Session 27). Project.brand? holds four optional colours (text,
accent, outline, panel), one of the bundled fonts, a logo (PNG data URL, 512 px
and about 100 KB at most, inside the document) and an end card (up to two lines, 1 to
5 s). Colours and font override the chosen template; unset parts stay the template's.
Panel colours the end card and the box of templates that have one. The logo is on the
end card only. The end card's words always read against its panel (a colour not chosen
gives way), and at 9:16 it stays clear of the platforms' covered areas. The export adds the card after the last frame; music carries on and
fades out under it; SRT and VTT are unchanged. Editor playback does not show the card
(the Brand tab shows a still drawn by the same function). "My brand" is kept in the
browser's storage, per device.
13.14 Phone layout (built in Session 28; under 700 px wide). Same data and operations:
preview, condensed timeline, script lines, bottom tabs, touch trims. Captions holds
Brand; Checks opens from the top bar and shows a count of checks passed, not a score.
13.15 Scores and predictions [D]. Hook score /100, "held at 3 s", "likely drop at 0:17",
"best predicted" in the mock are placeholders. Allowed now: a checklist count (4 of 5)
or a score whose weights are shown, labelled "checklist score, not a prediction".
A prediction only after creators' own post analytics are collected with consent and
a test on held-out videos beats a plain baseline; it then shows its basis and sample
size.
Built in Session 29 (the numbers are in RESULT_RULES, packages/core/src/results.ts). Results (views, average watch
time, date posted) are typed in on the posting screen, only with consent; withdrawing it or deleting the project
deletes them. Predicted: share watched (average watch time / length), per app. Baseline: the median of the 10 earlier
videos of the closest length. Model: ridge regression on length, cuts, speaking rate, voice start, B-roll, effects,
music and sound effects. Test: 50 posts of one app with 100 views or more; the newest 20 held out; mean error at most
90% of the baseline's, and the low end of a 99% interval of the gain above zero; run again every 20 posts.
13.16 Decided. Paste a transcript or SRT (13.5; the mock's "Add a beat" is dropped).
Scopes, Loop beat, preview speed buttons: yes. TikTok first. Dark and light themes.
Name: Reelwright. Still open [O]: the command-bar provider (13.11, decided by the test);
the Share button (nothing defined; a private review link for feedback would need a
cross-user access rule, so it waits until I say what it is for).
13.18 Moments (2027-01-01). For long recordings. A language model reads one video's whole
transcript and proposes up to twelve stretches that could stand alone, strongest first, each with a
title, a suggested hook and a reason. The order is shown as the model's opinion, never as a score or a
prediction (13.15). The reply only names lines of the transcript; it cannot change the project. The
person previews, moves the start or end a line at a time, or picks their own from a search of the
transcript, and the person keeps the ones wanted as saved clips (13.19), one at a time or all at once. Cuts
made inside a stretch come with it.
13.19 Saved clips (2027-01-01). A project holds up to 30 short videos besides the whole one. Each has
its own lines, B-roll, sound effects and post text; words, caption style, brand, music and sound
settings are shared, so a change to one of those reaches every clip. One timeline is on screen at a
time and every editing tool works on it. The whole video is set aside unchanged while a clip is open.
Clips are exported one at a time or all in a row from the open page; each keeps its own finished video,
and removing a clip leaves its video. A Hook lab opening of a saved clip is applied with Use and then
exported as the clip. Exports by an "Export all" that has not started stop if the page is closed.
13.20 Titles and word looks (2027-01-02). The person can put up to 20 pieces of text on the picture,
each with its own start, length, caption-style settings and place, for hook titles and labels. Any chosen
words can have their own text colour, highlight, size, bold, italic and underline. Both are drawn by the
caption renderer in preview and export. A title's time is a time in the finished video; cuts made later do
not move it. Saved clips keep their own titles.
13.21 Caption timing, saved styles, own fonts (2027-01-02). The person can move when any caption appears and
leaves (never overlapping its neighbour), save a caption look by name and use it in any project, and upload
TrueType or OpenType fonts for captions and titles. Preview and export draw an uploaded font from the same file.
13.17 Not planned. Payments, collaboration, graph editor, extra workspaces, translation,
stabilisation, video enhancement, the Share button.
