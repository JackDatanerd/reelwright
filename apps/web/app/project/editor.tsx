"use client";
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  CAPTION_KEY_MESSAGE, WORD_EDIT_MESSAGE, buildSourceIndex, commit, createHistory, createTimeMap, deriveCaptions, mergeAtWord, rawSegments, redo, scriptItems,
  acceptHook, applyDraft, suggestHooks, type DraftFaces, type DraftReport, type HookCandidate, type HookResult,
  RATIOS, RATIO_SIZE, blankEndCardMs, clampX, endCardSpec, needsFraming, stoppedShort, shapeToFollow, nothingToCrop, followNineSixteen, framingKeys, type Ratio, applyCleanup, applyReframePath, keepDeclined, offerKeptFillers, clipSourceRange, planReframe, faceChoices, hasSpeakerScores, setReframeShot, speechOf, segmentOf, usedRanges, savedRanges, FACES_WHOLE_MAX_MS, type FaceTrack, type FaceChoice, removeReframeKey, setReframeKey, setReframeKeys, REFRAME_MESSAGE, X_SCALE, type ReframeKey, type ReframeResult, playedMs, projectDuckBlocks, removeMusic, setMusicLevels, setMusicTrack, reorderClip, setLabels, restorePause, rippleDeleteClip, splitClip, splitTokenAt, trimClip, type TimelineResult, setAudioSettings, setHold, setCaptionStyle, setCaptionEdge, updateTitle, splitAtWord, timelineOfSource, tryEditWord, undo, addTranscript, removeTranscript, withoutMissingAssets, documentBytes, DOCUMENT_LIMITS, wordAtSource, insertWord, newWordId, setCaptionHidden, neighbourWord, splitAtCursor, mergeAtCursor, CoreError, MAX_WORD_CHARS, SCRIPT_FULL, type AudioSettings, type Caption, type CleanupSuggestion, type History, type Project, type ScriptItem, type Segment, type StartReason, type Token,
  joinClips, reuseClip, addOverlay, brollAt, brollSpans, overlaySpans, pacingPieces, framingSteps, firstVoiceMs, removeOverlay, swapClip, updateOverlay, BROLL_MESSAGE, type BrollResult,
  fxSpans, missingTriggers, renderKey, setPublish, type PublishChange, setClipSpeed, barIndex, setClipFx, setEmphasis, setMusicTriggers,
  addSfx, detectHitMs, onBeat, placeSfx, removeSfx, sfxKey, updateSfx, SFX_MESSAGE, type NewSound, type SfxResult,
  cutsOf, lateCuts, loopRange, nearestBeat, nudgeCut, seenBroll, setMusicBar, setMusicTiming, timelineBeats, type Cut, type LoopUnit, type SfxAnchor, OPENING_NAME, type OpeningKind,
  pacingReport, PACING_LIMITS, pathAt, preflight, suggestCleanup, segmentSource,
  brandedStyle, endCardMs, setBrand, type BrandChange, EDIT_TOO_BIG,
  beatSync, summarize, scaleBeats, setMusicTempo, type TempoChoice, STEP_TOO_BIG, type HistoryMerge, titleSpans, titleStyle } from "@reelwright/core";
import {
  CASE_MODES, PUNCTUATION_MODES, TEMPLATES, ACCENT_SWATCHES, MAX_WORDS_CHOICES, captionOptionsOf, withActiveColor, withMaxWords, normalizeCaptionStyle, resolveTemplate, sameStyle, templateById, withCase, withPunctuation, withTemplate,
  ZONES, styleForRatio, withBox, zoneById, type CaptionBox, type CaptionStyleSetting, type CaseMode, type PunctuationMode, type ZoneId, hasEmoji, placementFor, looksSame, resolveTitle } from "@reelwright/templates";
import { worstBlock } from "@reelwright/renderer";
import { api, explain, ApiError } from "../../lib/api";
import { LOAD_TEXT, LoadProblem, RESTORE_TEXT, createSaver, goneText, mergeTranscript, readDocument, type SaveState } from "../../lib/editor";
import { dropRecovery, hasLeft, keepRecovery, readRecoveries, type Recovery } from "../../lib/recovery";
import { supabase } from "../../lib/supabase";
import { ExportPanel, type ExportMeasured } from "./export-panel";
import { SetAside } from "./set-aside";
import { PostScreen } from "./post-screen";
import { exportIsStale } from "../../lib/publish";
import { CommandBar } from "./command-bar";
import { MomentsPanel } from "./moments-panel";
import { EffectsPanel, type FxChange } from "./effects-panel";
import { SpeedPanel } from "./speed-panel";
import { BrandPanel } from "./brand-panel";
import { KeywordsPanel } from "./keywords-panel";
import { ChecksPanel, type ScopesState } from "./checks-panel";
import { ScriptLines } from "./script-lines";
import { PastePanel, type PasteTarget } from "./paste-panel";
import { SCRIPT_VIDEOS_TEXT, ScriptVideos } from "./script-videos";
import { useThumbs } from "../../lib/use-thumbs";
import { useWaveforms } from "../../lib/waveform";
import { isMac, useMac } from "../../lib/platform";
import { liveMeasureDeps } from "../../lib/measure-live";
import { hookPieces, measureHook, openingMusic, viewOf, MEASURE_TEXT } from "../../lib/measure";
import { grabFrames } from "../../lib/frame-source";
import { AudioPanel, CleanupPanel } from "./cleanup-panel";
import { MusicPanel } from "./music-panel";
import { MUSIC_TEXT, type MusicFile } from "../../lib/music";
import { useMusicPreview } from "../../lib/use-music";
import { ThemeSwitch } from "../theme-switch";
import { usePhone } from "../../lib/use-phone";
import { LineActions, PhoneMenu, PhoneTabs, StatRail, WordBar, type PhoneTab, type Stat } from "./phone";
import { DEFAULT_VIEW, VIEWS, showsScript, showsTimeline, type View } from "../../lib/views";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, clampZoom, zoomText } from "../../lib/zoom";
import { Timeline } from "./timeline";
import { clipLabel, newClipId, stepTrim, timelineMessage } from "../../lib/timeline";
import { cutRange, hasRemovals, rangeOf, restoreAllCuts, restoreCutAt } from "../../lib/cuts";
import { usePlayer } from "../../lib/use-player";
import { ReframePanel, type AutoState } from "./reframe-panel";
import { DraftCard } from "./draft-card";
import { findFaces, liveDeps } from "../../lib/faces";
import { REFRAME_TEXT, xOfPercent } from "../../lib/reframe";
import { useEmojiFont, useFonts, useTemplateFont } from "../../lib/use-template-font";
import { CaptionTimingPanel } from "./caption-timing-panel";
import { MyFontsPanel, SavedStylesPanel } from "./my-styles-panel";
import { TitlesPanel } from "./titles-panel";
import { WordLookPanel } from "./word-look-panel";
import { StylePanel } from "./style-panel";
import { projectMissingLetters } from "../../lib/letters";
import { BOX_TEXT, boxKey, fixForZone, holdBox, widestBox, makeMeasure, nudgeBox, ownBox, touchesZone, type Dir } from "../../lib/caption-box";
import { CaptionFrame, ZoneOverlay, ZoneSwitch } from "./stage-overlay";
import { BeatPanel } from "./beat-panel";
import { BrollPanel } from "./broll-panel";
import { SfxPanel, type CutChoice } from "./sfx-panel";
import { useSfxPreview } from "../../lib/use-sfx";
import { SFX_NAME, SFX_TEXT, type Cue } from "../../lib/sfx";
import { decodeMono, SAMPLE_RATE } from "../../lib/beats";
import type { BrollFile } from "../../lib/broll";
import { useBeats } from "../../lib/use-beats";
import { HookLab, type HookPicks } from "./hook-lab";
import { hookList as buildHookList, lastCutOff, visibleMeasured, type Measured } from "../../lib/openings";
import { useOpeningExports } from "../../lib/use-opening-exports";
import { useSavedExports } from "../../lib/use-saved-exports";
import { SavedPanel } from "./saved-panel";

const SAVE_TEXT: Record<SaveState, string> = {
  saved: "All changes saved", unsaved: "Unsaved changes", saving: "Saving…", offline: "Can't save. Retrying…",
  signedout: "You are signed out, so nothing is being saved.",
  conflict: "This project changed in another tab. Reload to continue: your unsaved edits are offered back.",
  rejected: "This change could not be saved. Reload the page: your unsaved edits are offered back.",
};
/** The same two, when there is no copy to offer back. */
const NO_COPY_TEXT: Partial<Record<SaveState, string>> = {
  conflict: "This project changed in another tab. Reloading loses your unsaved edits: copy what you need first.",
  rejected: "This change could not be saved, and reloading loses your unsaved edits.",
};
/** A refused document can be put right and saved, so say how. By the API's error code. */
const REFUSED_TEXT: Record<string, string> = {
  document_too_large: "Not saved: the project is full. Remove a video's script (Script tab) or undo your last change.",
  invalid_document: "Not saved: your last change can't be stored. Undo it to carry on.",
  newer_app: "Not saved: this page is newer than the server. Your next change tries again.",
  unknown_asset: "Not saved: a file this project uses was deleted. Remove its script (Script tab) or reload.",
};
const START_TEXT: Record<StartReason, string> = {
  clip_start: "start of a clip", user_break: "you set this break", sentence_end: "after the end of a sentence", pause: "after a pause", auto: "to keep the caption short and easy to read",
};
const PLAYER_TEXT = { load_failed: "The video could not be loaded. Click a word or press Play to try again.", play_blocked: "The browser did not allow playback. Press Play again." };
const CASE_LABEL: Record<CaseMode, string> = { as_typed: "As typed", upper: "UPPER CASE", lower: "lower case", title: "Capitalised" };
const PUNCT_LABEL: Record<PunctuationMode, string> = { keep: "Keep", strip: "Remove all", trim_end: "Remove at the end" };
const FONT_TEXT = "The caption font could not be loaded, so captions use a standard font for now.";
const code = (e: unknown) => explain(e instanceof ApiError ? e.code : "network");
/** Autosave gives up on an unanswered request sooner than other calls, to try again. */
const SAVE_TIMEOUT_MS = 30_000;
/** A large script over a slow connection takes a while to come down. */
const LOAD_TIMEOUT_MS = 180_000;
const newSlot = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const TRANSCRIPT_WAITS_MS = [2000, 5000, 15_000];

export interface PlayRequest { assetId: string; n: number }
/** Session 15: a draft to build, once the transcript of `assetId` is in the project. `n` makes each request apply once. */
export interface DraftRequest { assetId: string; n: number; faces: DraftFaces; note: string }
export interface EditorProps {
  projectId: string;
  transcribed: string[];
  /** Length of each uploaded clip, for previewing a clip that has no transcript yet. */
  durations: Record<string, number | null>;
  /** The Play button of a clip in the list. */
  request: PlayRequest | null;
  /** Shown in the top bar. */
  name?: string;
  /** The upload and clip list, shown under the Media tab. */
  media?: React.ReactNode;
  /** Music files uploaded to this project (Session 13). */
  music?: readonly MusicFile[];
  /** Videos uploaded to this project, which can be B-roll (Session 21). */
  videos?: readonly BrollFile[];
  /** Build a draft from this video (Session 15). */
  draft?: DraftRequest | null;
  /** Clips that can take a pasted SRT as their script (Session 18b). */
  pasteTargets?: readonly PasteTarget[];
  /** Told which videos have words in the script, so a pasted one is not transcribed (and paid for) on top. */
  onScript?: (assetIds: string[]) => void;
}

const SPEEDS = [0.5, 1, 1.5, 2] as const;
const NO_SEGMENTS: readonly Segment[] = [];
const NO_CAPTIONS: readonly Caption[] = [];
const NO_MUSIC: readonly MusicFile[] = [];
const NO_TARGETS: readonly PasteTarget[] = [];
const NO_VIDEOS: readonly BrollFile[] = [];

function fmt(ms: number): string {
  const s = Math.max(0, Math.round(ms / 100) / 10);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}

/** Derived data that depends on a valid project; a broken document shows a message instead of crashing the page. */
/** The titles as the timeline draws them: inside the video, under their own text. */
const titleSpansOf = (titles: Project["titles"], total: number) => (titles ?? []).filter((t) => t.start < total).map((t) => ({ id: t.id, text: t.text, start: t.start, end: Math.min(total, t.start + t.duration) }));
function derive(project: Project | undefined, options: ReturnType<typeof captionOptionsOf>): { segments: readonly Segment[]; captions: readonly Caption[]; timeMap: ReturnType<typeof createTimeMap> | null; error: string } {
  if (!project || project.sequence.length === 0) return { segments: NO_SEGMENTS, captions: NO_CAPTIONS, timeMap: null, error: "" };
  try {
    const timeMap = createTimeMap(project);
    return { segments: timeMap.segments, captions: deriveCaptions(project, options), timeMap, error: "" };
  } catch {
    return { segments: NO_SEGMENTS, captions: NO_CAPTIONS, timeMap: null, error: "The preview is not available for this project." };
  }
}

function download(document_: unknown, filename: string): void {
  const href = URL.createObjectURL(new Blob([JSON.stringify(document_)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = href; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** The parts of a long recording to search for faces; a short one is searched whole (undefined). */
function needFaces(p: Project, assetId: string, durations: Record<string, number | null>) {
  const ms = durations[assetId] ?? 0;
  return ms > FACES_WHOLE_MAX_MS ? usedRanges(p, assetId, ms) : undefined;
}

/** What saved clips use of the same recording, to be searched in the same go. */
function alsoFaces(p: Project, assetId: string, durations: Record<string, number | null>) {
  const ms = durations[assetId] ?? 0;
  return ms > FACES_WHOLE_MAX_MS ? savedRanges(p, assetId, ms) : undefined;
}

/** The part of a face track that belongs to this line. */
function segmentFor(track: FaceTrack, p: Project, clip: Project["sequence"][number]): FaceTrack {
  const range = clipSourceRange(p, clip);
  return range ? segmentOf(track, range.start, range.end) : track;
}

export function Editor({ projectId, transcribed, durations, request, name, media, music: musicFiles = NO_MUSIC, videos = NO_VIDEOS, draft = null, pasteTargets = NO_TARGETS, onScript }: EditorProps) {
  const [view, setView] = useState<View>(DEFAULT_VIEW);
  // Session 28: the phone layout. One section at a time under the preview; the same state and functions as desktop.
  const phone = usePhone();
  const mac = useMac();
  const [phoneTab, setPhoneTab] = useState<PhoneTab>("script");
  const [extending, setExtending] = useState(false);
  const extendingRef = useRef(false);
  extendingRef.current = extending;
  const [trimLine, setTrimLine] = useState<string | null>(null);
  const [fullPreview, setFullPreview] = useState(false);
  const [dismissedShot, setDismissedShot] = useState<number | null>(null);
  const [leftTab, setLeftTab] = useState<"script" | "media" | "brand">("script");
  const [zoom, setZoom] = useState(ZOOM_MIN);
  const [exportOpen, setExportOpen] = useState(false);
  const [history, setHistory] = useState<History | null>(null);
  const [save, setSave] = useState<SaveState>("saved");
  const [msg, setMsg] = useState("");
  /**
   * When the saved project cannot be read: the file itself, the time of an earlier copy that can (if there is one), and
   * what repairing the file would leave out (null = it cannot be repaired).
   */
  const [unreadable, setUnreadable] = useState<{ document: unknown; savedAt: string | null; lost: string[] | null; copyGone?: number; repairGone?: number } | null>(null);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null); // the word a new one is being typed after
  // Words picked for cutting: click one, Shift+click another to pick everything between them.
  const [pick, setPick] = useState<{ anchor: string; to: string } | null>(null);
  const [raw, setRaw] = useState<{ assetId: string; durationMs: number } | null>(null);
  // The clip picked on the timeline (Delete removes it).
  const [clipPick, setClipPick] = useState<string | null>(null);
  const saver = useRef<ReturnType<typeof createSaver> | null>(null);
  const owner = useRef<string | null>(null); // who is editing: no browser copy is written once they have signed out
  useEffect(() => { void Promise.resolve().then(() => supabase().auth.getSession()).then((r) => { owner.current = r.data.session?.user.id ?? null; }).catch(() => {}); }, []);
  const path = `/api/projects/${projectId}/document`;

  // Edits this browser kept because the server never got them, offered one at a time until restored or discarded.
  const [recoveries, setRecoveries] = useState<Recovery[]>([]);
  const recovery = recoveries[0] ?? null;
  /** This editor's own place for its copy: it never writes over one that is on offer, or another tab's. */
  const slot = useRef("");
  slot.current ||= newSlot();
  const [noCopy, setNoCopy] = useState(false); // this browser could not keep the unsaved edits
  const [loadError, setLoadError] = useState("");
  const [loadFinal, setLoadFinal] = useState(false); // asking again cannot change the answer
  const loadAgain = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true, loading = false, done = false, tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      clearTimeout(timer);
      if (loading || done) return;
      loading = true;
      try {
        const r = await api<{ version: number | null; document: unknown }>(path, { timeoutMs: LOAD_TIMEOUT_MS });
        const d = readDocument(r);
        const found = await readRecoveries(projectId, d.project);
        if (!live) return;
        done = true;
        setLoadError("");
        setRecoveries(found);
        saver.current = createSaver(d.saved, (body) => api(path, { method: "PUT", body, timeoutMs: SAVE_TIMEOUT_MS, sized: true }), setSave, undefined, undefined,
          (unsaved, base) => void keepRecovery(projectId, slot.current, unsaved, base, Date.now(), owner.current).then((kept) => setNoCopy(!kept)));
        setHistory(createHistory(d.project));
      } catch (e) {
        if (!live) return;
        if (e instanceof LoadProblem) {
          // The file itself is the problem: asking again will not change it.
          done = true;
          setLoadFinal(true);
          setLoadError(LOAD_TEXT[e.kind]);
          if (e.kind === "unreadable") {
          // The download is offered at once; the other ways out when the server has said which there are.
          setUnreadable({ document: e.document, savedAt: null, lost: null });
          void api<{ savedAt: string | null; lost?: string[] | null; copyGone?: number; repairGone?: number }>(`${path}/backup`).then((r) => { if (live) setUnreadable({ document: e.document, savedAt: r.savedAt ?? null, lost: r.lost ?? null, copyGone: r.copyGone ?? 0, repairGone: r.repairGone ?? 0 }); }).catch(() => {});
        }
          return;
        }
        const status = e instanceof ApiError ? e.status : -1;
        setLoadError(status === 401 ? explain("unauthorized") : "Could not load the script.");
        // Nothing was wrong with the question: ask again by itself. A missing or unreadable project stays as it is.
        if (status === 0 || status >= 500 || status === 401 || status === 408 || status === 429) timer = setTimeout(() => void load(), Math.min(30_000, 2000 * 2 ** tries++));
      } finally { loading = false; }
    };
    loadAgain.current = () => void load();
    void load();
    const warn = (e: BeforeUnloadEvent) => { if (saver.current?.dirty()) { saver.current.stash(); void saver.current.flush(); e.preventDefault(); } };
    // A phone may drop a hidden page without any further word: save, and keep a copy, as soon as it is hidden.
    const hidden = () => { if (document.visibilityState === "hidden") { saver.current?.stash(); void saver.current?.flush(); } else void saver.current?.flush(); };
    const leaving = () => saver.current?.stash();
    const back = () => { void load(); void saver.current?.flush(); };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", leaving);
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("beforeunload", warn); window.removeEventListener("pagehide", leaving);
      window.removeEventListener("online", back); document.removeEventListener("visibilitychange", hidden);
      saver.current?.dispose();
    };
  }, [path, projectId]);

  const loaded = history !== null;
  const wanted = transcribed.join(",");
  // A transcript that could not be fetched is tried again by itself for a while, then on request.
  const [transcriptTry, setTranscriptTry] = useState(0);
  const [transcriptProblem, setTranscriptProblem] = useState("");
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    void (async () => {
      let failed = "";
      // One at a time, so clips always join the sequence in the order they were transcribed.
      for (const id of wanted.split(",").filter(Boolean)) {
        const now = histRef.current?.present;
        if (now && (now.excluded?.includes(id) || now.tokens.some((t) => t.assetId === id))) continue;
        for (let n = 0; live; n++) {
          try {
            const r = await api<{ tokens: Token[] }>(`/api/assets/${id}/transcript`);
            if (!live) return;
            setHistory((h) => {
              if (!h) return h;
              const next = mergeTranscript(h, id, r.tokens);
              if (next === h && r.tokens.length > 0 && !h.present.tokens.some((t) => t.assetId === id)) setMsg(SCRIPT_FULL);
              return next;
            });
            break;
          } catch (e) {
            const wait = TRANSCRIPT_WAITS_MS[n];
            if (wait === undefined) { failed = code(e); break; }
            await new Promise((r) => setTimeout(r, wait));
          }
        }
        if (failed || !live) break; // the later ones wait too, or they would join the sequence first
      }
      if (live) setTranscriptProblem(failed);
    })();
    return () => { live = false; };
    // Only when the set of transcripts changes, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, wanted, transcriptTry]);

  const project = history?.present;
  useEffect(() => { if (project) saver.current?.schedule(project); }, [project]);
  // How full the project is. Measured a moment after the typing stops: it means writing the whole document out.
  const [fullPercent, setFullPercent] = useState<number | null>(null);
  useEffect(() => {
    if (!project) return;
    const t = setTimeout(() => setFullPercent(Math.ceil((100 * Math.max(documentBytes(project) / DOCUMENT_LIMITS.maxBytes, project.sequence.length / DOCUMENT_LIMITS.maxClips)))), 1200);
    return () => clearTimeout(t);
  }, [project]);
  const scriptAssets = project ? [...new Set(project.tokens.map((t) => t.assetId))].join(",") : "";
  useEffect(() => { onScript?.(scriptAssets ? scriptAssets.split(",") : []); }, [scriptAssets, onScript]);
  const items = useMemo(() => (project ? scriptItems(project) : []), [project]);
  const clipIndex = useMemo(() => buildSourceIndex(items, "clipId"), [items]);
  // The template decides how long captions may be (SPEC 7), so everything that splits or joins captions uses its limits too.
  // Session 17: the output shape being looked at. A view, like the safe zones: it is not saved; it decides what Export makes.
  const [ratio, setRatio] = useState<Ratio>("9:16");
  const styled = useCallback((style: unknown) => (project ? brandedStyle(project, styleForRatio(style, ratio)) : styleForRatio(style, ratio)), [project?.brand, ratio]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseTemplate = useMemo(() => resolveTemplate(styled(project?.captionStyle)), [project?.captionStyle, styled]);
  // Session 16: while the caption box is being dragged, the preview draws it at the pointer; nothing is saved until the drag ends.
  const [dragBox, setDragBox] = useState<CaptionBox | null>(null);
  const [zoneId, setZoneId] = useState<ZoneId | null>(null);
  const size = RATIO_SIZE[ratio];
  const template = useMemo(() => (dragBox ? resolveTemplate(styled(withBox(project?.captionStyle, dragBox, ratio))) : baseTemplate), [dragBox, baseTemplate, project?.captionStyle, ratio, styled]);
  const options = useMemo(() => captionOptionsOf(baseTemplate), [baseTemplate]);
  const font = useTemplateFont(baseTemplate);
  // Any text in the project can carry emoji (captions, hooks, cover, end card). The face is big, so it loads only then.
  const emojiNeeded = useMemo(() => hasEmoji(JSON.stringify(project ?? null)), [project]);
  // Titles on screen, and the extra faces they and bold words need.
  const looks = useMemo(() => {
    const titles = (project?.titles ?? []).map((t) => ({ t, template: resolveTitle(titleStyle(t, { ...styled(project!.captionStyle) })) }));
    const bold = project?.tokens.some((t) => t.look?.bold) ? [{ ...baseTemplate, font: { ...baseTemplate.font, weight: 900 } }] : [];
    return { titles, faces: [...titles.map((x) => x.template), ...bold] };
  }, [project?.titles, project?.tokens, project?.captionStyle, baseTemplate, styled]); // eslint-disable-line react-hooks/exhaustive-deps
  const fontEpoch = font.epoch + useFonts(looks.faces) + useEmojiFont(emojiNeeded);
  // "Listen" plays the project as it would be with one suggestion applied. Nothing is changed or saved.
  const [preview, setPreview] = useState<{ id: string; of: Project; project: Project } | null>(null);
  const previewing = preview && preview.of === project ? preview : null;
  const shownProject = previewing?.project ?? project;
  const derived = useMemo(() => derive(shownProject, options), [shownProject, options]);
  const rawList = useMemo(() => (raw ? rawSegments(raw.assetId, raw.durationMs) : null), [raw]);
  const segments = rawList ?? derived.segments;
  const captions = raw ? NO_CAPTIONS : derived.captions;
  const starts = useMemo(() => new Map<string, StartReason>(derived.captions.map((c) => [`${c.clipId}:${c.firstTokenId}`, c.startReason])), [derived.captions]);

  // Crop keys per clip, read by the player at every frame (Session 14). A clip without keys is Fit.
  const reframeMap = useMemo(() => new Map<string, readonly ReframeKey[]>((shownProject?.sequence ?? []).flatMap((c) => { const keys = framingKeys(c, ratio); return keys ? [[c.id, keys] as const] : []; })), [shownProject, ratio]);
  const reframeOf = useCallback((clipId: string) => reframeMap.get(clipId) ?? null, [reframeMap]);
  // Effects (Session 20): the same spans the export plan carries. A raw clip preview has none.
  const spans = useMemo(() => (shownProject && !raw && derived.timeMap ? fxSpans(shownProject, derived.timeMap) : []), [shownProject, raw, derived.timeMap]);
  // B-roll (Session 21): where each piece shows, and the same joined up as the export plan carries it.
  const overlayList = useMemo(() => (shownProject && !raw && derived.timeMap ? overlaySpans(shownProject, derived.timeMap) : []), [shownProject, raw, derived.timeMap]);
  const broll = useMemo(() => (shownProject && !raw && derived.timeMap ? brollSpans(shownProject, derived.timeMap) : []), [shownProject, raw, derived.timeMap]);
  const titleSheets = useMemo(() => {
    const total = project ? createTimeMap(project).duration : 0;
    return looks.titles.flatMap(({ t, template }) => titleSpans([t], total).map((span) => ({ start: span.start, end: span.end, words: span.words, template })));
  }, [project, looks]);
  const player = usePlayer({ titles: titleSheets,
    broll,
    fx: spans,
    reframeOf,
    ratio,
    segments,
    captions,
    fetchUrl: async (assetId) => (await api<{ videoUrl: string }>(`/api/assets/${assetId}/playback`)).videoUrl,
    activeOf: (f) => (f.clipId ? wordAtSource(clipIndex, f.clipId, f.srcMs)?.key ?? null : null),
    template,
    renderEpoch: fontEpoch,
  });
  // Handlers run before the next render, so a move that needs the new segment list waits for it here.
  const afterSegments = useRef<(() => void) | null>(null);
  const duckBlocks = useMemo(() => (shownProject && shownProject.music && !raw && derived.timeMap ? projectDuckBlocks(shownProject) : []), [shownProject, raw, derived.timeMap]);
  const musicNow = shownProject?.music && !raw ? shownProject.music : null;
  const musicPreview = useMusicPreview({
    music: musicNow, blocks: duckBlocks, durationMs: (derived.timeMap?.duration ?? 0) + (shownProject ? endCardMs(shownProject) : 0), playing: player.playing && !player.buffering, at: player.at, rate: player.rate,
    fetchUrl: async (assetId) => (await api<{ audioUrl: string }>(`/api/assets/${assetId}/playback`)).audioUrl,
  });
  // Sound effects (Session 23): where each one plays, worked out the same way as for the export.
  const sfx = useMemo(() => (shownProject && !raw && derived.timeMap ? placeSfx(shownProject, derived.timeMap) : { placed: [], lost: [] }), [shownProject, raw, derived.timeMap]);
  const sfxCues = useMemo((): Cue[] => sfx.placed.map(({ sfx: s, atMs }) => ({ id: s.id, key: sfxKey(s), atMs, hitMs: s.hitMs, gainDb: s.gainDb })), [sfx]);
  const sfxPreview = useSfxPreview({
    cues: sfxCues, playing: player.playing && !player.buffering, at: player.at, rate: player.rate,
    fetchUrl: async (assetId) => (await api<{ audioUrl: string }>(`/api/assets/${assetId}/playback`)).audioUrl,
  });
  // Beats (Session 19): derived from the music track, never saved.
  const { beats: heardBeats, retry: retryBeats } = useBeats(musicNow?.assetId ?? null, async (assetId) => (await api<{ audioUrl: string }>(`/api/assets/${assetId}/playback`)).audioUrl);
  // The track as the person says its tempo should be counted.
  const tempo = musicNow?.tempo;
  const startMs = musicNow?.startMs ?? 0;
  const loopMs = musicNow?.loop ? musicFiles.find((f) => f.id === musicNow.assetId)?.durationMs ?? null : null;
  // Counted as the person says, then moved to where the track sits under the video: these are timeline times.
  const beatState = useMemo(() => {
    if (heardBeats.kind !== "ready" && heardBeats.kind !== "none") return heardBeats;
    const hits = timelineBeats(heardBeats.hits, startMs, loopMs);
    if (heardBeats.kind === "none") return { ...heardBeats, hits };
    const counted = tempo ? scaleBeats(heardBeats.grid.beats, tempo) : heardBeats.grid.beats;
    const bpm = heardBeats.grid.bpm * (tempo === "double" ? 2 : tempo ? 0.5 : 1);
    return { ...heardBeats, hits, grid: { beats: timelineBeats(counted, startMs, loopMs), bpm } };
  }, [heardBeats, tempo, startMs, loopMs]);
  const beats = beatState.kind === "ready" ? beatState.grid.beats : null;
  const [snapBeats, setSnapBeats] = useState(true);
  const [loopUnit, setLoopUnit] = useState<LoopUnit | null>(null);
  /** The timeline and beat grid the running loop was worked out from; null when not looping. */
  const loopFor = useRef<{ segments: unknown; beats: unknown } | null>(null);
  const chooseLoop = useCallback((unit: LoopUnit | null) => {
    const total = derived.timeMap?.duration ?? 0;
    const range = unit && beats ? loopRange(beats, player.at(), unit, total, musicNow?.bar, loopMs ? { startMs, loopMs } : null) : null;
    loopFor.current = range ? { segments: derived.segments, beats } : null;
    setLoopUnit(range ? unit : null);
    player.setLoop(range);
    if (unit && !range) setNote("There is no beat to loop here.");
    if (range) void player.seek(range.start).then(() => player.play());
  }, [beats, derived.segments, derived.timeMap, player, musicNow?.bar, startMs, loopMs]);
  // An edit or another track changes where the beats fall in the picture: stop looping rather than repeat the wrong stretch.
  const setPlayerLoop = player.setLoop;
  useEffect(() => {
    // This can run after a press on Loop that came just after the same render: that loop is current, so keep it.
    if (loopFor.current?.segments === derived.segments && loopFor.current.beats === beats) return;
    loopFor.current = null;
    setPlayerLoop(null); setLoopUnit(null);
  }, [derived.segments, beats, setPlayerLoop]);
  useEffect(() => { const f = afterSegments.current; afterSegments.current = null; f?.(); }, [segments]);
  const firstShown = useRef(false);
  useEffect(() => {
    if (firstShown.current || raw || derived.segments.length === 0) return;
    firstShown.current = true;
    // This can run after a first click that came just after the same render: do not pull the playhead back.
    if (!player.hasMoved()) void player.seek(0); // show the first frame and its caption
  }, [derived.segments, raw, player]);

  const listen = useCallback((s: CleanupSuggestion | null, fillers: CleanupSuggestion[] = []) => {
    player.pause();
    if (!s || !project) { setPreview(null); return; }
    const next = applyCleanup(project, s.kind === "pause" ? [...fillers, s] : [s]);
    const tm = createTimeMap(next);
    const from = Math.max(0, timelineOfSource(tm, s.clipId, s.srcMs) - 1000);
    setRaw(null);
    setPreview({ id: s.id, of: project, project: next });
    afterSegments.current = () => void player.seek(from).then(() => player.play());
  }, [project, player]);

  // The Play button of a clip in the list.
  const lastRequest = useRef(0);
  useEffect(() => {
    if (!request || !loaded || request.n === lastRequest.current) return;
    lastRequest.current = request.n;
    const inScript = derived.segments.find((s) => s.assetId === request.assetId);
    const go = (ms: number) => void player.seek(ms).then(() => player.play());
    if (inScript) {
      if (raw) { setRaw(null); afterSegments.current = () => go(inScript.tlStart); } else go(inScript.tlStart);
      return;
    }
    const durationMs = durations[request.assetId];
    if (!durationMs) { setMsg("This clip is still being prepared."); return; }
    setRaw({ assetId: request.assetId, durationMs });
    afterSegments.current = () => go(0);
  }, [request, loaded, derived.segments, raw, durations, player]);

  const wordByKey = useMemo(() => new Map(items.filter((it) => it.kind === "word").map((it) => [it.key, it] as const)), [items]);
  const chosen = player.active ? wordByKey.get(player.active) ?? null : null;

  // Read through a ref so the callback keeps one identity and the memoised words do not re-render on every edit.
  const now = useRef({ timeMap: derived.timeMap, raw, player });
  now.current = { timeMap: derived.timeMap, raw, player };
  const jump = useCallback((it: ScriptItem) => {
    setMsg(""); setNote("");
    const go = () => { const { timeMap, player: pl } = now.current; if (timeMap) void pl.seek(timelineOfSource(timeMap, it.clipId, it.start)); };
    if (now.current.raw) { setRaw(null); afterSegments.current = go; } else go();
  }, []);

  // Clicking a word jumps to it and starts a pick; Shift+click extends the pick; clicking a cut word brings that cut back.
  const histRef = useRef(history);
  histRef.current = history;
  /** Undo or Redo. A step that could not be saved is not taken, and the person is told why. */
  const stepHistory = useCallback((way: "undo" | "redo") => {
    const h = histRef.current;
    if (!h) return;
    const next = way === "undo" ? undo(h) : redo(h);
    if (next === h) { if ((way === "undo" ? h.past : h.future).length) setMsg(STEP_TOO_BIG); return; }
    setMsg((m) => (m === STEP_TOO_BIG ? "" : m));
    setHistory(next);
  }, []);
  /** Replace a saved file that cannot be read: with the earlier copy, or with what a repair keeps of it. */
  const replacing = useRef(false);
  const replaceSaved = (how: "restore" | "repair") => {
    if (replacing.current) return;
    replacing.current = true;
    setMsg("");
    void api(`${path}/${how}`, { method: "POST" }).then(() => window.location.reload())
      .catch((e) => {
        replacing.current = false;
        const why = e instanceof ApiError ? e.code : "";
        // Only an answer about the file takes a choice away. After a lost connection both can be tried again.
        setUnreadable((u) => u && { ...u, ...(why === "no_backup" || why === "readable" ? { savedAt: null } : {}), ...(why === "cannot_repair" || why === "readable" ? { lost: null } : {}) });
        setMsg(RESTORE_TEXT[why] || code(e));
      });
  };
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const click = useCallback((it: ScriptItem, shift: boolean) => {
    const h = histRef.current;
    if (it.kind === "gap") {
      if (!h || now.current.raw) return;
      // One click undoes what was done to a pause; on an untouched pause it holds it, or lets go.
      const shortened = restorePause(h.present, it.clipId, it.tokenId);
      const cutBack = it.removed ? restoreCutAt(h.present, itemsRef.current, it.key) : null;
      const next = cutBack?.project ?? (shortened !== h.present ? shortened : setHold(h.present, it.tokenId, !it.held));
      setPick(null); setMsg("");
      setNote(cutBack ? "Brought the cut back." : shortened !== h.present ? "The pause has its full length again." : it.held ? "This pause can be shortened again." : "Pause held: clean-up will leave it alone.");
      setHistory(commit(h, next));
      return;
    }
    if (it.removed && h && !now.current.raw) {
      const r = restoreCutAt(h.present, itemsRef.current, it.key);
      if (r) { setPick(null); setMsg(""); setNote(`Brought back ${r.words} ${r.words === 1 ? "word" : "words"}.`); setHistory(commit(h, r.project)); }
      return;
    }
    setPick((cur) => ((shift || extendingRef.current) && cur && rangeOf(itemsRef.current, cur.anchor, it.key) ? { anchor: cur.anchor, to: it.key } : { anchor: it.key, to: it.key }));
    jump(it);
  }, [jump]);

  // One video's script out of the project, or back in. Each is one step that Undo takes back.
  const commitNext = useCallback((h: History, next: Project) => setHistory(commit(h, { ...next, version: h.present.version + 1 })), []);
  const removeScript = useCallback((assetId: string) => {
    const h = histRef.current;
    if (!h) return;
    const r = removeTranscript(h.present, assetId);
    if (!r.changed) return;
    setPick(null); setClipPick(null); setMsg(""); setNote(SCRIPT_VIDEOS_TEXT.removed);
    commitNext(h, r.project);
  }, [commitNext]);
  const addScript = useCallback(async (assetId: string) => {
    setMsg("");
    try {
      const { tokens } = await api<{ tokens: Token[] }>(`/api/assets/${assetId}/transcript`);
      const h = histRef.current;
      if (!h || tokens.length === 0) return;
      const r = addTranscript(h.present, assetId, tokens);
      if (!r.changed) { if (r.reason === SCRIPT_FULL) setMsg(SCRIPT_FULL); return; }
      setNote(SCRIPT_VIDEOS_TEXT.added);
      commitNext(h, r.project);
    } catch (e) { setMsg(code(e)); }
  }, [commitNext]);

  /** The offer has been dealt with: remove its copy and show the next one, if there is one. */
  const settle = (r: Recovery) => { setRecoveries((list) => list.filter((x) => x.key !== r.key)); void dropRecovery(r.key); };
  /** The kept copy becomes one ordinary edit on top of what the server has: Undo takes it back, autosave sends it. */
  const restoring = useRef(false);
  const restoreRecovery = async () => {
    if (restoring.current || !recovery?.project) return;
    const offer = recovery;
    restoring.current = true;
    // A file the copy uses may have been deleted since. No save naming one is accepted, so it is taken out first.
    let existing: string[];
    try {
      const { ids } = await api<{ ids?: unknown }>(`/api/projects/${projectId}/assets`);
      // An answer that is not a list says nothing about what was deleted: taking everything out would be far worse.
      if (!Array.isArray(ids)) throw new Error("bad_response");
      existing = ids as string[];
    } catch (e) { setMsg(code(e)); return; }
    finally { restoring.current = false; }
    const h = histRef.current;
    if (!h) return;
    const { project, removed } = withoutMissingAssets(offer.project!, new Set(existing));
    // The repair leaves something out: the person gets the whole of it. A page cannot tell whether a download was
    // saved, so the browser's copy stays too, until it is discarded.
    if (offer.lost.length) downloadRecovery(offer);
    if (removed) setNote(`Restored. ${removed === 1 ? "A file it used has" : `${removed} files it used have`} been deleted since, so what used ${removed === 1 ? "it" : "them"} was left out.`);
    setRecoveries((list) => list.filter((x) => x.key !== offer.key)); setPick(null); setClipPick(null); setMsg("");
    // The old copy goes only once these edits are held under this editor's own name, or the tab could close between.
    // One too large to save stays as well: an Undo here would otherwise write over the only copy, and Redo could not
    // return it.
    void keepRecovery(projectId, slot.current, project, offer.base, Date.now(), owner.current).then((kept) => { if (kept && !offer.tooLarge && !offer.lost.length) void dropRecovery(offer.key); });
    // Not `commitNext`: that refuses a copy too large to save, and the offer said it could be restored.
    setHistory(commit(h, { ...project, version: h.present.version + 1 }, undefined, true));
    setTranscriptTry((n) => n + 1); // a transcript newer than the copy joins it again
  };
  const downloadRecovery = (r: Recovery) => download(r.document, "reelwright-unsaved-edits.json");

  /** The earlier copy set aside with an unreadable file becomes one ordinary edit: Undo takes it back, autosave sends it. */
  const putBackSetAside = async (copy: unknown): Promise<string> => {
    let kept: Project;
    try { kept = readDocument({ version: 0, document: copy }).project; }
    catch (e) { if (e instanceof LoadProblem) return "The earlier copy cannot be read by this version. Download it to keep it."; throw e; }
    // As with a browser copy: a file it names may be gone, and no save naming one is accepted.
    const { ids } = await api<{ ids?: unknown }>(`/api/projects/${projectId}/assets`);
    if (!Array.isArray(ids)) throw new Error("bad_response");
    const h = histRef.current;
    if (!h) return "";
    const { project, removed } = withoutMissingAssets(kept, new Set(ids as string[]));
    const next = commit(h, { ...project, version: h.present.version + 1 });
    if (next === h) return "That copy is what the project already holds.";
    setPick(null); setClipPick(null); setMsg(""); setHistory(next);
    setTranscriptTry((n) => n + 1);
    if (next.present === h.present) return EDIT_TOO_BIG;
    return `The earlier copy is back.${removed ? ` ${removed === 1 ? "A file it used has" : `${removed} files it used have`} been deleted since, so what used ${removed === 1 ? "it" : "them"} was left out.` : ""}`;
  };

  const optionsRef = useRef<typeof options>(undefined as never);
  optionsRef.current = options;
  const capKey = useCallback((which: "split" | "merge", word?: ScriptItem) => {
    if (!history || raw || previewing) return;
    // Keys act on the word being spoken; the phone's word bar passes the word that was tapped.
    const at = word?.kind === "word" ? word : chosen;
    const r = (which === "split" ? splitAtWord : mergeAtWord)(history.present, at?.clipId ?? "", at?.tokenId ?? null, options);
    setMsg("");
    if (r.changed) { setNote(""); setHistory(commit(history, r.project)); } else setNote(r.note ? CAPTION_KEY_MESSAGE[r.note] : "");
  }, [history, raw, previewing, chosen, options]);

  /** Template, case and punctuation are one edit each: undoable, autosaved, and they never touch words or breaks. */
  const chooseStyle = useCallback((next: CaptionStyleSetting, merge?: HistoryMerge) => {
    setNote("");
    setHistory((h) => (!h || sameStyle(h.present.captionStyle, next) ? h : commit(h, setCaptionStyle(h.present, { ...next }), merge)));
  }, []);

  /** An edit to titles or to words' looks: one undo step, or one per drag. */
  const applyLook = useCallback((next: Project, merge?: HistoryMerge) => {
    setNote("");
    setHistory((h) => (!h || next === h.present ? h : commit(h, { ...next, version: h.present.version + 1 }, merge)));
  }, []);

  // Session 16: caption box and safe zones. The box is a STYLE override (one undo step); zones are only a view.
  // The zone figures are measured on 9:16 screens, so they are offered for that shape only.
  const zone = zoneId && ratio === "9:16" ? zoneById(zoneId) ?? null : null;
  const savedBox = useMemo(() => ownBox(baseTemplate, size), [baseTemplate, size]);
  const slowCaptions = useDeferredValue(captions);
  const worstNow = useMemo(() => worstBlock(makeMeasure(baseTemplate), slowCaptions, size, baseTemplate), [slowCaptions, baseTemplate, fontEpoch, size]);
  const boxIsSet = (ratio === "9:16" ? normalizeCaptionStyle(project?.captionStyle).box : normalizeCaptionStyle(project?.captionStyle).boxes?.[ratio]) !== undefined;
  const commitBox = useCallback((b: CaptionBox, byKey?: boolean) => chooseStyle(withBox(history?.present.captionStyle, b, ratio), byKey ? { key: `caption-box-${ratio}`, at: Date.now() } : undefined), [chooseStyle, history, ratio]);
  // The frame and every move of it start from where the caption on screen really is, so each press is seen.
  // An untouched default is drawn inside the clear margins; anything the user moves, inside the template's own.
  const screenBlock = player.block ? { width: (player.block.right - player.block.left) / size.width, height: (player.block.bottom - player.block.top) / size.height } : null;
  const holdCaption = (b: CaptionBox) => holdBox(b, baseTemplate.safeZone, screenBlock);
  const boxShown = holdBox(savedBox, placementFor(baseTemplate, size).zone, screenBlock);
  const nudgeCaption = (d: Dir) => {
    const next = holdCaption(nudgeBox(boxShown, d));
    if (next.cx !== boxShown.cx || next.cy !== boxShown.cy || next.w !== boxShown.w) commitBox(next);
  };
  const resetBox = useCallback(() => chooseStyle(withBox(history?.present.captionStyle, null, ratio)), [chooseStyle, history, ratio]);
  const keepInside = useCallback(() => {
    if (!zone) return;
    const worst = worstBlock(makeMeasure(baseTemplate), captions, size, baseTemplate);
    if (!worst) { setNote("There are no captions to place yet."); return; }
    const fix = fixForZone(zone, savedBox, worst, baseTemplate);
    if (!fix.ok) { setNote(BOX_TEXT.tooBig); return; }
    if (fix.box.cx === savedBox.cx && fix.box.cy === savedBox.cy && fix.box.w === savedBox.w) { setNote(BOX_TEXT.alreadyClear(zone.label)); return; }
    commitBox(fix.box);
    setNote(BOX_TEXT.fixed(zone.label));
  }, [zone, captions, baseTemplate, savedBox, commitBox, size]);
  const zoneProblem = zone && worstNow ? touchesZone(zone, savedBox, worstNow, baseTemplate) : false;

  // Checks (Session 16, SPEC 13.2): rules with numbers; whatever has to be measured from the video is measured here in the browser.
  const [measured, setMeasured] = useState<Measured>({ why: {} });
  const [measuring, setMeasuring] = useState(false);
  const [measuredFor, setMeasuredFor] = useState("");
  // Bumped to measure again: after faces are found, or when asked.
  const [measureAgain, setMeasureAgain] = useState(0);
  const hookAt = useMemo(() => (raw || previewing ? null : hookPieces(segments, (clipId) => ({ keys: reframeOf(clipId), punch: !!shownProject?.sequence.find((c) => c.id === clipId)?.fx?.punch }))), [segments, reframeOf, shownProject, raw, previewing]);
  const card = useMemo(() => endCardSpec(project?.brand), [project?.brand]);
  const hookMusic = openingMusic(shownProject);
  const pieceKey = hookAt ? `${ratio}:${measureAgain}:${JSON.stringify(card)}:${JSON.stringify(hookMusic)}:${hookAt.key}` : "";
  useEffect(() => {
    if (!hookAt) return;
    let stop = false;
    const t = setTimeout(() => {
      setMeasuring(true);
      measureHook(hookAt.opening, hookAt.last, liveMeasureDeps, size, card, hookMusic).catch(() => ({ why: {} }) as Measured).then((m) => { if (!stop) { setMeasured(m); setMeasuring(false); setMeasuredFor(pieceKey); } });
    }, 800);
    return () => { stop = true; clearTimeout(t); setMeasuring(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieceKey]);
  // Speech, not captions: a word hidden from the captions is still heard.
  const voiceStartMs = useMemo(() => (shownProject && !raw && derived.timeMap ? firstVoiceMs(shownProject, derived.timeMap) : null), [shownProject, raw, derived.timeMap]);
  const lastCutOffMs = useMemo(() => (project && !raw && derived.timeMap ? lastCutOff(shownProject ?? project, derived.timeMap, beats) : undefined), [beats, project, shownProject, raw, derived.timeMap]);
  const shownMeasured = useMemo(() => visibleMeasured(measured, broll, segments.length ? segments[segments.length - 1]!.tlEnd : 0, !!card), [measured, broll, segments, card]);
  const hookList = useMemo(() => buildHookList({ captions, voiceStartMs, measured: shownMeasured, firstEffectMs: sfx.placed[0]?.atMs, lastCutOffMs }), [captions, voiceStartMs, shownMeasured, lastCutOffMs, sfx]);
  const pacing = useMemo(() => pacingReport(pacingPieces(segments.flatMap((s) => {
    const fx = shownProject?.sequence.find((c) => c.id === s.clipId)?.fx;
    const v = videos.find((x) => x.id === s.assetId);
    const onScreen = v?.width && v.height ? { srcW: v.width, srcH: v.height, outW: size.width, outH: size.height } : undefined;
    return framingSteps(s, reframeOf(s.clipId) ?? [], { punch: fx?.punch, whip: fx?.whip }, onScreen);
  }), seenBroll(broll, (id) => videos.find((v) => v.id === id)?.durationMs ?? null))), [segments, reframeOf, broll, shownProject, videos, size]);
  const cleanupLeft = useMemo(() => (project ? suggestCleanup(project) : []), [project]);
  const preflightList = useMemo(() => preflight({
    fillersLeft: cleanupLeft.filter((x) => x.kind === "filler").length,
    pausesLeft: cleanupLeft.filter((x) => x.kind === "pause").length,
    durationMs: segments.length ? segments[segments.length - 1]!.tlEnd + (project ? endCardMs(project) : 0) : 0,
    platforms: ZONES.map((z) => ({ id: z.id, label: z.label, maxSeconds: z.maxSeconds ?? null, captionsTouch: worstNow ? touchesZone(z, savedBox, worstNow, baseTemplate) : null })),
    ...(project && !raw ? { title: project.publish?.title ?? "", blankEndCardMs: blankEndCardMs(project.brand) } : {}),
    captionsCut: worstNow?.broken === true,
    ...(shownProject && !raw ? { missingLetters: projectMissingLetters(shownProject, captions, baseTemplate) } : {}),
    ...(shownProject && !raw && derived.timeMap ? { lateCuts: lateCuts(shownProject, derived.timeMap) } : {}),
  }).filter((c) => ratio === "9:16" || !c.id.startsWith("zone-")), [cleanupLeft, segments, worstNow, savedBox, baseTemplate, ratio, project?.brand, project?.publish?.title, raw, shownProject, derived.timeMap]);
  const [lastExport, setLastExport] = useState<ExportMeasured | null>(null);
  const [scopes, setScopes] = useState<ScopesState>({ state: "idle", frame: null, why: "" });
  // The picture at the playhead: which video, which moment, and how it is framed.
  const headSource = useMemo(() => {
    if (raw) return null;
    const over = brollAt(broll, player.timelineMs);
    if (over) {
      const srcMs = Math.round(over.srcStart + player.timelineMs - over.start);
      return { assetId: over.assetId, srcMs, view: viewOf(over.fit ? {} : { keys: [{ t: 0, x: X_SCALE / 2 }] }, srcMs, size) };
    }
    const s = segments.find((x) => player.timelineMs >= x.tlStart && player.timelineMs < x.tlEnd) ?? segments[segments.length - 1];
    if (!s) return null;
    const srcMs = Math.round(segmentSource(s, Math.min(player.timelineMs, s.tlEnd)));
    const punch = !!shownProject?.sequence.find((c) => c.id === s.clipId)?.fx?.punch;
    return { assetId: s.assetId, srcMs, view: viewOf({ keys: reframeOf(s.clipId) ?? undefined, punch }, srcMs, size) };
  }, [segments, player.timelineMs, raw, broll, reframeOf, shownProject, size]);
  const headKey = headSource ? JSON.stringify(headSource) : "";
  const headRef = useRef(headSource);
  headRef.current = headSource;
  // Only the newest reading is shown: an older one that finishes late is dropped.
  const scopeRead = useRef(0);
  const scopesSeen = useRef("");
  const [scopesOn, setScopesOn] = useState(false);
  const readScopes = useCallback(async () => {
    const head = headRef.current;
    if (!head) return;
    const mine = ++scopeRead.current;
    scopesSeen.current = JSON.stringify(head);
    setScopesOn(true);
    setScopes((o) => ({ ...o, state: "reading" }));
    let next: ScopesState;
    try {
      const url = (await liveMeasureDeps.playback(head.assetId)).videoUrl;
      const g = await grabFrames(url, [head.srcMs / 1000], { w: 160 }, [head.view]);
      next = g.ok ? { state: "ok", frame: g.frames[0]!, why: "" } : { state: "unavailable", frame: null, why: g.reason === "cors" ? MEASURE_TEXT.cors : MEASURE_TEXT.noPicture };
    } catch { next = { state: "unavailable", frame: null, why: MEASURE_TEXT.noPicture }; }
    if (mine !== scopeRead.current) return;
    setScopes(next);
    if (next.state !== "ok") setScopesOn(false); // stop following a picture that cannot be read
  }, []);
  // Once the scopes have been asked for, they follow the playhead when it is parked (not while playing).
  useEffect(() => {
    if (!scopesOn || player.playing || scopesSeen.current === headKey) return;
    const t = setTimeout(() => void readScopes(), 400);
    return () => clearTimeout(t);
  }, [scopesOn, headKey, player.playing, readScopes]);

  const picked = useMemo(() => {
    if (!pick) return new Set<string>();
    return new Set((rangeOf(items, pick.anchor, pick.to) ?? []).map((x) => x.key));
  }, [pick, items]);

  /** Cut the picked words, or the word being spoken when none is picked. The pauses between picked words go with them. */
  const cut = useCallback(() => {
    if (!history || raw || previewing) return;
    const run = pick ? rangeOf(items, pick.anchor, pick.to) : chosen ? [chosen] : null;
    const next = run ? cutRange(history.present, run) : null;
    setPick(null);
    if (!run || !next) { setNote(run ? "Those words are already cut." : "Click the word you want to cut first."); return; }
    setMsg("");
    const n = run.filter((x) => x.kind === "word" && !x.removed).length;
    setNote(`Cut ${n} ${n === 1 ? "word" : "words"}. Click a crossed-out word to bring the cut back.`);
    setHistory(commit(history, next));
  }, [history, raw, previewing, pick, items, chosen]);

  const restoreAll = useCallback(() => {
    if (!history || previewing) return;
    const next = restoreAllCuts(history.present);
    setPick(null);
    if (!next) return;
    setNote("Every cut is back.");
    setHistory(commit(history, next));
  }, [history, previewing]);

  const applyPaste = useCallback((next: Project, done: string) => {
    setPreview(null); setPick(null); setRaw(null); setMsg(""); setNote(done);
    setHistory((h) => h && commit(h, next));
  }, []);
  const applySuggestions = useCallback((chosen: CleanupSuggestion[], declined: CleanupSuggestion[]) => {
    setPreview(null); setPick(null); setMsg("");
    setNote(chosen.length ? `Removed ${chosen.length}. Click a crossed-out word or a shortened pause to bring it back, or Undo to bring back all of them.`
      : `Kept ${declined.length}. Clean-up will not offer ${declined.length === 1 ? "it" : "them"} again.`);
    setHistory((h) => h && commit(h, keepDeclined(applyCleanup(h.present, chosen), declined)));
  }, []);
  const offerFillersAgain = useCallback(() => {
    setHistory((h) => h && commit(h, offerKeptFillers(h.present)));
  }, []);
  const chooseAudio = useCallback((next: AudioSettings) => {
    setHistory((h) => h && commit(h, setAudioSettings(h.present, next)));
  }, []);
  // Music (Session 13): each change is one undo step and autosaved, like the sound settings.
  const chooseTrack = useCallback((assetId: string | null) => {
    setHistory((h) => h && commit(h, assetId === null ? removeMusic(h.present) : setMusicTrack(h.present, assetId)));
  }, []);
  const chooseLevels = useCallback((change: { gainDb?: number; duckOn?: boolean; duckAmountDb?: number }) => {
    // A slider reports every notch: one drag is one Undo step.
    const merge = change.duckOn === undefined ? { key: change.gainDb === undefined ? "music-duck" : "music-level", at: Date.now() } : undefined;
    setHistory((h) => h && commit(h, setMusicLevels(h.present, change), merge));
  }, []);

  const nudge = useCallback((c: Cut) => {
    if (!history || raw || previewing || !beats) return;
    const r = nudgeCut(history.present, c.clipId, c.wordId, beats);
    setMsg("");
    if (!r.changed) { setNote(r.reason ?? ""); return; }
    setNote(`Moved the cut ${Math.abs(r.movedMs!)} ms ${r.movedMs! > 0 ? "later" : "earlier"}, onto a beat. Everything after it moved too. Undo puts it back.`);
    setHistory(commit(history, r.project));
  }, [history, raw, previewing, beats]);
  const applyBeatPlan = useCallback((next: Project, moved: number) => {
    setMsg(""); setNote(`Moved ${moved} ${moved === 1 ? "cut" : "cuts"} onto the beat. Undo puts all of them back.`);
    setHistory((h) => h && commit(h, next));
  }, []);

  // Effects (Session 20). Turning on shake or flash also saves this track's beat and hit times, in the same undo step,
  // because the export is planned on the server, which has no other way to know them.
  const trackTimes = beatState.kind === "ready" || beatState.kind === "none" ? { beats: beatState.kind === "ready" ? beatState.grid.beats : [], hits: beatState.hits } : null;
  const changeFx = useCallback((clipId: string, change: FxChange) => {
    if (!history || raw || previewing) return;
    let next = setClipFx(history.present, clipId, change);
    if ((change.punchOn || change.shake || change.flash) && trackTimes) next = setMusicTriggers(next, trackTimes);
    if (next === history.present) return;
    setMsg(""); setNote("");
    // One step for both, so it gets one version number.
    setHistory(commit(history, { ...next, version: history.present.version + 1 }));
  }, [history, raw, previewing, trackTimes]);
  const chooseTempo = (next: TempoChoice | null) => {
    if (!history || raw || previewing || heardBeats.kind !== "ready") return;
    let p = setMusicTempo(history.present, next);
    if (p === history.present) return;
    // Shake and flash already on the old count move to the new one, in the same undo step.
    if (p.music?.triggers) p = setMusicTriggers(p, { beats: timelineBeats(scaleBeats(heardBeats.grid.beats, next ?? undefined), startMs, loopMs), hits: timelineBeats(heardBeats.hits, startMs, loopMs) });
    setMsg(""); setNote("");
    setHistory(commit(history, { ...p, version: history.present.version + 1 }));
  };
  // Where the track starts and whether it repeats. Shake and flash move with it, in the same undo step.
  const chooseTiming = (change: { startMs?: number; loop?: boolean }) => {
    if (!history || raw || previewing) return;
    let p = setMusicTiming(history.present, change);
    if (p === history.present || !p.music) return;
    if (history.present.music?.triggers && (heardBeats.kind === "ready" || heardBeats.kind === "none")) {
      const at = p.music.startMs ?? 0;
      const length = p.music.loop ? musicFiles.find((f) => f.id === p.music!.assetId)?.durationMs ?? null : null;
      const grid = heardBeats.kind === "ready" ? scaleBeats(heardBeats.grid.beats, p.music.tempo) : [];
      p = setMusicTriggers(p, { beats: timelineBeats(grid, at, length), hits: timelineBeats(heardBeats.hits, at, length) });
    }
    setMsg(""); setNote("");
    setHistory(commit(history, { ...p, version: history.present.version + 1 }));
  };
  const chooseBar = () => {
    if (!history || raw || previewing || !beats) return;
    const at = nearestBeat(beats, player.at());
    if (at === null) return;
    // On a track that repeats, a beat of a later pass marks the same beat of every pass.
    const next = setMusicBar(history.present, ((barIndex(beats, beats.indexOf(at), loopMs ? { startMs, loopMs } : null) % 4) + 4) % 4);
    setMsg(""); setNote(next === history.present ? "That beat already starts a bar." : "Bars are now counted from that beat.");
    if (next !== history.present) setHistory(commit(history, next));
  };
  // Speed (Session 22): one undo step.
  const changeSpeed = useCallback((clipId: string, from: number, to: number) => {
    if (!history || raw || previewing) return;
    const r = setClipSpeed(history.present, clipId, from, to);
    setMsg(""); setNote(timelineMessage(r));
    if (r.changed) setHistory(commit(history, r.project));
  }, [history, raw, previewing]);
  const useTrackTimes = useCallback(() => {
    if (history && trackTimes && !raw && !previewing) setHistory(commit(history, setMusicTriggers(history.present, trackTimes)));
  }, [history, trackTimes, raw, previewing]);
  const markWords = useCallback((tokenIds: string[], on: boolean) => {
    setHistory((h) => h && commit(h, setEmphasis(h.present, tokenIds, on)));
  }, []);
  const emphasised = useMemo(() => new Set(project?.tokens.filter((t) => t.emphasis).map((t) => t.id)), [project?.tokens]);
  // The words the "Mark as keyword" button acts on: the picked ones, else the one being spoken.
  const markTargets = (pick ? rangeOf(items, pick.anchor, pick.to) ?? [] : chosen ? [chosen] : []).filter((x) => x.kind === "word" && !x.removed).map((x) => (x.kind === "word" ? x.tokenId : ""));
  const allMarked = markTargets.length > 0 && markTargets.every((id) => emphasised.has(id));

  const allHidden = markTargets.length > 0 && markTargets.every((id) => project?.tokens.some((t) => t.id === id && t.captionHidden));
  const hideWords = (tokenIds: string[], hidden: boolean) => {
    if (!history || raw || previewing) return;
    const r = setCaptionHidden(history.present, tokenIds, hidden);
    if (!r.changed) return;
    setMsg(""); setNote(hidden ? "Hidden from captions. It is still heard. Undo takes it back." : "Shown in captions again.");
    setHistory(commit(history, r.project));
  };

  // B-roll (Session 21): each change is one undo step.
  const wordItems = (pick ? rangeOf(items, pick.anchor, pick.to) ?? [] : chosen ? [chosen] : []).flatMap((x) => (x.kind === "word" && !x.removed ? [x] : []));
  const brollWords = wordItems.length && wordItems.every((x) => x.clipId === wordItems[0]!.clipId) ? wordItems : null;
  const brollDone = (r: BrollResult, done: string) => {
    if (!history) return;
    setMsg("");
    if (!r.changed) { setNote(r.note && r.note !== "no_change" ? BROLL_MESSAGE[r.note] : ""); return; }
    setNote(done);
    setHistory(commit(history, r.project));
  };
  const freeBrollId = () => {
    const used = new Set((history?.present.overlays ?? []).map((o) => o.id));
    let n = 1;
    while (used.has(`br-${n}`)) n++;
    return `br-${n}`;
  };
  const addBroll = (assetId: string) => {
    if (!history || raw || previewing || !brollWords) return;
    brollDone(addOverlay(history.present, { id: freeBrollId(), clipId: brollWords[0]!.clipId, firstTokenId: brollWords[0]!.tokenId, lastTokenId: brollWords[brollWords.length - 1]!.tokenId, assetId }),
      "Added B-roll. Your voice and captions are unchanged. Undo removes it.");
  };
  const swapBroll = (assetId: string) => {
    if (!history || raw || previewing || !targetClip) return;
    brollDone(swapClip(history.present, targetClip.id, assetId, freeBrollId()), "Swapped the picture of the line. Its voice stays. Undo brings the picture back.");
  };
  // The words that have B-roll, marked in the script.
  const brolled = useMemo(() => {
    const out = new Set<string>();
    if (!project?.overlays) return out;
    const index = new Map(project.tokens.map((t, i) => [t.id, i]));
    for (const o of project.overlays) {
      for (let i = index.get(o.firstTokenId) ?? 0; i <= (index.get(o.lastTokenId) ?? -1); i++) out.add(`${o.clipId}:${project.tokens[i]!.id}`);
    }
    return out;
  }, [project]);

  // Sound effects (Session 23): each change is one undo step.
  const sfxDone = (r: SfxResult, done: string) => {
    // The newest history: finding a hit point takes a moment, and edits made meanwhile keep their own undo steps.
    const h = histRef.current;
    if (!h || raw || previewing) return;
    setMsg("");
    if (r.changed) { setNote(r.left ? `Added ${r.added} sound effect${r.added === 1 ? "" : "s"}. ${SFX_MESSAGE.too_many} ${r.left} mark${r.left === 1 ? " has" : "s have"} none.` : done); setHistory(commit(h, r.project)); } else setNote(r.note && r.note !== "no_change" ? SFX_MESSAGE[r.note] : "");
  };
  const cutChoices = useMemo((): CutChoice[] => {
    if (!shownProject || raw || !derived.timeMap) return [];
    const word = new Map(shownProject.tokens.map((t) => [t.id, t.text ?? ""]));
    return cutsOf(derived.timeMap, shownProject).flatMap((c) => (c.anchor ? [{ clipId: c.clipId, wordId: c.anchor, atMs: c.at, word: word.get(c.anchor) ?? "" }] : []));
  }, [shownProject, raw, derived.timeMap]);
  const total = segments.length ? segments[segments.length - 1]!.tlEnd : 0;
  const nearest = beats ? nearestBeat(beats, player.timelineMs) : null;
  const sfxBeat = nearest !== null && nearest < total ? nearest : null;
  // Only when the beats are known can a sound be said to be off them (not while loading, after a failure or with no music).
  const offBeat = useMemo(() => new Set(beatState.kind !== "ready" && beatState.kind !== "none" ? [] : sfx.placed.filter((x) => x.sfx.anchor.on === "beat" && !(beats && onBeat(beats, x.atMs))).map((x) => x.sfx.id)), [sfx, beats, beatState.kind]);
  const placeSounds = (sound: NewSound, where: CutChoice[] | { beatMs: number } | { start: true }, gainDb: number, hitUnread = false) => {
    // The newest history: finding an uploaded file's hit point takes a moment.
    const h = histRef.current;
    if (!h) return;
    const anchors: SfxAnchor[] = Array.isArray(where) ? where.map((c) => ({ on: "cut", clipId: c.clipId, wordId: c.wordId })) : "start" in where ? [{ on: "start" }] : [{ on: "beat", atMs: where.beatMs }];
    sfxDone(addSfx(h.present, sound, anchors, gainDb), hitUnread ? SFX_TEXT.readFailed : "Added the sound effect. Undo removes it.");
  };
  const findHit = async (assetId: string): Promise<number | null> => {
    try {
      const url = (await api<{ audioUrl: string }>(`/api/assets/${assetId}/playback`)).audioUrl;
      return detectHitMs(await decodeMono(url), SAMPLE_RATE);
    } catch { return null; }
  };

  // How long each shortened pause now plays, for the script.
  const shortened = useMemo(() => {
    const out = new Map<string, number>();
    const tm = derived.timeMap;
    if (!tm || !shownProject) return out;
    const marked = new Set(shownProject.sequence.flatMap((c) => (c.tightened ?? []).map((id) => `${c.id}:${id}`)));
    if (marked.size === 0) return out;
    for (const it of items) {
      if (it.kind !== "gap" || it.removed || it.held) continue;
      const ms = playedMs(tm, it.clipId, it.start, it.end);
      if (ms < it.end - it.start) out.set(it.key, ms);
    }
    return out;
  }, [derived.timeMap, shownProject, items]);

  // Timeline edits (Session 12). Each is one undo step, autosaved, and says why when nothing happens.
  const selectedClip = project?.sequence.some((c) => c.id === clipPick) ? clipPick : null;
  const timelineEdit = useCallback((run: (p: Project) => TimelineResult, done: string) => {
    if (!history || raw || previewing) return;
    const r = run(history.present);
    setMsg("");
    if (r.changed) { setNote(done); setPick(null); setHistory(commit(history, r.project)); } else setNote(timelineMessage(r));
  }, [history, raw, previewing]);
  const splitNow = useCallback(() => {
    if (!history || raw || previewing) return;
    const at = splitTokenAt(history.present, keys.current.player.at());
    if (!at) { setNote("Move the playhead into a clip, away from its very start or end, then press S."); return; }
    timelineEdit((p) => splitClip(p, at.clipId, at.tokenId, newClipId(p)), "Split the clip at the playhead. Nothing moved, and the captions are unchanged.");
  }, [history, raw, previewing, timelineEdit]);
  const removeClip = useCallback((id: string | null) => {
    if (!history || !id || raw || previewing) return;
    if (history.present.sequence.length < 2) { setNote("A project needs at least one clip. Cut words in the script instead."); return; }
    setClipPick(null);
    timelineEdit((p) => rippleDeleteClip(p, id), "Removed the clip and closed the gap. Undo brings it back.");
  }, [history, raw, previewing, timelineEdit]);
  const reuseLine = useCallback((id: string) => timelineEdit((p) => reuseClip(p, id, newClipId(p)), "Added the line again, right after. Move it where you want it. Undo takes it back."), [timelineEdit]);
  const joinLine = useCallback((id: string) => timelineEdit((p) => joinClips(p, id), "Joined with the next line. Undo takes it back."), [timelineEdit]);
  const trimEdge = useCallback((id: string, edge: "start" | "end", tokenId: string) => timelineEdit((p) => trimClip(p, id, edge, tokenId), "Trimmed the clip. Undo brings back what was cut off."), [timelineEdit]);
  const stepEdge = useCallback((id: string, edge: "start" | "end", direction: "longer" | "shorter") => timelineEdit((p) => stepTrim(p, id, edge, direction), "Trimmed the clip by one word edge. Undo brings it back."), [timelineEdit]);
  const moveClip = useCallback((id: string, to: number) => {
    if (!history || to < 0 || to >= history.present.sequence.length) return;
    timelineEdit((p) => reorderClip(p, id, to), "Moved the clip. Every caption moved with it.");
  }, [history, timelineEdit]);

  /** The pacing fix (a rule): split a long shot 5 s in, at a word, and punch in (or back out) from there. */
  const punchFrom = useCallback((startMs: number) => {
    if (!history) return;
    const at = splitTokenAt(history.present, startMs + PACING_LIMITS.sameFramingMs);
    if (!at) { setNote("There is no word to split at around 5 s into that shot."); return; }
    timelineEdit((p) => {
      const id = newClipId(p);
      const split = splitClip(p, at.clipId, at.tokenId, id);
      if (!split.changed) return split;
      const punched = p.sequence.find((c) => c.id === at.clipId)?.fx?.punch === true;
      const next = setClipFx(split.project, id, { punch: !punched });
      return { ...split, project: { ...next, version: split.project.version } };
    }, "Split the shot and changed how close the second part is. Undo takes it back.");
  }, [history, timelineEdit]);

  const labelLines = useCallback((labels: Record<string, string>) => {
    // Leaving a label box without changing it must not clear the note on screen.
    if (histRef.current && !setLabels(histRef.current.present, labels).changed) return;
    timelineEdit((p) => setLabels(p, labels), "Labelled. Undo takes it back.");
  }, [timelineEdit]);
  const thumbs = useThumbs(project ?? null);
  const waves = useWaveforms([...new Set(derived.segments.map((s) => s.assetId))].join(","), async (id) => (await liveMeasureDeps.playback(id)).waveformUrl);

  // Framing (Session 14). The panel acts on the clip selected on the timeline, else the clip under the playhead.
  const atHead = useMemo(() => {
    if (raw || segments.length === 0) return null;
    const s = segments.find((x) => player.timelineMs >= x.tlStart && player.timelineMs < x.tlEnd) ?? segments[segments.length - 1]!;
    return { clipId: s.clipId, srcMs: Math.round(segmentSource(s, Math.min(player.timelineMs, s.tlEnd))) };
  }, [raw, segments, player.timelineMs]);
  const targetId = selectedClip ?? atHead?.clipId ?? null;
  const targetClip = project?.sequence.find((c) => c.id === targetId) ?? null;
  // The size of the chosen clip's own video. The player's is of whatever is under the playhead.
  const targetFile = videos.find((v) => v.id === targetClip?.assetId);
  const underPlayhead = project?.sequence.find((c) => c.id === atHead?.clipId)?.assetId;
  const targetSource = targetFile?.width && targetFile.height ? { w: targetFile.width, h: targetFile.height } : underPlayhead === targetClip?.assetId ? player.source : null;
  const targetSrcMs = atHead && atHead.clipId === targetId ? atHead.srcMs : null;
  const [auto, setAuto] = useState<AutoState>({ kind: "idle", text: "" });
  const autoStop = useRef<{ cancelled: boolean; abandon?: boolean }>({ cancelled: false });
  useEffect(() => () => { autoStop.current.cancelled = true; }, []);
  // Which clip the last Auto-reframe message is about.
  const autoClip = useRef<string | null>(null);
  const autoAsset = useRef("");
  const reframeEdit = useCallback((run: (p: Project) => ReframeResult, done: string) => {
    if (!history || raw || previewing) return;
    const r = run(history.present);
    setMsg("");
    if (r.changed) { setNote(done); setHistory(commit(history, r.project)); } else setNote(r.note ? REFRAME_MESSAGE[r.note] : "");
  }, [history, raw, previewing]);
  const fillClip = useCallback(() => {
    if (!project || !targetClip) return;
    const range = clipSourceRange(project, targetClip);
    if (range) reframeEdit((p) => setReframeKey(p, targetClip.id, range.start, X_SCALE / 2, ratio), "Filling the frame. Move the position slider to choose what shows.");
  }, [project, targetClip, reframeEdit, ratio]);
  const fitClip = useCallback(() => { if (targetClip) reframeEdit((p) => setReframeKeys(p, targetClip.id, null, ratio), framingKeys(targetClip, ratio) ? "Back to the whole picture. Undo brings the crop positions back." : "Showing the whole picture. “Reframe every clip” leaves this clip as it is."); }, [targetClip, reframeEdit, ratio]);
  const followClip = useCallback(() => { if (targetClip && ratio !== "9:16") reframeEdit((p) => followNineSixteen(p, targetClip.id, ratio), `${ratio} uses the 9:16 framing again.`); }, [targetClip, reframeEdit, ratio]);
  // The exact playhead at this moment (the shown time moves in tenths of a second), as a time in this clip's video.
  const exactSrcMs = useCallback(() => {
    if (!targetClip) return null;
    const ms = keys.current.player.at();
    const s = segments.find((x) => x.clipId === targetClip.id && ms >= x.tlStart && ms <= x.tlEnd);
    return s ? Math.round(segmentSource(s, ms)) : targetSrcMs;
  }, [targetClip, targetSrcMs, segments]);
  const setCropPercent = useCallback((pct: number) => {
    const at = exactSrcMs();
    if (targetClip && at !== null) reframeEdit((p) => setReframeKey(p, targetClip.id, at, xOfPercent(pct), ratio), "Set the crop position at the playhead.");
  }, [targetClip, exactSrcMs, reframeEdit, ratio]);
  const setCropHeight = useCallback((pct: number) => {
    const at = exactSrcMs();
    if (!targetClip || at === null) return;
    const x = clampX(pathAt(framingKeys(targetClip, ratio) ?? [], at));
    reframeEdit((p) => setReframeKey(p, targetClip.id, at, x, ratio, xOfPercent(pct)), "Set the crop height at the playhead.");
  }, [targetClip, exactSrcMs, reframeEdit, ratio]);
  const removeCropKey = useCallback((t: number) => { if (targetClip) reframeEdit((p) => removeReframeKey(p, targetClip.id, t, ratio), "Removed that crop position."); }, [targetClip, reframeEdit, ratio]);
  const goCropKey = useCallback((t: number) => { const tm = derived.timeMap; if (tm && targetClip) void player.seek(timelineOfSource(tm, targetClip.id, t)); }, [derived.timeMap, targetClip, player]);
  // The faces last read for each video, for choosing by hand who is on screen.
  const [faceTracks, setFaceTracks] = useState<ReadonlyMap<string, FaceTrack>>(new Map());
  const keepTrack = useCallback((assetId: string, track: FaceTrack) => setFaceTracks((m) => new Map(m).set(assetId, track)), []);
  const autoReframe = useCallback(async (again = false) => {
    if (!targetClip || !history || raw || previewing || auto.kind === "working") return;
    const clipId = targetClip.id;
    const stop = { cancelled: false, abandon: false };
    autoStop.current = stop;
    autoClip.current = clipId;
    autoAsset.current = targetClip.assetId;
    setAuto({ kind: "working", text: "" });
    const r = await findFaces(targetClip.assetId, liveDeps, stop, again, (percent) => setAuto({ kind: "working", text: "", percent }), needFaces(history.present, targetClip.assetId, durations), alsoFaces(history.present, targetClip.assetId, durations));
    if (stop.cancelled) return;
    setMeasureAgain((n) => n + 1); // the face check can run now
    if (!r.ok) { setAuto({ kind: "problem", text: r.text }); return; }
    keepTrack(targetClip.assetId, r.track);
    const shape = shapeToFollow(history.present, targetClip, ratio);
    const out = RATIO_SIZE[shape];
    if (nothingToCrop(r.track.width, r.track.height, out.width, out.height)) { setAuto({ kind: "done", text: REFRAME_TEXT.nothingToCrop }); return; }
    const path = planReframe(segmentFor(r.track, history.present, targetClip), out.width, out.height, speechOf(history.present, targetClip.assetId));
    if (!path) { setAuto({ kind: "problem", text: REFRAME_TEXT.noFace }); return; }
    // The newest history (the edit may have moved on while the faces were being found), read now, not inside an updater.
    const h = histRef.current;
    const res = h ? applyReframePath(h.present, clipId, path, shape) : null;
    if (h && res?.changed) setHistory(commit(h, res.project));
    if (res?.changed) setAuto({ kind: "done", text: hasSpeakerScores(r.track) ? REFRAME_TEXT.followsTalker : REFRAME_TEXT.followsFace });
    else if (res?.note === "no_change") setAuto({ kind: "done", text: REFRAME_TEXT.unchanged });
    else setAuto({ kind: "problem", text: res?.note === "unknown_clip" || !res?.note ? "That clip is no longer in the timeline." : REFRAME_MESSAGE[res.note] });
  }, [targetClip, history, raw, previewing, auto.kind, ratio, keepTrack, durations]);

  // Every clip that has no crop of its own in this shape; a position set by hand is never overwritten. One undo step.
  const autoReframeAll = useCallback(async () => {
    if (!targetClip || !history || raw || previewing || auto.kind === "working") return;
    const due = (p: Project, c: Project["sequence"][number]) => needsFraming(c, ratio) || stoppedShort(p, c, ratio);
    const todo = history.present.sequence.filter((c) => due(history.present, c));
    if (!todo.length) { setAuto({ kind: "done", text: REFRAME_TEXT.allFramed }); return; }
    const stop = { cancelled: false, abandon: false };
    autoStop.current = stop;
    autoClip.current = targetClip.id;
    setAuto({ kind: "working", text: "" });
    const paths = new Map<string, ReturnType<typeof planReframe>>(); // by video and shape
    const shapeOf = new Map(todo.map((c) => [c.id, shapeToFollow(history.present, c, ratio)]));
    const pathKey = new Map<string, string>(); // a long video is searched, and planned, in parts
    let problem = "";
    let shaped = 0; // clips of a video that is already this shape
    for (const assetId of new Set(todo.map((c) => c.assetId))) {
      autoAsset.current = assetId;
      setAuto({ kind: "working", text: "" }); // the next file starts from nothing
      const r = await findFaces(assetId, liveDeps, stop, false, (percent) => setAuto({ kind: "working", text: "", percent }), needFaces(history.present, assetId, durations), alsoFaces(history.present, assetId, durations));
      if (stop.cancelled) return;
      if (!r.ok) { problem = r.text; continue; }
      keepTrack(assetId, r.track);
      for (const c of todo.filter((c) => c.assetId === assetId)) {
        const shape = shapeOf.get(c.id)!, out = RATIO_SIZE[shape];
        if (nothingToCrop(r.track.width, r.track.height, out.width, out.height)) shaped++;
        else {
          const part = segmentFor(r.track, history.present, c);
          const key = `${assetId} ${shape} ${part.frames[0]?.t ?? 0}`;
          if (!paths.has(key)) paths.set(key, planReframe(part, out.width, out.height, speechOf(history.present, assetId)));
          pathKey.set(c.id, key);
        }
      }
    }
    setMeasureAgain((n) => n + 1);
    const h = histRef.current;
    if (!h) return;
    let next = h.present;
    let done = 0;
    let full = 0; // clips whose crop positions the project has no room for
    for (const c of todo) {
      const shape = shapeOf.get(c.id)!;
      const path = paths.get(pathKey.get(c.id) ?? "");
      const now = next.sequence.find((x) => x.id === c.id);
      if (!path || !now || !due(next, now)) continue; // gone, or framed by hand meanwhile
      const res = applyReframePath(next, c.id, path, shape);
      if (res.changed) { next = res.project; done++; }
      else if (res.note === "project_full") full++;
    }
    // One edit, one version step, however many clips it framed.
    if (done) setHistory(commit(h, { ...next, version: h.present.version + 1 }));
    const wanted = todo.length - shaped;
    const text = wanted ? `${full ? REFRAME_TEXT.allFull(done, wanted, REFRAME_MESSAGE.project_full) : REFRAME_TEXT.allDone(done, wanted)}${problem ? ` ${problem}` : ""}` : REFRAME_TEXT.nothingToCrop;
    setAuto({ kind: problem || full || (wanted && !done) ? "problem" : "done", text });
  }, [targetClip, history, raw, previewing, auto.kind, ratio, keepTrack, durations]);

  const targetTrack = targetClip ? faceTracks.get(targetClip.assetId) : undefined;
  const faceList = useMemo(() => (targetTrack && targetSrcMs !== null ? faceChoices(targetTrack, targetSrcMs, RATIO_SIZE[ratio].width, RATIO_SIZE[ratio].height) : null), [targetTrack, targetSrcMs, ratio]);
  const showFace = useCallback((choice: FaceChoice | null) => {
    const at = exactSrcMs();
    if (targetClip && at !== null) reframeEdit((p) => setReframeShot(p, targetClip.id, at, choice ?? { x: X_SCALE / 2, z: 0 }, ratio), choice ? "Showing that person until the next cut." : "Showing the whole picture until the next cut.");
  }, [targetClip, exactSrcMs, reframeEdit, ratio]);

  const cancelAuto = useCallback(() => {
    const clip = project?.sequence.find((c) => c.id === autoClip.current);
    autoStop.current.cancelled = true;
    autoStop.current.abandon = true; // if the job is only now being created, cancel it as soon as it exists
    setAuto({ kind: "done", text: REFRAME_TEXT.stopped });
    const assetId = autoAsset.current || clip?.assetId;
    if (assetId) void liveDeps.cancel?.(assetId).catch(() => setAuto({ kind: "problem", text: REFRAME_TEXT.stopFailed }));
  }, [project]);

  // The draft (Session 15): built once the transcript is in the project, as ONE commit, so one Undo takes all of it back.
  const [draftInfo, setDraftInfo] = useState<{ report: DraftReport; note: string; result: Project | null; rejected: ReadonlySet<string>; problem: NonNullable<HookResult["note"]> | null } | null>(null);
  const draftDone = useRef(0);
  const draftAdded = useRef(0);
  useEffect(() => {
    if (!draft || !history || draft.n === draftDone.current) return;
    // Asking for a draft of a removed video brings its script back first.
    if (history.present.excluded?.includes(draft.assetId) && draft.n !== draftAdded.current) {
      draftAdded.current = draft.n;
      void addScript(draft.assetId);
      return;
    }
    if (!history.present.tokens.some((t) => t.assetId === draft.assetId)) return; // the transcript is still being merged: runs again when it is
    draftDone.current = draft.n;
    setMeasureAgain((n) => n + 1);
    const r = applyDraft(history.present, draft.assetId, draft.faces);
    const committed = r.changed ? commit(history, r.project) : history;
    if (committed !== history) setHistory(committed);
    // Refused for size: nothing changed, so there is nothing to report and "Undo draft" must not take an earlier step back.
    if (r.changed && committed.present === history.present) return;
    const next = committed === history ? null : committed;
    // What was committed, not what the draft returned: a commit may tidy what hangs on a cut.
    setDraftInfo({ report: r.report, note: draft.note, result: next?.present ?? null, rejected: new Set(), problem: null });
    setLeftTab("script");
    setPhoneTab("script");
  }, [draft, history, addScript]); // setters are stable
  const hook = useMemo(() => (project && draftInfo ? suggestHooks(project, draftInfo.rejected, 1)[0] ?? null : null), [project, draftInfo]);
  const rejectHook = useCallback((c: HookCandidate) => setDraftInfo((d) => d && { ...d, rejected: new Set([...d.rejected, c.id]), problem: null }), []);
  const useHook = useCallback((c: HookCandidate) => {
    const h = histRef.current;
    if (!h || raw || previewing) return;
    const r = acceptHook(h.present, c);
    if (r.changed) { setHistory(commit(h, r.project)); setNote("Moved to the start. Undo puts it back."); setDraftInfo((d) => d && { ...d, problem: null }); }
    else setDraftInfo((d) => d && { ...d, problem: r.note ?? "no_change" });
  }, [raw, previewing]);
  const undoDraft = useCallback(() => setHistory((h) => (h && draftInfo?.result && h.present === draftInfo.result ? undo(h) : h)), [draftInfo]);

  // The Hook lab (Session 24). An opening is a derived project: previewing shows it without saving, using it is one commit.
  const [labOpen, setLabOpen] = useState(false);
  const [labPicks, setLabPicks] = useState<HookPicks>({});
  const openingExports = useOpeningExports(projectId);
  const savedExports = useSavedExports(projectId, !!history?.present.saved);
  const openLab = () => { player.pause(); setPreview(null); setPick(null); setRaw(null); setExportOpen(false); setLabOpen(true); };
  const useOpening = (kind: OpeningKind, next: Project) => {
    if (!history) return;
    setPreview(null); setLabOpen(false); setMsg(""); setLabPicks({});
    setNote(`Now using the “${OPENING_NAME[kind]}” opening. Undo brings your own back.`);
    setHistory(commit(history, { ...next, version: history.present.version + 1 }));
    afterSegments.current = () => void player.seek(0);
  };
  const previewOpening = (kind: OpeningKind, next: Project) => {
    if (!project) return;
    setLabOpen(false); setNote("");
    setPreview({ id: `opening:${kind}`, of: project, project: next });
    afterSegments.current = () => void player.seek(0).then(() => player.play());
  };
  const stopPreview = () => { player.pause(); setPreview(null); afterSegments.current = () => void player.seek(0); };

  // Export for posting (Session 26, 26b). The post details are part of the project; they never change the video.
  const [postOpen, setPostOpen] = useState(false);
  const exportButton = useRef<HTMLButtonElement>(null);
  // An export started from the Export menu or the posting screen shows in the saved clips too.
  const refreshSaved = savedExports.refresh;
  const hasSaved = !!history?.present.saved;
  useEffect(() => { if (hasSaved && !exportOpen && !postOpen) void refreshSaved(); }, [exportOpen, postOpen, hasSaved, refreshSaved]);
  const openPost = () => { player.pause(); setPick(null); setRaw(null); setExportOpen(false); if (previewing) stopPreview(); setPostOpen(true); };
  const closePost = () => { setPostOpen(false); setTimeout(() => exportButton.current?.focus()); };
  // An edit that would have made the project too big to save was not made (history.ts): say so, not that it was done.
  const refused = history?.refused ?? 0;
  useEffect(() => { if (refused) { setNote(""); setMsg(EDIT_TOO_BIG); } }, [refused]);
  const changePublish = useCallback((change: PublishChange) => setHistory((h) => h && commit(h, setPublish(h.present, change))), []);
  const changeBrand = useCallback((change: BrandChange) => setHistory((h) => h && commit(h, setBrand(h.present, change))), []);
  // Worked out only when something has to be compared with it.
  const keyNow = useMemo(() => {
    const known = new Map<Ratio, string>();
    return (of: Ratio = "9:16") => { let k = known.get(of); if (k === undefined) { k = project ? renderKey(project, of) : ""; known.set(of, k); } return k; };
  }, [project]);

  // The command bar (Session 25). Its changes are worked out first; applying them is one commit.
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandNext, setCommandNext] = useState<Project | null>(null);
  const openCommand = () => {
    if (itemsRef.current.length === 0) return; // no script yet: the button is disabled, so the shortcut does nothing too
    player.pause(); setPick(null); setRaw(null); setExportOpen(false);
    if (previewing) stopPreview();
    setCommandOpen(true);
  };
  const previewCommand = (next: Project) => {
    if (!project) return;
    setCommandOpen(false); setNote(""); setCommandNext(next);
    setPreview({ id: "command", of: project, project: next });
    afterSegments.current = () => void player.seek(0).then(() => player.play());
  };
  const applyCommand = (next: Project, count: number) => {
    if (!history) return;
    player.pause(); setPreview(null); setCommandOpen(false); setMsg("");
    const after = commit(history, { ...next, version: history.present.version + 1 });
    // Changes that undo one another leave no step behind, so Undo must not be offered for them.
    setNote(after === history ? "Those changes cancel each other out, so nothing changed." : `Applied ${count} ${count === 1 ? "change" : "changes"}. Undo takes ${count === 1 ? "it" : "them all"} back.`);
    setHistory(after);
  };
  /** A moment from a long recording, alone on the timeline. Preview shows it without saving; opening is one Undo step. */
  const previewMoment = (next: Project | null) => {
    if (!next || !project) { if (preview?.id === "moment") stopPreview(); return; }
    player.pause(); setPick(null); setRaw(null);
    setPreview({ id: "moment", of: project, project: next });
    afterSegments.current = () => void player.seek(0).then(() => player.play());
  };
  /** Saved clips. `moved` = another timeline came on, so nothing picked or half done on the old one carries over. */
  const applyClips = (next: Project, done: string, moved: boolean) => {
    if (!history) return;
    if (moved) { player.pause(); setPreview(null); setPick(null); setClipPick(null); setTrimLine(null); setRaw(null); setDraftInfo(null); setLastExport(null); if (auto.kind === "working") cancelAuto(); }
    setMsg("");
    setHistory(commit(history, { ...next, version: history.present.version + 1 }));
    setNote(done);
    if (moved) afterSegments.current = () => void player.seek(0);
  };
  const previewKind = previewing?.id.startsWith("opening:") ? (previewing.id.slice(8) as OpeningKind) : null;

  /** A word edit, optionally followed by a caption split or join where the text cursor was. */
  const finish = useCallback((tokenId: string, text: string | null, cursor?: Cursor) => {
    setEditing(null);
    if (text === null) return;
    setHistory((h) => {
      if (!h) return h;
      const r = tryEditWord(h.present, tokenId, text);
      setMsg(r.error ? WORD_EDIT_MESSAGE[r.error] : "");
      const edited = commit(h, r.project);
      if (!cursor || r.error) return edited;
      try {
        const run = cursor.which === "split" ? splitAtCursor : mergeAtCursor;
        const moved = run(r.project, cursor.clipId, tokenId, cursor.offset, optionsRef.current);
        setNote("");
        // The new spelling and the caption break are one key press, so one Undo.
        return moved.changed ? commit(h, { ...moved.project, version: h.present.version + 1 }) : edited;
      } catch (e) {
        if (!(e instanceof CoreError)) throw e;
        setNote(CAPTION_KEY_MESSAGE.not_shown);
        return edited;
      }
    });
  }, []);

  const addWord = useCallback((it: ScriptItem, text: string | null) => {
    setAdding(null);
    if (text === null || !text.trim()) return;
    setHistory((h) => {
      if (!h) return h;
      const assetId = h.present.sequence.find((c) => c.id === it.clipId)?.assetId;
      if (!assetId) return h;
      try {
        const r = insertWord(h.present, it.clipId, { id: newWordId(h.present, assetId), afterTokenId: it.tokenId, text });
        setMsg(""); setNote("Added the word to the captions. Its time is estimated, and the sound is unchanged.");
        return commit(h, r.project);
      } catch (e) {
        if (!(e instanceof CoreError)) throw e;
        setMsg(e.code === "bad_text" ? "Type one word, without spaces." : "A word can't be added there.");
        return h;
      }
    });
  }, []);

  /** Left and Right move between words. A crossed-out word is only focused: clicking it would bring it back. */
  const step = useCallback((key: string, dir: 1 | -1) => {
    const next = neighbourWord(itemsRef.current, key, dir);
    if (!next) return;
    [...document.querySelectorAll<HTMLElement>(".script [data-key]")].find((el) => el.dataset.key === next.key)?.focus();
    if (next.kind === "word" && !next.removed) { setPick({ anchor: next.key, to: next.key }); jump(next); }
  }, [jump]);

  // Once per edit or selection: it reads the transcript, and four panels show it.
  const targetLabel = useMemo(() => (project && targetClip ? clipLabel(project, targetClip.id) : ""), [project, targetClip?.id]);
  // One identity until something a word shows changes, so the memoised script is left alone while only the playhead moves.
  const scriptWord = useCallback((it: ScriptItem, i: number) => <Word it={it} startReason={i > 0 ? starts.get(it.key) ?? null : null} active={player.active === it.key} emph={it.kind === "word" && emphasised.has(it.tokenId)} covered={it.kind === "word" && brolled.has(`${it.clipId}:${it.tokenId}`)} selected={picked.has(it.key)} shortMs={shortened.get(it.key) ?? null} editing={editing === it.key} adding={adding === it.key} click={click} edit={setEditing} finish={finish} add={addWord} step={step} />,
    [starts, player.active, emphasised, brolled, picked, shortened, editing, adding, click, finish, addWord, step]);

  // Delete on something in the timeline acts on that thing: a sound, a piece of B-roll, or the clip it is in.
  const deleteInTimeline = (el: HTMLElement): boolean => {
    const sound = el.closest<HTMLElement>("[data-sfx]")?.dataset.sfx;
    if (sound) { if (history) sfxDone(removeSfx(history.present, sound), "Removed the sound effect. Undo brings it back."); return true; }
    const over = el.closest<HTMLElement>("[data-broll]")?.dataset.broll;
    if (over) { if (history && !raw && !previewing) brollDone(removeOverlay(history.present, over), "Removed the B-roll. Undo brings it back."); return true; }
    if (el.closest(".tl-captions, .tl-sections")) return true; // nothing to delete there
    const clip = el.closest<HTMLElement>("[data-clip]")?.dataset.clip ?? selectedClip;
    if (!clip) return false;
    removeClip(clip);
    return true;
  };

  const keys = useRef({ capKey, player, cut, splitNow, deleteInTimeline, labOpen: labOpen || postOpen, commandOpen, openCommand });
  keys.current = { capKey, player, cut, splitNow, deleteInTimeline, labOpen: labOpen || postOpen, commandOpen, openCommand };
  useEffect(() => {
    const is = (t: EventTarget | null, selector: string): t is HTMLElement => t instanceof HTMLElement && !!t.closest(selector);
    // Where letters are being typed (the browser's own undo works there)…
    const typing = (t: EventTarget | null) => is(t, "textarea, [contenteditable='true'], input:not([type='range']):not([type='checkbox']):not([type='radio']):not([type='button']):not([type='file'])");
    const position = (t: EventTarget | null) => is(t, "input[data-position]");
    // Enter, Space, Backspace and Delete belong to us only on the page body, the position slider or a script word, never on another control.
    const ours = (t: EventTarget | null) => !(t instanceof HTMLElement) || t === document.body || (!!t.closest(".script, .stage") && !t.closest(".line-head")) || position(t);
    const down = (e: KeyboardEvent) => {
      // Ctrl/Cmd+K opens the command bar from anywhere, also from a text field.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k" && !keys.current.labOpen) { e.preventDefault(); if (!keys.current.commandOpen) keys.current.openCommand(); return; }
      if (typing(e.target) || keys.current.labOpen || keys.current.commandOpen) return; // the Hook lab, the posting screen and the command bar cover the editor: its keys do nothing there
      // Undo works from a dropdown, a tick box or a slider too: they are where the change being undone was just made.
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k !== "z" && k !== "y") return;
        e.preventDefault();
        stepHistory(k === "y" || e.shiftKey ? "redo" : "undo");
        return;
      }
      if (e.altKey || e.repeat) return;
      const k = e.key.toLowerCase();
      // A control keeps its keys. A slider other than the playback position still lets the playback keys through.
      if (is(e.target, "input, select") && !position(e.target) && !(is(e.target, "input[type='range']") && [" ", "j", "k", "l"].includes(k))) return;
      // Enter and Space press a focused button (a pause, a cut word, "Accept all"). Only an uncut script word gives them up.
      if ((e.key === "Enter" || e.key === " ") && e.target instanceof HTMLButtonElement && !e.target.matches(".script .word:not(.cut)")) return;
      const { capKey: ck, player: pl, cut: cutNow, splitNow: splitHere, deleteInTimeline: dropHere } = keys.current;
      // A Mac's delete key is Backspace, so it cuts there, and Shift with it joins captions.
      const onMac = isMac();
      const deletes = e.key === "Delete" || (onMac && e.key === "Backspace" && !e.shiftKey);
      const joins = e.key === "Backspace" && (!onMac || e.shiftKey);
      if (e.key === "Enter" && ours(e.target)) { e.preventDefault(); ck("split"); }
      else if (deletes && (ours(e.target) || is(e.target, ".timeline"))) {
        e.preventDefault();
        if (!(is(e.target, ".timeline") && dropHere(e.target))) cutNow();
      }
      else if (joins && ours(e.target)) { e.preventDefault(); ck("merge"); }
      else if (k === "s") splitHere();
      else if (e.key === " " && (ours(e.target) || is(e.target, "input[type='range']"))) { e.preventDefault(); pl.toggle(); }
      // K also goes back to normal speed (the J K L convention); the Pause button and Space keep the chosen speed.
      else if (k === "k") { pl.pause(); pl.setRate(1); }
      else if (k === "l") { if (pl.isPlaying()) pl.setRate(pl.rate >= 2 ? 1 : pl.rate + 0.5); else void pl.play(); }
      else if (k === "j") void pl.seek(Math.max(0, pl.at() - 1000));
    };
    // A focused button also "clicks" on Space-up; stop that for the words Space plays from.
    const up = (e: KeyboardEvent) => { if (e.key === " " && e.target instanceof HTMLElement && e.target.matches(".script .word:not(.cut)")) e.preventDefault(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, []);

  // The stage (video and canvas) is always on the page, even while the script loads: the player attaches to it once, on mount.
  const duration = segments.length ? segments[segments.length - 1]!.tlEnd : 0;
  const shown = derived.error || (player.problem ? PLAYER_TEXT[player.problem] : "") || msg || (font.problem ? FONT_TEXT : "");
  // What the chosen template says by itself, shown in the "template's own" choices.
  const ownText = (templateById(template.id) ?? template).text;
  const ready = !!history && items.length > 0;
  const saveClass = save === "saved" || save === "saving" || save === "unsaved" ? "muted" : "error";

  // Phone layout (Session 28).
  const onPhoneTab = (t: PhoneTab) => { setPhoneTab(t); setFullPreview(false); setExtending(false); };
  /** Open a section of the inspector and bring one of its blocks into view. */
  const goSection = (tab: PhoneTab, label: string) => {
    onPhoneTab(tab);
    setTimeout(() => document.querySelector(`.inspector [aria-label="${label}"]`)?.scrollIntoView?.({ block: "start" }));
  };
  const pickedWord = pick ? wordByKey.get(pick.anchor) ?? null : null;
  const closeWords = () => { setPick(null); setExtending(false); };
  const beatPercent = phone && beats && shownProject && !raw && derived.timeMap ? beatSync(cutsOf(derived.timeMap, shownProject).map((c) => c.at), beats).percent : null;
  const measuredLoudness = lastExport?.loudness && !lastExport.loudness.silent ? lastExport.loudness : null;
  const stats: Stat[] = [
    ...(beatPercent === null ? [] : [{ id: "beat", label: "Beat sync", value: `${Math.round(beatPercent)}%` }]),
    ...(measuredLoudness && lastExport ? [{ id: "loud", label: exportIsStale(lastExport, keyNow, history?.present.version ?? 0) ? "Loudness (old export)" : "Loudness", value: `${measuredLoudness.integratedLufs.toFixed(1)} LUFS` }] : []),
    ...(pacing && pacing.shots > 0 ? [{ id: "pace", label: "Pacing", value: `${(pacing.meanShotMs / 1000).toFixed(1)} s/shot` }] : []),
  ];
  const hookSum = summarize(hookList);
  const longShot = phone && !raw && !previewing ? pacing?.longShots.find((s) => s.startMs !== dismissedShot) : undefined;
  const currentLine = pickedWord?.clipId ?? targetId;
  const lineActions = (clipId: string, at: number) => (clipId !== currentLine ? null : (
    <LineActions line={at + 1} trimming={trimLine === clipId} disabled={!!raw || !!previewing} canRemove={(history?.present.sequence.length ?? 0) > 1}
      trim={() => { setClipPick(clipId); setTrimLine((t) => (t === clipId ? null : clipId)); }}
      swap={() => { setClipPick(clipId); goSection("effects", "B-roll"); }}
      retime={() => { setClipPick(clipId); goSection("effects", "Clip speed"); }}
      step={(edge, direction) => { closeWords(); setClipPick(clipId); stepEdge(clipId, edge, direction); }}
      split={() => { closeWords(); splitNow(); }} remove={() => { closeWords(); setTrimLine(null); removeClip(clipId); }}
      again={() => { closeWords(); setClipPick(clipId); reuseLine(clipId); }} join={() => { closeWords(); setClipPick(clipId); joinLine(clipId); }}
      canJoin={at + 1 < (history?.present.sequence.length ?? 0)} />
  ));
  const brandHere = !!history && (phone ? phoneTab === "captions" : leftTab === "brand");
  const brandPanel = brandHere && history ? <BrandPanel project={history.present} disabled={!!raw || !!previewing} size={size} change={changeBrand} /> : null;
  const shownLeft = phone ? (phoneTab === "media" ? "media" : "script") : leftTab;
  return (
    <section aria-label="Preview and script" className="shell" data-view={phone ? "split" : view} data-phone={phone || undefined} data-tab={phone ? phoneTab : undefined} data-full={(phone && fullPreview) || undefined}>
      <header className="topbar" onKeyDown={(e) => { if (e.key === "Escape" && exportOpen) { setExportOpen(false); } }}>
        {phone ? <a className="brand back" href="/" title="Back to your projects" aria-label="Back to your projects">‹</a>
          : <a className="brand" href="/" title="Back to your projects">Reelwright</a>}
        {name && <span className="name" title={name}>{name}</span>}
        {/* A phone has no room for the save state: it is still announced, and a problem is shown under the bar. */}
        <span className={phone ? (saveClass === "error" ? "error save-problem" : "sr-only") : saveClass} role="status">{(save === "rejected" && REFUSED_TEXT[saver.current?.refusal() ?? ""]) || (noCopy && NO_COPY_TEXT[save]) || SAVE_TEXT[save]}{save === "signedout" && <> <a href="/" target="_blank" rel="noopener">Sign in in a new tab</a>; your changes are kept here.</>}</span>
        {!phone && (
          <div className="seg" role="group" aria-label="View">
            {VIEWS.map((v) => <button key={v.id} aria-pressed={view === v.id} onClick={() => setView(v.id)}>{v.label}</button>)}
          </div>
        )}
        <span className="spacer" />
        {phone && <button className="secondary checks-pill" disabled={!ready} aria-pressed={phoneTab === "checks"} title="Checks passed. Not a score." onClick={() => onPhoneTab(phoneTab === "checks" ? "script" : "checks")}>{ready ? `Checks ${hookSum.pass}/${hookSum.total}` : "Checks"}</button>}
        <button className="secondary" aria-label="Undo" disabled={!history?.past.length} onClick={() => stepHistory("undo")}>{phone ? "↶" : "Undo"}</button>
        {!phone && <button className="secondary" disabled={!history?.future.length} onClick={() => stepHistory("redo")}>Redo</button>}
        {!phone && <ThemeSwitch />}
        {!phone && <button className="secondary" disabled={!ready || !derived.timeMap} onClick={openLab}>Hook lab</button>}
        {!phone && <button className="secondary" disabled={!ready} onClick={openCommand} title="Ctrl/Cmd+K">Command</button>}
        <button ref={exportButton} aria-expanded={exportOpen} aria-controls="export-pop" disabled={!ready} onClick={() => setExportOpen((o) => !o)}>Export</button>
        {phone && (
          <PhoneMenu>
            <button className="secondary" disabled={!history?.future.length} onClick={() => stepHistory("redo")}>Redo</button>
            <button className="secondary" disabled={!ready || !derived.timeMap} onClick={openLab}>Hook lab</button>
            <div className="speed" role="group" aria-label="Playback speed">
              {SPEEDS.map((r) => <button key={r} aria-pressed={player.rate === r} disabled={duration === 0} onClick={() => player.setRate(r)}>{r}×</button>)}
            </div>
            <ThemeSwitch />
          </PhoneMenu>
        )}
        {/* Not while the posting screen is open: it has its own, and this one reads the list afresh afterwards. */}
        {ready && history && !postOpen && (
          <div id="export-pop" className="export-pop" hidden={!exportOpen}>
            <ExportPanel ratio={ratio} clip={history.present.saved?.open} key={history.present.saved?.open ?? "whole"} onMeasured={setLastExport} projectId={projectId} ready={save === "saved" && !raw && !derived.error && !!derived.timeMap}
              whyNot={raw ? "Go back to the script to export." : derived.error ? "The preview is not available for this project." : save !== "saved" ? "Waiting for your changes to be saved." : "Nothing to export yet."}
              savedVersion={() => saver.current?.version() ?? null} keyNow={keyNow}
              warning={history && missingTriggers(history.present) ? (history.present.music
                ? { text: "Effects set to the beats or hits have no times for this music, so the video would be made without them.", ...(trackTimes && !raw && !previewing ? { fix: { label: "Set them from this track", run: useTrackTimes } } : {}) }
                : { text: "There is no music, so effects on its beats and hits will not be in the video." }) : null} />
            <p><button className="secondary" disabled={!derived.timeMap} onClick={openPost}>Export for posting…</button> <span className="muted">TikTok, Reels or Shorts: cover, text and checks.</span></p>
          </div>
        )}
      </header>

      {history && (
        <CommandBar open={commandOpen} projectId={projectId} project={history.present} saved={save === "saved"} savedVersion={() => saver.current?.version() ?? null}
          onClose={() => setCommandOpen(false)} onPreview={previewCommand} onApply={applyCommand} />
      )}

      {labOpen && history && (
        <HookLab project={history.present} videos={videos.filter((v) => v.status === "ready")} beats={beats} fontEpoch={fontEpoch} ratio={ratio}
          saved={save === "saved"} savedVersion={() => saver.current?.version() ?? null} exports={openingExports}
          onUse={useOpening} onPreview={previewOpening} onClose={() => setLabOpen(false)} picks={labPicks} setPicks={setLabPicks} />
      )}

      {postOpen && history && (
        <PostScreen videos={videos} projectId={projectId} project={history.present} ready={save === "saved" && !derived.error && !!derived.timeMap}
          whyNot={derived.error ? "The preview is not available for this project." : save !== "saved" ? "Waiting for your changes to be saved." : "Nothing to export yet."}
          savedVersion={() => saver.current?.version() ?? null} keyNow={keyNow} fontEpoch={fontEpoch} refused={refused} onMeasured={setLastExport} onChange={changePublish} onClose={closePost} />
      )}

      <div className="cols">
        <aside className="panel left" aria-label="Script panel" hidden={phone ? phoneTab !== "script" && phoneTab !== "media" : !showsScript(view)}>
          {!phone && (
            <div className="tabs" role="tablist" aria-label="Left panel">
              <button role="tab" aria-selected={leftTab === "script"} onClick={() => setLeftTab("script")}>Script</button>
              {media && <button role="tab" aria-selected={leftTab === "media"} onClick={() => setLeftTab("media")}>Media</button>}
              <button role="tab" aria-selected={leftTab === "brand"} onClick={() => setLeftTab("brand")}>Brand</button>
            </div>
          )}
          <div hidden={shownLeft !== "script"}>
            <h2>Script</h2>
            {!history && !loadError && <p className="muted">Loading script…</p>}
            {!history && loadError && <p className="error" role="alert">{loadError}{!loadFinal && <> <button className="secondary" onClick={() => loadAgain.current()}>Load it again</button></>}</p>}
            {!history && unreadable && <div className="status-line">
              {unreadable.savedAt && <p><button onClick={() => replaceSaved("restore")}>Restore the copy saved {new Date(unreadable.savedAt).toLocaleString()}</button>{goneText(unreadable.copyGone ?? 0)}</p>}
              {unreadable.lost && <p>
                {unreadable.lost.length ? `The newest file can be repaired. This would be left out: ${unreadable.lost.join(", ")}.` : "The newest file can be repaired with nothing left out."}{goneText(unreadable.repairGone ?? 0)}{" "}
                <button onClick={() => replaceSaved("repair")}>Repair it</button>
              </p>}
              <p><button className="secondary" onClick={() => download(unreadable.document, "reelwright-unreadable-project.json")}>Download the file as it is</button></p>
            </div>}
            {raw && <p className="muted">Previewing one clip without captions. Click a word below to go back to the script.</p>}
            <SetAside path={path} disabled={!history || !!raw || !!previewing} download={download} putBack={putBackSetAside} />
            {history && <ScriptVideos project={history.present} videos={videos} transcribed={transcribed} fullPercent={fullPercent} disabled={!!raw || !!previewing} remove={removeScript} add={(id) => void addScript(id)} />}
            {history && <PastePanel project={history.present} targets={pasteTargets} disabled={!!raw || !!previewing} apply={applyPaste} />}
            {history && <SavedPanel project={history.present} disabled={!!raw || !!previewing} ready={save === "saved" && !raw && !previewing} ratio={ratio}
              savedVersion={() => saver.current?.version() ?? null} apply={applyClips} exports={savedExports} />}
            {history && items.length > 0 && (
              <>
                <div className="row word-row">
                  <button className="secondary" disabled={!!raw || !!previewing || (!pick && !chosen)} onClick={() => cut()} title="Delete">{picked.size > 1 ? "Cut the picked words" : "Cut this word"}</button>
                  <button className="secondary" disabled={!chosen || !!raw || !!previewing} onClick={() => capKey("split")} title="Enter">Start a caption on this word</button>
                  <button className="secondary" disabled={!chosen || !!raw || !!previewing} onClick={() => capKey("merge")} title={mac ? "Shift+Delete" : "Backspace"}>Join with the caption before</button>
                  <button className="secondary restore-all" disabled={!!previewing || !hasRemovals(history.present)} onClick={() => restoreAll()}>Bring all cuts back</button>
                  <button className="secondary" disabled={!!raw || !!previewing || markTargets.length === 0} onClick={() => markWords(markTargets, !allMarked)}>{allMarked ? "Remove keyword mark" : "Mark as keyword"}</button>
                  <button className="secondary" disabled={!!raw || !!previewing || wordItems.length === 0} onClick={() => { const last = wordItems[wordItems.length - 1]; if (last) setAdding(last.key); }}>Add a word after</button>
                  <button className="secondary" disabled={!!raw || !!previewing || markTargets.length === 0} onClick={() => hideWords(markTargets, !allHidden)}>{allHidden ? "Show in captions" : "Hide from captions"}</button>
                </div>
                {draftInfo && (
                  <DraftCard report={draftInfo.report} note={draftInfo.note} hook={hook} canUndoDraft={!!draftInfo.result && history.present === draftInfo.result} disabled={!!raw || !!previewing}
                    hookProblem={draftInfo.problem} onUndoDraft={undoDraft} onAcceptHook={useHook} onRejectHook={rejectHook} onDismiss={() => setDraftInfo(null)} />
                )}
                <MomentsPanel projectId={projectId} project={history.present} videos={videos} saved={save === "saved"} disabled={!!raw || (!!previewing && previewing.id !== "moment")} previewing={previewing?.id === "moment"}
                  preview={previewMoment} open={applyClips} />
                <CleanupPanel project={history.present} disabled={!!raw} listening={previewing?.id ?? null} listen={listen} apply={applySuggestions} offerAgain={offerFillersAgain} />
                <ScriptLines project={history.present} items={items} thumbs={thumbs} disabled={!!raw || !!previewing} label={labelLines} reorder={moveClip} actions={phone ? lineActions : undefined}
                  word={scriptWord} />
                {!phone && <details className="help">
                  <summary>Keys and tips</summary>
                  <p className="muted">
                    Click a word to jump to it; Shift+click another to pick everything between. Delete cuts the picked words (or the word being spoken); a crossed-out word is a cut, and one click brings it back. Enter starts a caption on the word being spoken; {mac ? "Shift+Delete" : "Backspace"} joins its caption to the one before.
                    Ctrl/Cmd+K opens the command bar. Space plays and pauses, K pauses, L plays (again to speed up), J goes back a second. Double-click or F2 fixes a spelling. Click a pause to hold it, or to bring back a removed one.
                  </p>
                </details>}
              </>
            )}
          </div>
          {media && <div hidden={shownLeft !== "media"}>{media}</div>}
          {!phone && brandPanel}
        </aside>

        <section className="panel center" aria-label="Preview">
          {!phone && (
            <div className="preview-head">
              <h2>Preview</h2>
              <div className="seg" role="group" aria-label="Shape">
                {RATIOS.map((r) => <button key={r} aria-pressed={ratio === r} onClick={() => { setRatio(r); setDragBox(null); }}>{r}</button>)}
              </div>
            </div>
          )}
          {previewKind && (
            <div className="row preview-bar" role="status" data-testid="opening-preview">
              <span><strong>Previewing “{OPENING_NAME[previewKind]}”.</strong> Not saved.</span>
              <button onClick={() => useOpening(previewKind, previewing!.project)}>Use this opening</button>
              <button className="secondary" onClick={() => { stopPreview(); setLabOpen(true); }}>Back to the Hook lab</button>
              <button className="secondary" onClick={stopPreview}>Stop previewing</button>
            </div>
          )}
          {previewing?.id === "moment" && (
            <div className="row preview-bar" role="status" data-testid="moment-preview">
              <span><strong>Previewing a moment.</strong> Not saved.</span>
              <button className="secondary" onClick={stopPreview}>Stop previewing</button>
            </div>
          )}
          {previewing?.id === "command" && commandNext && (
            <div className="row preview-bar" role="status" data-testid="command-preview">
              <span><strong>Previewing the changes.</strong> Not saved.</span>
              <button className="secondary" onClick={() => { stopPreview(); setCommandOpen(true); }}>Back to the list</button>
              <button className="secondary" onClick={stopPreview}>Stop previewing</button>
            </div>
          )}
          <div className="stage-wrap">
            {phone && <StatRail stats={stats} open={() => onPhoneTab("checks")} />}
            {phone && (
              <div className="rail rail-right">
                {ratio === "9:16" && (
                  <label>Zones
                    <select aria-label="Safe zones" value={zoneId ?? ""} onChange={(e) => setZoneId((e.currentTarget.value || null) as ZoneId | null)}>
                      <option value="">Off</option>{ZONES.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}
                    </select></label>
                )}
                <label>Shape
                  <select aria-label="Shape" value={ratio} onChange={(e) => { setRatio(e.currentTarget.value as Ratio); setDragBox(null); }}>
                    {RATIOS.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select></label>
                <button className="secondary" disabled={!ready} onClick={() => goSection("effects", "Framing")}>Reframe</button>
                <button className="secondary" aria-pressed={fullPreview} onClick={() => setFullPreview((f) => !f)}>{fullPreview ? "Close" : "Preview"}</button>
              </div>
            )}
            <div className="stage" data-testid="stage" data-ratio={ratio} style={{ "--ar": size.width / size.height } as React.CSSProperties}>
              <div className="stage-picture">
                <video ref={player.video} playsInline preload="metadata" aria-label="Video preview" />
                <video ref={player.video2} playsInline preload="auto" aria-hidden="true" tabIndex={-1} data-testid="standby-video" />
                {broll.length > 0 && [player.broll1, player.broll2].map((r, i) => <video key={i} ref={r} className="broll" muted playsInline preload="auto" aria-hidden="true" tabIndex={-1} data-testid="broll-video" />)}
                <div ref={player.flash} className="stage-flash" aria-hidden="true" data-testid="stage-flash" />
                {player.buffering && <div className="stage-wait" role="status">Loading…</div>}
              </div>
              {/* Whip-pan blur, sideways only. */}
              <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}>
                <filter id="rw-whip" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
                  <feGaussianBlur ref={player.blur} stdDeviation="0 0" edgeMode="duplicate" />
                </filter>
              </svg>
              <audio ref={musicPreview.audio} preload="auto" data-testid="music-audio" hidden />
              <canvas ref={player.canvas} width={player.size.width} height={player.size.height} aria-hidden="true" data-testid="captions" />
              {zone && <ZoneOverlay zone={zone} />}
              {ready && !raw && (
                <CaptionFrame box={dragBox ?? boxShown} height={player.block ? (player.block.bottom - player.block.top) / size.height : 0.08}
                  top={player.block && !dragBox && player.block.key === boxKey(template) ? player.block.top / size.height : null} disabled={!!previewing} hold={holdCaption}
                  onDraft={setDragBox} onCommit={commitBox} />
              )}
            </div>
          </div>
          <div className="row transport">
            <button disabled={duration === 0} onClick={() => player.toggle()}>{player.playing ? "Pause" : "Play"}</button>
            <input type="range" aria-label="Position" data-position min={0} max={duration} step={10} value={Math.min(player.timelineMs, duration)} disabled={duration === 0}
              onChange={(e) => void player.seek(Number(e.currentTarget.value))} />
            <span className="muted time" data-testid="time">{fmt(player.timelineMs)} / {fmt(duration)}{player.rate !== 1 ? ` · ${player.rate}×` : ""}</span>
          </div>
          {!phone && (
            <div className="stage-tools">
              <div className="speed" role="group" aria-label="Playback speed">
                {SPEEDS.map((r) => <button key={r} aria-pressed={player.rate === r} disabled={duration === 0} onClick={() => player.setRate(r)}>{r}×</button>)}
              </div>
              {ratio === "9:16" ? <ZoneSwitch zone={zoneId} onChange={setZoneId} /> : <span className="muted zones">Safe zones are for 9:16.</span>}
            </div>
          )}
          {recovery && history && <p className="warn status-line" role="alert">
            This browser holds edits from {new Date(recovery.at).toLocaleString()} that were never saved.
            {!recovery.project ? <> They cannot be opened here. <button onClick={() => downloadRecovery(recovery)}>Download them</button></>
              : <>
                {recovery.tooLarge && " They are more than a project can hold: after restoring, remove a video's script so they can be saved."}
                {recovery.lost.length > 0 && ` They can only be restored in part. Left out: ${recovery.lost.join(", ")}. The whole copy is downloaded when you restore, and stays in this browser until you discard it.`}
                {recovery.base !== (saver.current?.version() ?? null) && " The project has been changed since; restoring replaces those changes (Undo brings them back)."}
                {" "}<button onClick={() => void restoreRecovery()}>Restore them</button>
                {recovery.lost.length > 0 && <>{" "}<button className="secondary" onClick={() => downloadRecovery(recovery)}>Download them</button></>}
              </>}
            {" "}<button className="secondary" onClick={() => settle(recovery)}>Discard</button>
          </p>}
          {noCopy && save !== "saved" && <p className="error status-line" role="alert">{hasLeft(owner.current) ? "You signed out, so this browser keeps no copy of your unsaved edits. Keep this tab open and sign in again to save them." : "This browser has no room for a copy of your unsaved edits. Keep this tab open until they are saved."}</p>}
          {transcriptProblem && <p className="error status-line" role="alert">A transcript could not be loaded. {transcriptProblem} <button className="secondary" onClick={() => { setTranscriptProblem(""); setTranscriptTry((n) => n + 1); }}>Load it again</button></p>}
          {shown && <p className="error status-line" role="alert">{shown}{shown === FONT_TEXT && <> <button className="secondary" onClick={font.retry}>Try the font again</button></>}</p>}
          {note && <p className="muted status-line" role="status">{note}</p>}
        </section>

        <aside className="panel inspector" aria-label="Inspector" hidden={phone && (phoneTab === "script" || phoneTab === "media")}>
          {history && items.length > 0 ? (
            <>
              <section aria-label="Caption style" data-tab="captions">
                <h2>Caption style</h2>
                <div className="field"><label htmlFor="cap-template">Template</label>
                  <select id="cap-template" value={normalizeCaptionStyle(history.present.captionStyle).templateId} onChange={(e) => chooseStyle(withTemplate(history.present.captionStyle, e.currentTarget.value))}>
                    {TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select></div>
                <div className="field"><label htmlFor="cap-letters">Letters</label>
                  <select id="cap-letters" value={normalizeCaptionStyle(history.present.captionStyle).case ?? ""} onChange={(e) => chooseStyle(withCase(history.present.captionStyle, e.currentTarget.value === "" ? null : (e.currentTarget.value as CaseMode)))}>
                    <option value="">Template's own ({CASE_LABEL[ownText.case]})</option>
                    {CASE_MODES.map((m) => <option key={m} value={m}>{CASE_LABEL[m]}</option>)}
                  </select></div>
                <div className="field"><label htmlFor="cap-punctuation">Punctuation</label>
                  <select id="cap-punctuation" value={normalizeCaptionStyle(history.present.captionStyle).punctuation ?? ""} onChange={(e) => chooseStyle(withPunctuation(history.present.captionStyle, e.currentTarget.value === "" ? null : (e.currentTarget.value as PunctuationMode)))}>
                    <option value="">Template's own ({PUNCT_LABEL[ownText.punctuation]})</option>
                    {PUNCTUATION_MODES.map((m) => <option key={m} value={m}>{PUNCT_LABEL[m]}</option>)}
                  </select></div>
                <div className="field"><label htmlFor="cap-words">Most words per caption</label>
                  <select id="cap-words" value={normalizeCaptionStyle(history.present.captionStyle).maxWords ?? ""} onChange={(e) => chooseStyle(withMaxWords(history.present.captionStyle, e.currentTarget.value === "" ? null : Number(e.currentTarget.value)))}>
                    <option value="">Template's own ({(templateById(template.id) ?? template).limits.maxWords})</option>
                    {MAX_WORDS_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}
                  </select></div>
                {template.activeWord.mode !== "none" && (
                  <div className="field"><span id="cap-active">Active word colour</span>
                    <span className="swatches" role="group" aria-labelledby="cap-active">
                      <button className="secondary" aria-pressed={normalizeCaptionStyle(history.present.captionStyle).activeColor === undefined} onClick={() => chooseStyle(withActiveColor(history.present.captionStyle, null))}>Template's own</button>
                      {ACCENT_SWATCHES.map((c) => {
                        // The text's own colour would hide the word being spoken instead of showing it.
                        const hidden = template.activeWord.mode === "color" && !normalizeCaptionStyle(history.present.captionStyle).custom?.textColor && looksSame(c.hex, template.fill);
                        return <button key={c.hex} className="swatch" style={{ background: c.hex }} aria-label={c.name} title={hidden ? `${c.name}: same as the text` : c.name} disabled={hidden} aria-pressed={normalizeCaptionStyle(history.present.captionStyle).activeColor === c.hex} onClick={() => chooseStyle(withActiveColor(history.present.captionStyle, c.hex))} />;
                      })}
                      <input type="color" className="swatch" aria-label="Any colour for the active word" title="Any colour" value={(template.activeWord.mode === "box" ? template.activeWord.boxFill : template.activeWord.fill).slice(0, 7)} onChange={(e) => chooseStyle(withActiveColor(history.present.captionStyle, e.currentTarget.value), { key: "caption-active", at: Date.now() })} />
                    </span></div>
                )}
                <p className="muted">A template changes how captions look and how long they may be. It never changes your words or the breaks you set.</p>
                <StylePanel style={history.present.captionStyle} shown={template} disabled={!!raw || !!previewing} choose={chooseStyle} />
              </section>
              <section aria-label="Saved styles" data-tab="captions">
                <h2>Saved styles</h2>
                <SavedStylesPanel style={history.present.captionStyle} disabled={!!raw || !!previewing} choose={chooseStyle} />
              </section>
              <section aria-label="Your fonts" data-tab="captions">
                <h2>Your fonts</h2>
                <MyFontsPanel style={history.present.captionStyle} disabled={!!raw || !!previewing} choose={chooseStyle} />
              </section>
              <section aria-label="Titles" data-tab="captions">
                <h2>Titles on screen</h2>
                <TitlesPanel project={history.present} disabled={!!raw || !!previewing} durationMs={createTimeMap(history.present).duration}
                  playheadMs={player.at} seek={(ms) => void player.seek(ms)} suggestion={history.present.publish?.title ?? ""} apply={applyLook} />
              </section>
              <section aria-label="Caption timing" data-tab="captions">
                <h2>Caption timing</h2>
                <CaptionTimingPanel project={history.present} captions={raw || previewing ? NO_CAPTIONS : derived.captions} options={options} playheadMs={player.timelineMs} disabled={!!raw || !!previewing} apply={applyLook} />
              </section>
              <section aria-label="Picked words" data-tab="captions">
                <h2>Picked words</h2>
                <WordLookPanel project={history.present} tokenIds={markTargets} disabled={!!raw || !!previewing} apply={applyLook} />
              </section>
              <section aria-label="Keywords" data-tab="captions">
                <h2>Keywords</h2>
                <KeywordsPanel project={history.present} disabled={!!raw || !!previewing} style={chooseStyle} mark={markWords} />
              </section>
              <section aria-label="Caption position" data-tab="captions">
                <h2>Caption position</h2>
                <p className="muted">Drag the frame on the preview, or use the buttons. This is a style only: your words and breaks do not change.</p>
                <div className="nudges" role="group" aria-label="Move the caption box">
                  {([["up", "Up"], ["down", "Down"], ["left", "Left"], ["right", "Right"], ["narrower", "Narrower"], ["wider", "Wider"]] as const).map(([d, label]) => (
                    <button key={d} className="secondary" disabled={!!previewing || (d === "wider" && boxShown.w >= widestBox(baseTemplate.safeZone))} onClick={() => nudgeCaption(d)}>{label}</button>
                  ))}
                </div>
                <div className="row">
                  <button className="secondary" disabled={!boxIsSet || !!previewing} onClick={resetBox}>{ratio === "9:16" ? "Template's own place" : "Same place as 9:16"}</button>
                  {zone && <button className="secondary" disabled={!!previewing} onClick={keepInside}>Keep captions clear of {zone.label}</button>}
                </div>
                {zone && zoneProblem && <p className="warn" role="status" data-testid="zone-warning">The longest caption reaches into the {zone.label} area (hatched on the preview).</p>}
                {zone && !zoneProblem && worstNow && <p className="muted" role="status" data-testid="zone-ok">Every caption stays clear of the {zone.label} area.</p>}
                {zone && <p className="muted">{zone.label} figures: {zone.basis} Checked on {zone.checkedOn}.</p>}
              </section>
              {brandHere && phone && <div data-tab="captions" className="tabwrap">{brandPanel}</div>}
              <div data-tab="checks" className="tabwrap"><ChecksPanel onRemeasure={pieceKey ? () => setMeasureAgain((n) => n + 1) : undefined} hook={hookList} measuring={measuring} measuredDone={!!pieceKey && measuredFor === pieceKey} pacing={pacing} onGoTo={(ms) => player.seek(ms)} onPunch={raw || previewing ? undefined : punchFrom} preflight={preflightList}
                loudness={lastExport ? { loudness: lastExport.loudness, stale: exportIsStale(lastExport, keyNow, history.present.version) } : null}
                scopes={scopes} readScopes={() => void readScopes()} canReadScopes={!!headSource} /></div>
              <section aria-label="Framing" data-tab="effects">
                <h2>Framing</h2>
                <ReframePanel onCancel={cancelAuto} clip={targetClip} label={targetLabel} srcMs={targetSrcMs} source={targetSource} short={!!(project && targetClip && stoppedShort(project, targetClip, ratio))} auto={auto.kind === "working" || autoClip.current === targetId ? auto : { kind: "idle", text: "" }} disabled={!!raw || !!previewing} ratio={ratio} onSetHeight={setCropHeight} onFollow={followClip}
                  onFit={fitClip} onFill={fillClip} onAuto={() => void autoReframe()} onAutoAll={() => void autoReframeAll()} onRescan={() => void autoReframe(true)} onSetPercent={setCropPercent} onRemoveKey={removeCropKey} onGoKey={goCropKey} faces={faceList} onShowFace={showFace} />
              </section>
              <section aria-label="B-roll" data-tab="effects">
                <h2>B-roll</h2>
                <BrollPanel project={history.present} videos={videos} spans={overlayList} disabled={!!raw || !!previewing}
                  words={brollWords ? { text: brollWords.map((x) => x.text).join(" "), count: brollWords.length } : null}
                  line={targetLabel} add={addBroll} swap={swapBroll}
                  change={(id, c) => brollDone(updateOverlay(history.present, id, c), "")} remove={(id) => brollDone(removeOverlay(history.present, id), "Removed the B-roll. Undo brings it back.")}
                  goTo={(ms) => void player.seek(ms)} />
              </section>
              <section aria-label="Clip speed" data-tab="effects">
                <h2>Clip speed</h2>
                <SpeedPanel project={history.present} clip={targetClip} label={targetLabel}
                  lengthMs={targetClip && derived.timeMap ? derived.timeMap.clipEnd(targetClip.id) - derived.timeMap.clipStart(targetClip.id) : 0}
                  disabled={!!raw || !!previewing} change={changeSpeed} />
              </section>
              <section aria-label="Effects" data-tab="effects">
                <h2>Effects</h2>
                <EffectsPanel project={history.present} clip={targetClip} label={targetLabel} span={spans[history.present.sequence.findIndex((c) => c.id === targetClip?.id)] ?? null}
                  beats={beatState} missing={missingTriggers(history.present)} disabled={!!raw || !!previewing} atStart={!!targetClip && derived.timeMap?.clipStart(targetClip.id) === 0} change={changeFx} useTrackTimes={useTrackTimes} />
              </section>
              <section aria-label="Sound" data-tab="sound">
                <h2>Sound</h2>
                <AudioPanel project={history.present} setAudio={chooseAudio} />
              </section>
              <section aria-label="Music" data-tab="sound">
                <h2>Music</h2>
                <MusicPanel project={history.present} files={musicFiles} setTrack={chooseTrack} setLevels={chooseLevels} setTiming={chooseTiming} timingBusy={beatState.kind === "working" || !!raw || !!previewing} problem={musicPreview.problem ? MUSIC_TEXT.playFailed : ""} />
              </section>
              <section aria-label="Sound effects" data-tab="sound">
                <h2>Sound effects</h2>
                <SfxPanel project={history.present} files={musicFiles} cuts={cutChoices} beatMs={sfxBeat} placed={sfx.placed} lost={sfx.lost} offBeat={offBeat} disabled={!!raw || !!previewing}
                  findHit={findHit} add={placeSounds} change={(id, c) => sfxDone(updateSfx(history.present, id, c), "")} remove={(id) => sfxDone(removeSfx(history.present, id), "Removed the sound effect. Undo brings it back.")}
                  goTo={(ms) => void player.seek(ms)} problem={sfxPreview.problem ? SFX_TEXT.playFailed : ""} />
              </section>
              {musicNow && (
                <section aria-label="Beats" data-tab="sound">
                  <h2>Beats</h2>
                  <BeatPanel project={history.present} state={beatState} disabled={!!raw || !!previewing} retry={retryBeats} setTempo={chooseTempo} setBar={chooseBar} nudge={nudge} apply={applyBeatPlan}
                    goTo={(ms) => void player.seek(ms)} loop={player.loop ? loopUnit : null} setLoop={chooseLoop} />
                </section>
              )}
            </>
          ) : <p className="muted">Caption and sound settings appear here once there is a script.</p>}
        </aside>
      </div>

      <section className="bottom" aria-label="Timeline panel" data-selected={selectedClip && !trimLine ? "true" : undefined} hidden={!phone && !showsTimeline(view)}>
        <div className="tl-toolbar">
          <button className="secondary" disabled={!ready || !!raw || !!previewing || !derived.timeMap} onClick={() => splitNow()} title="S">Split clip at the playhead</button>
          <button className="secondary" disabled={!ready || !!raw || !!previewing || !selectedClip} onClick={() => removeClip(selectedClip)} title="Delete, with a clip selected on the timeline">Remove the selected clip</button>
          <button className="secondary" disabled={!ready || !!raw || !selectedClip} onClick={() => selectedClip && reuseLine(selectedClip)}>Use the selected clip again</button>
          <button className="secondary" disabled={!ready || !!raw || !selectedClip || history?.present.sequence.at(-1)?.id === selectedClip} onClick={() => selectedClip && joinLine(selectedClip)}>Join with the next clip</button>
          {beats && <label className="check"><input type="checkbox" checked={snapBeats} onChange={(e) => setSnapBeats(e.currentTarget.checked)} /> Snap to beats</label>}
          <span className="zoom">
            <label>Zoom <input type="range" aria-label="Timeline zoom" min={ZOOM_MIN} max={ZOOM_MAX} step={ZOOM_STEP} value={zoom} onChange={(e) => setZoom(clampZoom(Number(e.currentTarget.value)))} /></label>
            <span className="muted time" data-testid="zoom-text">{zoomText(zoom)}</span>
            <button className="secondary" aria-pressed={zoom === ZOOM_MIN} onClick={() => setZoom(ZOOM_MIN)}>Fit</button>
          </span>
        </div>
        {history && !raw && derived.timeMap && shownProject && (
          <Timeline broll={overlayList.map((s) => ({ id: s.id, start: s.start, end: s.end, name: videos.find((v) => v.id === s.assetId)?.filename ?? "B-roll" }))} beats={beats ?? []} snapBeats={snapBeats} ratio={ratio} project={shownProject} timeMap={derived.timeMap} captions={derived.captions} playheadMs={player.timelineMs}
            captionEdge={(id, edge, toMs) => { if (history) applyLook(setCaptionEdge(history.present, id, edge, toMs, options)); }}
            titles={titleSpansOf(shownProject.titles, derived.timeMap.duration)}
            titleTime={(id, start, duration) => { if (history) applyLook(updateTitle(history.present, id, { start, duration }).project); }} selected={selectedClip} disabled={!!previewing} zoom={zoom}
            sfx={sfx.placed.map((x) => ({ id: x.sfx.id, at: x.atMs, hitMs: x.sfx.hitMs, name: x.sfx.builtin ? SFX_NAME[x.sfx.builtin] : musicFiles.find((f) => f.id === x.sfx.assetId)?.filename ?? "Sound" }))}
            music={shownProject.music ? { name: musicFiles.find((f) => f.id === shownProject.music!.assetId)?.filename ?? "Music", durationMs: shownProject.music.loop ? null : (() => { const d = musicFiles.find((f) => f.id === shownProject.music!.assetId)?.durationMs ?? null; return d === null ? null : Math.max(0, d - (shownProject.music!.startMs ?? 0)); })(), blocks: duckBlocks, duckOn: shownProject.music.duck.on, gainDb: shownProject.music.gainDb } : null}
            select={(id) => { setTrimLine(null); setClipPick(id); }} seek={(ms) => void player.seek(ms)} trim={trimEdge} step={stepEdge} reorder={moveClip} touch={phone} waves={waves} />
        )}
      </section>
      {longShot && phoneTab === "script" && (
        <div className="advice" role="group" aria-label="Pacing">
          <span>Same framing for {(longShot.lengthMs / 1000).toFixed(1)} s from {fmt(longShot.startMs)} (a rule)</span>
          <button onClick={() => punchFrom(longShot.startMs)}>Add punch-in</button>
          <button className="secondary" onClick={() => setDismissedShot(longShot.startMs)}>Dismiss</button>
        </div>
      )}
      {/* The picked word's actions take the command field's place, so they never cover the script. */}
      {phone && (pick && phoneTab === "script" ? (
        <WordBar count={picked.size} extending={extending} disabled={!!raw || !!previewing} canCaption={pickedWord?.kind === "word" && !pickedWord.removed} canSpell={pickedWord?.kind === "word" && !pickedWord.removed}
          markLabel={allMarked ? "Unmark keyword" : "Keyword"} cut={() => { cut(); setExtending(false); }}
          split={() => capKey("split", pickedWord ?? undefined)} merge={() => capKey("merge", pickedWord ?? undefined)}
          spell={() => { if (pickedWord) { setEditing(pickedWord.key); closeWords(); } }} mark={() => markWords(markTargets, !allMarked)}
          add={() => { if (pickedWord) { setAdding(pickedWord.key); closeWords(); } }} hideLabel={allHidden ? "Show in captions" : "Hide from captions"} hide={() => hideWords(markTargets, !allHidden)}
          extend={() => setExtending((x) => !x)} close={closeWords} />
      ) : <button className="secondary phone-command" disabled={!ready} onClick={openCommand}>Ask the editor: type or speak a change</button>)}
      {phone && <PhoneTabs tab={phoneTab} media={!!media} onChange={onPhoneTab} />}
    </section>
  );
}

type Cursor = { which: "split" | "merge"; clipId: string; offset: number };

interface WordProps { covered: boolean; it: ScriptItem; shortMs: number | null; startReason: StartReason | null; active: boolean; emph: boolean; selected: boolean; editing: boolean; adding: boolean; click: (it: ScriptItem, shift: boolean) => void; edit: (key: string) => void; finish: (tokenId: string, text: string | null, cursor?: Cursor) => void; add: (it: ScriptItem, text: string | null) => void; step: (key: string, dir: 1 | -1) => void }

const Word = memo(function Word({ covered, it, shortMs, startReason, active, emph, selected, editing, adding, click, edit, finish, add, step }: WordProps) {
  const cancelled = useRef(false);
  const cursor = useRef<Cursor | undefined>(undefined);
  if (it.kind === "gap") {
    const len = `${((it.end - it.start) / 1000).toFixed(1)}s`;
    const short = shortMs === null ? null : `${(shortMs / 1000).toFixed(2)}s`;
    const state = it.removed ? "cut" : short ? "shortened" : it.held ? "held" : "";
    const title = it.removed ? "Pause (cut). Click to bring it back" : short ? "Shortened pause. Click for its full length" : it.held ? "Held pause. Click to let clean-up shorten it" : "Pause. Click to hold it";
    return (
      <>
        <button className={`gap ${state}`} title={title} data-key={it.key} aria-label={`Pause ${len}${state ? `, ${state}` : ""}${short ? ` to ${short}` : ""}`}
          onClick={() => click(it, false)}>{short ? `${len} → ${short}` : it.held && !it.removed ? `${len} held` : len}</button>{" "}
      </>
    );
  }
  const marker = startReason ? <span className={`capbreak ${startReason}`} title={`A caption starts here: ${START_TEXT[startReason]}`} data-caption-start={startReason} /> : null;
  if (editing) {
    return (
      <>
        {marker}
        <input autoFocus defaultValue={it.text} maxLength={MAX_WORD_CHARS} aria-label="Edit word" title="Ctrl+Enter starts a caption at the cursor; Ctrl+Shift+Enter joins" size={Math.max(3, it.text.length + 1)}
          onFocus={(e) => { cancelled.current = false; e.currentTarget.select(); }}
          onBlur={(e) => {
            const at = cursor.current;
            cursor.current = undefined;
            finish(it.tokenId, cancelled.current ? null : e.currentTarget.value, at);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              const offset = [...e.currentTarget.value.slice(0, e.currentTarget.selectionStart ?? 0)].length;
              cursor.current = { which: e.shiftKey ? "merge" : "split", clipId: it.clipId, offset };
            }
            if (e.key === "Escape") cancelled.current = true;
            if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.currentTarget.blur(); }
          }} />
      </>
    );
  }
  const cls = `word${active ? " active" : ""}${it.lowConfidence ? " unsure" : ""}${selected ? " selected" : ""}${it.removed ? " cut" : ""}${emph ? " emph" : ""}${covered ? " brolled" : ""}${it.estimated ? " est" : ""}${it.hidden ? " hidden-word" : ""}`;
  const hint = it.removed ? "Cut. Click to bring it back" : [it.hidden && "Hidden from captions", it.estimated && "Time is estimated", it.lowConfidence && "The transcriber was unsure of this word"].filter(Boolean).join(". ") || undefined;
  return (
    <>
      {marker}
      <button className={cls} title={hint} data-key={it.key}
        {...(it.removed ? { "aria-label": `${it.text} (cut, click to bring back)`, "data-cut": "true" } : {})}
        onClick={(e) => click(it, e.shiftKey)} onDoubleClick={() => edit(it.key)}
        onKeyDown={(e) => {
          if (e.key === "F2") edit(it.key);
          if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); step(it.key, e.key === "ArrowLeft" ? -1 : 1); }
        }}>{it.text}</button>{" "}
      {adding && (
        <>
          <input autoFocus maxLength={MAX_WORD_CHARS} size={8} aria-label={`New word after ${it.text}`} placeholder="New word"
            onFocus={() => { cancelled.current = false; }}
            onBlur={(e) => add(it, cancelled.current ? null : e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelled.current = true;
              if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.currentTarget.blur(); }
            }} />{" "}
        </>
      )}
    </>
  );
});
