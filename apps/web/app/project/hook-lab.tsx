"use client";
// Session 24 (SPEC 13.10, design page 3): three other ways to open the video, each shown with its own checklist.
// Everything on a card is read or measured from the derived project; there is no score and no prediction.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { endCardSpec, firstVoiceMs,brandedStyle, 
  OPENING_KINDS, OPENING_NAME, RATIO_SIZE, brollAt, brollSpans, buildOpening, createTimeMap, deriveCaptions, framingKeys, openingEvents, openingLines,
  pathAt, placeSfx, segmentSource, suggestOpenings, summarize,
  type Caption, type Check, type OpeningChoice, type OpeningKind, type OpeningResult, type OpeningSuggestion, type Project, type Ratio, titleSpans, titleStyle } from "@reelwright/core";
import { drawCaption, drawTitles, type Ctx2D, type RenderTitle } from "@reelwright/renderer";
import { captionOptionsOf, resolveTemplate, styleForRatio, zoneById, type Template, resolveTitle } from "@reelwright/templates";
import { useFreshLinks } from "../../lib/use-fresh-links";
import { api, ApiError } from "../../lib/api";
import { explainExport, isListed, isLive, statusText, type ExportView } from "../../lib/exports";
import { storageChanged } from "../storage-used";
import { grabFrames } from "../../lib/frame-source";
import { liveMeasureDeps } from "../../lib/measure-live";
import { hookPieces, measureHook, openingMusic } from "../../lib/measure";
import { hookList, lastCutOff, visibleMeasured, type Measured, type QueueUpdate } from "../../lib/openings";
import { stageFraming } from "../../lib/reframe";
import { useOpeningExports } from "../../lib/use-opening-exports";
import type { BrollFile } from "../../lib/broll";
import { ZoneOverlay } from "./stage-overlay";

export interface HookLabProps {
  project: Project;
  videos: readonly BrollFile[];
  beats: readonly number[] | null;
  /** Goes up when the caption font became ready. */
  fontEpoch: number;
  ratio: Ratio;
  /** The saved document is the one on screen, so it can be exported. */
  saved: boolean;
  savedVersion: () => number | null;
  exports: ReturnType<typeof useOpeningExports>;
  onUse: (kind: OpeningKind, project: Project) => void;
  onPreview: (kind: OpeningKind, project: Project) => void;
  onClose: () => void;
  /** The person's choices on each card, kept by the editor so they survive a preview. */
  picks: HookPicks;
  setPicks: (next: HookPicks) => void;
}

export interface HookPick { line?: string; punch?: boolean; sound?: boolean; broll?: string }
export type HookPicks = Partial<Record<OpeningKind, HookPick>>;

const INTRO: Record<OpeningKind, string> = {
  command: "Opens on an instruction.",
  result: "Opens on the payoff, then earns it.",
  object: "Opens on the thing you are talking about.",
};
const SOUND_LABEL: Record<OpeningKind, string> = { command: "Hit at 0:00", result: "Riser into the cut", object: "Whoosh on the cut" };
const NOT_FOUND: Record<OpeningKind, string> = {
  command: "No line starts with an instruction word the rule knows.",
  result: "No line is labelled Payoff, has a number or says a result word.",
  object: "No line says “this”, “these” or “here’s”.",
};
const lineKey = (l: { clipId: string; firstTokenId: string }): string => `${l.clipId} ${l.firstTokenId}`;
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

interface Variant {
  captions: readonly Caption[];
  project: Project;
  /** The first and last piece of the timeline, which are what gets measured. */
  key: string;
}

function variantOf(project: Project, captionsOptions: ReturnType<typeof captionOptionsOf>, ratio: Ratio): Variant | null {
  try {
    const at = piecesOf(project, ratio);
    if (!at) return null;
    return { project, captions: deriveCaptions(project, captionsOptions), key: `${ratio}:${at.key}` };
  } catch { return null; }
}

/** The opening and last pieces of a variant, framed as the shape being looked at shows them. */
const piecesOf = (project: Project, ratio: Ratio) => hookPieces(createTimeMap(project).segments, (clipId) => {
  const clip = project.sequence.find((c) => c.id === clipId);
  return { keys: clip ? framingKeys(clip, ratio) : null, punch: !!clip?.fx?.punch };
});

/** Measure the opening and last piece of each variant, one at a time, keeping what was already measured. */
function useMeasured(variants: ReadonlyArray<Variant | null>, ratio: Ratio): ReadonlyMap<string, Measured> {
  const [done, setDone] = useState<ReadonlyMap<string, Measured>>(new Map());
  const cache = useRef(new Map<string, Measured>());
  const wanted = variants.flatMap((v) => (v ? [v.key] : [])).join("|");
  useEffect(() => {
    let stop = false;
    void (async () => {
      for (const v of variants) {
        if (!v || cache.current.has(v.key)) continue;
        const at = piecesOf(v.project, ratio)!;
        const m = await measureHook(at.opening, at.last, liveMeasureDeps, RATIO_SIZE[ratio], endCardSpec(v.project.brand), openingMusic(v.project)).catch((): Measured => ({ why: {} }));
        if (stop) return;
        cache.current.set(v.key, m);
        setDone(new Map(cache.current));
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return done;
}

/** A still of the moment the first caption is up: the picture as framed, the caption, and what Reels covers. */
function Still({ variant, template, titles, fontEpoch, ratio }: { variant: Variant; template: Template; titles: readonly RenderTitle[]; fontEpoch: number; ratio: Ratio }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = RATIO_SIZE[ratio];
  const at = useMemo(() => {
    const p = variant.project;
    const tm = createTimeMap(p);
    const caption = variant.captions[0] ?? null;
    const t = caption ? Math.max(caption.start, Math.min(caption.end - 1, caption.start + 500)) : 0;
    const over = brollAt(brollSpans(p, tm), t);
    const seg = tm.segments.find((s) => t >= s.tlStart && t < s.tlEnd) ?? tm.segments[0]!;
    const clip = p.sequence.find((c) => c.id === seg.clipId)!;
    return {
      t, caption, punch: !!clip.fx?.punch,
      assetId: over ? over.assetId : seg.assetId,
      srcMs: Math.round(over ? over.srcStart + t - over.start : segmentSource(seg, t)),
      keys: over ? (over.fit ? null : [{ t: 0, x: 5000 }]) : framingKeys(clip, ratio),
    };
  }, [variant, ratio]);
  const [picture, setPicture] = useState<{ src: string; w: number; h: number } | null>(null);
  useEffect(() => {
    // jsdom has no video or canvas.
    if (/jsdom/i.test(navigator.userAgent)) return;
    let stop = false;
    setPicture(null);
    void (async () => {
      try {
        const url = (await liveMeasureDeps.playback(at.assetId)).videoUrl;
        const got = await grabFrames(url, [at.srcMs / 1000], { w: 360 });
        if (!got.ok || stop) return;
        const f = got.frames[0]!;
        const c = document.createElement("canvas");
        c.width = f.width; c.height = f.height;
        c.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
        setPicture({ src: c.toDataURL(), w: f.width, h: f.height });
      } catch { /* the caption on black stays */ }
    })();
    return () => { stop = true; };
  }, [at.assetId, at.srcMs]);
  useEffect(() => {
    const ctx = canvas.current?.getContext?.("2d");
    if (!ctx) return;
    drawCaption(ctx as unknown as Ctx2D, at.caption, size, template, at.t);
    drawTitles(ctx as unknown as Ctx2D, titles, size, at.t, { settled: true });
  }, [at, size, template, titles, fontEpoch]);
  const zone = ratio === "9:16" ? zoneById("reels") : undefined;
  const framing = picture ? stageFraming(at.keys, at.srcMs, picture.w, picture.h, size) : null;
  return (
    <div className="hook-still" data-testid="hook-still" data-picture={picture ? "true" : "false"} data-src-ms={at.srcMs} data-asset={at.assetId} style={{ aspectRatio: `${size.width} / ${size.height}` }} aria-hidden="true">
      {picture && framing && <img src={picture.src} alt="" style={{ objectFit: framing.fit, objectPosition: framing.position, ...(framing.transform || at.punch ? { transform: [at.punch ? "scale(1.15)" : "", framing.transform].filter(Boolean).join(" ") } : {}) }} />}
      <canvas ref={canvas} width={size.width} height={size.height} />
      {zone && <ZoneOverlay zone={zone} />}
    </div>
  );
}

const MARK: Record<Check["status"], string> = { pass: "✓", fail: "✗", unknown: "?" };
const SAID: Record<Check["status"], string> = { pass: "Passes", fail: "Fails", unknown: "Not measured" };

function Checklist({ checks, kind }: { checks: readonly Check[]; kind: string }) {
  const s = summarize(checks);
  return (
    <>
      <p className="hook-count" data-testid={`hook-count-${kind}`}><strong>{s.pass} of {s.total}</strong> checks pass{s.unknown ? `, ${s.unknown} not measured` : ""}</p>
      <ul className="checks hook-checks" data-testid={`hook-checks-${kind}`}>
        {checks.map((c) => (
          <li key={c.id} data-check={c.id} data-status={c.status}>
            <span aria-hidden="true" className={c.status === "fail" ? "warn" : c.status === "unknown" ? "muted" : ""}>{MARK[c.status]}</span>
            <span><span className="sr-only">{SAID[c.status]}: </span>{c.label}{c.status !== "pass" && <span className="muted"> {c.detail}</span>}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Where the export of one opening stands, and its files. */
function OpeningExport({ kind, item, kept, queued, savedVersion }: { kind: OpeningKind; item: ExportView | undefined; /** The newest finished video still there. */ kept: ExportView | undefined; queued: QueueUpdate | undefined; savedVersion: number | null }) {
  const [links, setLinks] = useState<{ id: string; at: number; videoUrl: string; srtUrl: string; vttUrl: string } | null>(null);
  const [problem, setProblem] = useState("");
  const doneId = kept?.id ?? null;
  const load = useCallback(async (id: string) => {
    try {
      const r = await api<{ videoUrl: string; srtUrl: string; vttUrl: string }>(`/api/exports/${id}/downloads`);
      setLinks({ id, at: Date.now(), ...r }); setProblem("");
    } catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
  }, []);
  useEffect(() => { if (doneId) void load(doneId); }, [doneId, load]);
  useFreshLinks(links && links.id === doneId ? links.at : null, () => { if (doneId) void load(doneId); });
  const name = OPENING_NAME[kind];
  const files = (
    <>
      {kept && links?.id === kept.id && (
        <p className="row">
          <a href={links.videoUrl} download>Download {name} (MP4)</a>
          <a href={links.srtUrl} download>SRT</a>
          <a href={links.vttUrl} download>VTT</a>
          <button className="secondary" aria-label={`Refresh the ${name} links`} onClick={() => void load(kept.id)}>Refresh links</button>
        </p>
      )}
      {kept && savedVersion !== null && kept.docVersion < savedVersion && <p className="muted">Made from an earlier version of the project.</p>}
      {problem && <p className="error" role="alert">{problem}{doneId && links?.id !== doneId && <> <button className="secondary" onClick={() => void load(doneId)}>Get the {name} links again</button></>}</p>}
    </>
  );
  const earlier = kept && <><p className="muted">Your last finished video is still here.</p>{files}</>;
  // What "Export all three" says about this one comes first until it is rendering: an older video is only shown as an older one.
  if (queued && (queued.state === "waiting" || queued.state === "not_started" || queued.state === "failed")) {
    return <><p className={queued.state === "failed" ? "error" : "muted"} role="status" data-testid={`hook-export-${kind}`}>{queued.text ?? "Waiting for its turn to export."}</p>{earlier}</>;
  }
  if (!item) return null;
  return (
    <div data-testid={`hook-export-${kind}`}>
      <p className={item.status === "failed" ? "error" : "muted"} role="status">{statusText(item)}</p>
      {kept && kept !== item ? earlier : files}
    </div>
  );
}

export function HookLab({ project, videos, beats, fontEpoch, ratio, saved, savedVersion, exports, onUse, onPreview, onClose, picks, setPicks }: HookLabProps) {
  const template = useMemo(() => resolveTemplate(brandedStyle(project, styleForRatio(project.captionStyle, ratio))), [project, ratio]);
  const options = useMemo(() => captionOptionsOf(template), [template]);
  const titles = useMemo<RenderTitle[]>(() => titleSpans(project.titles, Number.MAX_SAFE_INTEGER).map((t) => ({ start: t.start, end: t.end, words: t.words, template: resolveTitle(titleStyle(t, { ...brandedStyle(project, project.captionStyle) })) })), [project]);
  const lines = useMemo(() => openingLines(project), [project]);
  const suggested = useMemo(() => suggestOpenings(project), [project]);
  const current = useMemo(() => variantOf(project, options, ratio), [project, options, ratio]);

  const cards = useMemo(() => OPENING_KINDS.map((kind) => {
    const pick = picks[kind] ?? {};
    const chosen = pick.line ? lines.find((l) => lineKey(l) === pick.line) : undefined;
    const suggestion: OpeningSuggestion | null = suggested[kind];
    const line = chosen ?? suggestion?.line ?? null;
    const broll = kind === "object" && videos.some((v) => v.id === pick.broll) ? pick.broll : undefined;
    const choice: OpeningChoice | null = line ? {
      kind, line: { clipId: line.clipId, firstTokenId: line.firstTokenId, lastTokenId: line.lastTokenId },
      ...(kind === "command" && pick.punch !== false ? { punch: true } : {}), ...(pick.sound !== false ? { sound: true } : {}), ...(broll ? { brollAssetId: broll } : {}),
    } : null;
    let result: OpeningResult | null = null;
    try { result = choice ? buildOpening(project, choice) : null; } catch { result = { ok: false, reason: "This opening could not be built." }; }
    const variant = result?.ok ? variantOf(result.project, options, ratio) : null;
    const why = chosen && chosen.firstTokenId !== suggestion?.line.firstTokenId ? "You chose this line." : suggestion?.why ?? NOT_FOUND[kind];
    return { kind, pick, line, choice, result, variant, why };
  }), [project, options, lines, suggested, picks, videos, ratio]);

  const measured = useMeasured([current, ...cards.map((c) => c.variant)], ratio);
  const checksOf = (v: Variant): Check[] => {
    const tm = createTimeMap(v.project);
    return hookList({
      captions: v.captions,
      voiceStartMs: firstVoiceMs(v.project, tm),
      measured: visibleMeasured(measured.get(v.key) ?? { why: {} }, brollSpans(v.project, tm), tm.duration),
      firstEffectMs: placeSfx(v.project, tm).placed[0]?.atMs,
      lastCutOffMs: lastCutOff(v.project, tm, beats),
    });
  };

  // The list of exports: what already exists for each opening, kept fresh while something is rendering.
  const [list, setList] = useState<ExportView[]>([]);
  const [listProblem, setListProblem] = useState("");
  const { list: fetchList, running, queue } = exports;
  const live = running || list.some((e) => isLive(e));
  const states = OPENING_KINDS.map((k) => queue[k]?.state ?? "").join();
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    let stop = false;
    const read = () => fetchList().then((l) => { if (!stop) { setList(l); setListProblem(""); } }, (e) => { if (!stop) setListProblem(explainExport(e instanceof ApiError ? e.code : "network")); });
    void read();
    const t = live ? setInterval(() => void read(), 3000) : null;
    return () => { stop = true; if (t) clearInterval(t); };
  }, [fetchList, live, states, asked]);
  // With a saved clip on the timeline, openings can be previewed and used; the export is then the clip's own.
  const inClip = project.saved?.open !== undefined;
  const latest = (kind: OpeningKind) => inClip ? undefined : list.find((e) => isListed(e) && e.opening === kind && (e.ratio ?? "9:16") === ratio);
  const kept = (kind: OpeningKind) => inClip ? undefined : list.find((e) => e.status === "done" && !e.expired && e.opening === kind && (e.ratio ?? "9:16") === ratio);
  const retry = async (kind: OpeningKind, id: string) => {
    exports.forget(kind);
    try { await api(`/api/exports/${id}/retry`, { method: "POST" }); setListProblem(""); }
    catch (e) { setListProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    setAsked((n) => n + 1);
  };

  const remove = async (id: string) => {
    if (!window.confirm("Delete this video and its caption files? This cannot be undone.")) return;
    try { await api(`/api/exports/${id}`, { method: "DELETE" }); setListProblem(""); storageChanged(); }
    catch (e) { setListProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    setAsked((n) => n + 1);
  };

  const ready = cards.flatMap((c) => (c.choice && c.result?.ok && c.result.changed ? [c.choice] : []));
  const change = (kind: OpeningKind, next: HookPick) => setPicks({ ...picks, [kind]: { ...picks[kind], ...next } });

  // The editor behind this screen must not be reachable with Tab while it is open.
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null; // read before inert takes the focus away
    const behind = [...(root.current?.parentElement?.children ?? [])].filter((el) => el !== root.current);
    for (const el of behind) el.setAttribute("inert", "");
    back.current?.focus();
    return () => { for (const el of behind) el.removeAttribute("inert"); before?.focus?.(); };
  }, []);

  return (
    <div className="hooklab" role="dialog" aria-modal="true" aria-label="Hook lab" ref={root} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <header className="hooklab-head">
        <div>
          <h1>Three ways to open this video</h1>
          <p className="muted">Each one moves one of your own lines to the start. No word is rewritten, and nothing changes until you use one.{ratio === "9:16" ? " The hatched areas are what Reels covers." : ""}</p>
        </div>
        <button className="secondary" ref={back} onClick={onClose}>Back to the editor</button>
      </header>

      <div className="hook-grid">
        <section className="hook-card" aria-label="Current opening">
          <h2>Current opening</h2>
          {current && <>
            <Still variant={current} template={template} titles={titles} fontEpoch={fontEpoch} ratio={ratio} />
            <p className="hook-line">“{lines[0]?.text ?? ""}”</p>
            <Checklist checks={checksOf(current)} kind="current" />
          </>}
        </section>

        {cards.map(({ kind, pick, line, result, variant, why }) => (
          <section key={kind} className="hook-card" aria-label={OPENING_NAME[kind]} data-testid={`hook-card-${kind}`}>
            <h2>{OPENING_NAME[kind]}</h2>
            <p className="muted">{INTRO[kind]}</p>
            <div className="field"><label htmlFor={`hook-line-${kind}`}>Line</label>
              <select id={`hook-line-${kind}`} value={line ? lineKey(line) : ""} onChange={(e) => change(kind, { line: e.currentTarget.value })}>
                {!line && <option value="">Choose a line</option>}
                {lines.map((l) => <option key={lineKey(l)} value={lineKey(l)}>{l.text}</option>)}
              </select></div>
            <p className="muted" data-testid={`hook-why-${kind}`}>{why}</p>
            <div className="hook-options">
              {kind === "command" && <label className="check"><input type="checkbox" checked={pick.punch !== false} onChange={(e) => change(kind, { punch: e.currentTarget.checked })} /> Punch in on the line</label>}
              <label className="check"><input type="checkbox" checked={pick.sound !== false} onChange={(e) => change(kind, { sound: e.currentTarget.checked })} /> {SOUND_LABEL[kind]}</label>
              {kind === "object" && videos.length > 1 && (
                <div className="field"><label htmlFor="hook-broll">Show another video over the line</label>
                  <select id="hook-broll" value={videos.some((v) => v.id === pick.broll) ? pick.broll : ""} onChange={(e) => change(kind, { broll: e.currentTarget.value })}>
                    <option value="">No, keep the line’s own picture</option>
                    {videos.map((v) => <option key={v.id} value={v.id}>{v.filename}</option>)}
                  </select></div>
              )}
            </div>
            {result && !result.ok && <p className="warn">{result.reason}</p>}
            {result?.ok && variant && <>
              <Still variant={variant} template={template} titles={titles} fontEpoch={fontEpoch} ratio={ratio} />
              <ol className="hook-events" aria-label="The first 3 seconds">
                {openingEvents(variant.project, variant.captions).map((e, i) => <li key={i}><span className="hook-time">{secs(e.atMs)}</span> {e.text}</li>)}
              </ol>
              <Checklist checks={checksOf(variant)} kind={kind} />
              <ul className="hook-changes" aria-label="What using it changes">
                {result.changes.map((c) => <li key={c}>{c}</li>)}
                {result.warnings.map((w) => <li key={w} className="warn">{w}</li>)}
                {!result.changed && <li className="muted">Your video already opens this way.</li>}
              </ul>
            </>}
            <div className="hook-actions">
              <button disabled={!result?.ok || !result.changed} onClick={() => result?.ok && onUse(kind, result.project)}>Use this opening</button>
              <button className="secondary" disabled={!result?.ok || !result.changed} aria-label={`Preview ${OPENING_NAME[kind]}`} onClick={() => result?.ok && onPreview(kind, result.project)}>Preview</button>
            </div>
            <OpeningExport kind={kind} item={latest(kind)} kept={kept(kind)} queued={exports.ratio === ratio && !inClip ? queue[kind] : undefined} savedVersion={savedVersion()} />
            {kept(kind) && <button className="secondary" aria-label={`Delete the exported ${OPENING_NAME[kind]} video`} onClick={() => void remove(kept(kind)!.id)}>Delete video</button>}
            {latest(kind)?.status === "failed" && !latest(kind)?.expired && !running && <button className="secondary" onClick={() => void retry(kind, latest(kind)!.id)}>Try the export again</button>}
          </section>
        ))}
      </div>

      <footer className="hooklab-foot">
        <button disabled={!saved || running || inClip || ready.length === 0} onClick={() => void exports.run(ready, savedVersion, ratio)}>
          {ready.length === 3 ? "Export all three" : ready.length === 2 ? "Export both openings" : "Export this opening"}
        </button>
        <span className="muted">
          {inClip ? "A saved clip is on the timeline: press Use on an opening, then export the clip." : !saved ? "Waiting for your changes to be saved." : running ? "Exporting one after another. You can go back to the editor, but keep this tab open. If you edit now, the videos still to come include your edits." : `Makes ${ready.length} separate ${ratio} ${ready.length === 1 ? "video" : "videos"}, one after another. Keep this tab open. Your project is not changed.`}
        </span>
        {listProblem && <><span className="error" role="alert">{listProblem}</span> <button className="secondary" onClick={() => setAsked((n) => n + 1)}>Check again</button></>}
      </footer>
    </div>
  );
}
