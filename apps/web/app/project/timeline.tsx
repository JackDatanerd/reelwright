"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { dragTrimToken, dropIndex, snapPoints, framingKeys, type Ratio, type Caption, type Project, type Span, type TimeMap } from "@reelwright/core";
import { laneGeometry } from "../../lib/music";
import { clipLabel, trimPreview, sectionRuns, snapClick, stripMs, stripScale, stripX } from "../../lib/timeline";
import type { Wave } from "../../lib/waveform";
import { CaptionLane, Ruler, SectionLane, TitleLane, VoiceLane, type Place, type TitleBar } from "./lanes";
import { clipSpeedEnds, speedText } from "./speed-panel";
import { scrollToShow } from "../../lib/zoom";

// Session 12: the clip strip. One block per clip, as wide as it plays. Everything it does goes through
// the pure functions in @reelwright/core; this file only turns clicks, keys and drags into calls.

export interface TimelineProps {
  project: Project;
  timeMap: TimeMap;
  captions: readonly Caption[];
  /** Drag one end of a caption. */
  captionEdge?: (firstTokenId: string, edge: "start" | "end", toMs: number) => void;
  /** The titles on the picture, and moving or resizing one. */
  titles?: readonly TitleBar[];
  titleTime?: (id: string, start: number, duration: number) => void;
  playheadMs: number;
  selected: string | null;
  disabled: boolean;
  select: (clipId: string | null) => void;
  seek: (ms: number) => void;
  /** Move an edge to a token. */
  trim: (clipId: string, edge: "start" | "end", tokenId: string) => void;
  /** One token at a time from the keyboard. */
  step: (clipId: string, edge: "start" | "end", direction: "longer" | "shorter") => void;
  reorder: (clipId: string, toIndex: number) => void;
  /** 1 = Fit (whole project across the panel); larger is wider and scrolls sideways. */
  zoom?: number;
  /** Session 17: whose crop positions the diamonds show. */
  ratio?: Ratio;
  /** Session 13: the music lane under the clips. null = no music. */
  music?: { name: string; durationMs: number | null; blocks: readonly Span[]; duckOn: boolean; gainDb: number } | null;
  /** Session 21: the B-roll lane above the clips. */
  broll?: ReadonlyArray<{ id: string; start: number; end: number; name: string }>;
  /** Session 23: the sound effects lane under the music. `at` is the mark; the sound starts `hitMs` before it. */
  sfx?: ReadonlyArray<{ id: string; at: number; hitMs: number; name: string }>;
  /** Session 19: beat times of the music track, drawn as marks on the clips. */
  beats?: readonly number[];
  /** Session 19: a click on the timeline also snaps to beats. */
  snapBeats?: boolean;
  /** Session 28: a finger, not a mouse. Dragging scrolls the strip, so lines are reordered with their arrows instead. */
  touch?: boolean;
  /** Sound shapes of the videos, for the voice lane. */
  waves?: ReadonlyMap<string, Wave>;
}

/** A trim handle has to move this far before it counts: a click, or a hand that shook, changes nothing. */
const DRAG_PX = 4;

const NO_WAVES: ReadonlyMap<string, Wave> = new Map();
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const NO_TITLES: readonly TitleBar[] = [];
export function Timeline({ project, timeMap, captions, playheadMs, selected, disabled, select, seek, trim, step, reorder, zoom = 1, music = null, broll = [], sfx = [], beats = [], snapBeats = false, ratio = "9:16", touch = false, waves = NO_WAVES, captionEdge, titles = NO_TITLES, titleTime }: TimelineProps) {
  const [drop, setDrop] = useState<{ from: string; index: number } | null>(null);
  const [drag, setDrag] = useState<{ clipId: string; edge: "start" | "end"; x0: number; token: string | null } | null>(null);
  // Worked out once per edit: each of these reads the whole transcript or every caption.
  const labels = useMemo(() => new Map(project.sequence.map((c) => [c.id, clipLabel(project, c.id)])), [project]);
  const captionsOf = useMemo(() => {
    const out = new Map<string, Caption[]>();
    for (const c of captions) { const list = out.get(c.clipId); if (list) list.push(c); else out.set(c.clipId, [c]); }
    return out;
  }, [captions]);
  const total = Math.max(1, timeMap.duration);
  const scroller = useRef<HTMLDivElement>(null);
  // Where the clips really are, so the lanes can line up with them. Null until measured (and where nothing is laid out).
  const strip = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<{ width: number; clips: Array<[left: number, width: number]> } | null>(null);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => {
      const from = el.getBoundingClientRect().left;
      const clips = Array.from(el.children, (c): [number, number] => { const r = c.getBoundingClientRect(); return [r.left - from, r.width]; });
      const width = el.scrollWidth;
      const next = width > 0 && clips.every(([, w]) => w > 0) ? { width, clips } : null;
      setDrawn((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [project.sequence, timeMap, zoom]);
  // One way of placing a moment, shared by every lane above and below the strip. It only changes when the clips as drawn
  // do, so the memoised lanes are not redrawn on every step of the playhead.
  const boxes = useMemo(() => (drawn && drawn.clips.length === project.sequence.length
    ? project.sequence.map((c, i) => ({ start: timeMap.clipStart(c.id), end: timeMap.clipEnd(c.id), left: drawn.clips[i]![0], width: drawn.clips[i]![1] }))
    : null), [drawn, project.sequence, timeMap]);
  const at = useMemo((): Place => {
    // Without measurements (nothing laid out) time is taken as proportional.
    const width = boxes ? drawn!.width : 800 * Math.max(1, zoom);
    const share = (ms: number) => (boxes ? stripX(boxes, ms) / width : ms / total);
    return {
      width,
      ms: (x) => (boxes ? stripMs(boxes, x) : (x / width) * total),
      px: (ms) => share(ms) * width,
      css: (ms) => `${share(ms) * 100}%`,
      span: (start, end) => ({ left: `${share(start) * 100}%`, width: `${(share(end) - share(start)) * 100}%` }),
      lane: boxes ? `${width}px` : `${Math.max(1, zoom) * 100}%`,
    };
  }, [boxes, drawn, total, zoom]);
  /** Percent across the lanes at a timeline time. */
  const across = (ms: number) => (at.px(ms) / at.width) * 100;
  const laneWidth = at.lane;
  // Keep the playhead on screen whenever the strip is wider than the panel: zoomed in, or many clips at Fit.
  // Scrolling by hand is left alone: this runs only when the playhead or the layout moves.
  useEffect(() => {
    const el = scroller.current;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const next = scrollToShow({ left: el.scrollLeft, width: el.clientWidth }, (across(playheadMs) / 100) * el.scrollWidth);
    if (next !== null) el.scrollLeft = next;
  }, [playheadMs, zoom, total, at]);

  // Lane callbacks keep one identity for the same reason as `at`.
  const seekRef = useRef(seek);
  seekRef.current = seek;
  const goTo = useCallback((ms: number) => seekRef.current(ms), []);
  const edgeRef = useRef(captionEdge);
  edgeRef.current = captionEdge;
  const dragEdge = useCallback((id: string, edge: "start" | "end", ms: number) => edgeRef.current?.(id, edge, ms), []);
  const titleRef = useRef(titleTime);
  titleRef.current = titleTime;
  const dragTitle = useCallback((id: string, start: number, duration: number) => titleRef.current?.(id, start, duration), []);
  const headRef = useRef(playheadMs);
  headRef.current = playheadMs;
  // Worked out once per edit, not on every step of the playhead, from the captions on screen.
  const fixed = useMemo(() => snapPoints(project, { derived: { timeMap, captions }, ...(snapBeats ? { beats } : {}) }), [project, timeMap, captions, snapBeats, beats]);
  // The ruler snaps as the clips do.
  const goToX = useCallback((x: number) => {
    const ms = boxes ? stripMs(boxes, x) : (x / at.width) * total;
    seekRef.current(snapClick(ms, boxes ? stripScale(boxes, x) : total / at.width, fixed, headRef.current));
  }, [boxes, at.width, total, fixed]);
  const runs = useMemo(() => sectionRuns(project, timeMap), [project, timeMap]);

  const trimHandlePointer = {
    down: (e: React.PointerEvent<HTMLButtonElement>, clipId: string, edge: "start" | "end") => {
      if (disabled) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      select(clipId);
      setDrag({ clipId, edge, x0: e.clientX, token: null });
    },
    move: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!drag) return;
      const len = timeMap.clipEnd(drag.clipId) - timeMap.clipStart(drag.clipId);
      // The width of the clip as drawn, read only while a handle is held (reading it on every redraw forces a layout).
      const px = e.currentTarget.parentElement?.getBoundingClientRect().width || 1;
      const dx = e.clientX - drag.x0;
      const token = Math.abs(dx) < DRAG_PX ? null : dragTrimToken(project, drag.clipId, drag.edge, (dx * len) / px, timeMap);
      if (token !== drag.token) setDrag({ ...drag, token });
    },
    up: () => {
      if (drag?.token) trim(drag.clipId, drag.edge, drag.token);
      setDrag(null);
    },
    // The browser took the pointer for itself (a scroll, a system gesture): nothing is trimmed.
    cancel: () => setDrag(null),
  };

  const dragNote = useMemo(() => (drag?.token ? trimPreview(project, drag.clipId, drag.edge, drag.token) : ""), [project, drag?.clipId, drag?.edge, drag?.token]);
  return (
    <div className="timeline" role="group" aria-label="Timeline" data-testid="timeline">
      <div className="tl-scroll" ref={scroller} data-testid="timeline-scroll">
      {/* The desktop-only lanes: a phone keeps the strip and the lanes it can act on. */}
      {!touch && <Ruler total={total} at={at} seek={goToX} />}
      {!touch && runs.length > 0 && <SectionLane runs={runs} at={at} seek={goTo} />}
      {!touch && titles.length > 0 && <TitleLane titles={titles} at={at} total={total} seek={goTo} change={dragTitle} />}
      {!touch && captions.length > 0 && <CaptionLane captions={captions} at={at} seek={goTo} edge={disabled ? undefined : dragEdge} />}
      {broll.length > 0 && (
        <div className="tl-broll" style={{ width: laneWidth }} data-testid="broll-lane" role="group" aria-label="B-roll lane">
          {broll.map((b) => (
            <button key={b.id} data-broll={b.id} className="tl-broll-bar" style={{ left: `${across(b.start)}%`, width: `${across(b.end) - across(b.start)}%` }}
              title={`${b.name}: ${seconds(b.start)} to ${seconds(b.end)}`} aria-label={`B-roll ${b.name}, ${seconds(b.start)} to ${seconds(b.end)}`} onClick={() => seek(b.start)}>{b.name}</button>
          ))}
        </div>
      )}
      <div className="tl-strip" ref={strip} style={{ width: `${Math.max(1, zoom) * 100}%` }}>
        {project.sequence.map((c, i) => {
          const start = timeMap.clipStart(c.id);
          const len = timeMap.clipEnd(c.id) - start;
          const label = labels.get(c.id) ?? "";
          const mine = captionsOf.get(c.id) ?? [];
          const here = playheadMs >= start && playheadMs < start + len;
          const from = drop ? project.sequence.findIndex((x) => x.id === drop.from) : -1;
          const marker = drop && drop.from !== c.id && drop.index === i ? (i <= from ? " drop-before" : " drop-after") : "";
          const cls = `tl-clip${selected === c.id ? " selected" : ""}${marker}`;
          return (
            <div key={c.id} className={cls} style={{ flexGrow: Math.max(len, 1), flexBasis: 0 }} data-clip={c.id} draggable={!disabled && !touch && !drag} tabIndex={0} role="button" aria-pressed={selected === c.id}
              aria-label={`Clip ${i + 1} of ${project.sequence.length}: ${label}, ${seconds(len)}`}
              onClick={(e) => {
                select(c.id);
                const r = e.currentTarget.getBoundingClientRect();
                const ms = start + (r.width > 0 ? ((e.clientX - r.left) / r.width) * len : 0);
                seek(snapClick(ms, r.width > 0 ? len / r.width : 0, fixed, playheadMs));
              }}
              onKeyDown={(e) => {
                if (disabled) return;
                if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); reorder(c.id, i + (e.key === "ArrowLeft" ? -1 : 1)); }
                else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(c.id); seek(start); }
              }}
              onDragStart={(e) => { if (drag) { e.preventDefault(); return; } e.dataTransfer.setData("text/plain", c.id); e.dataTransfer.effectAllowed = "move"; select(c.id); setDrop({ from: c.id, index: i }); }}
              onDragOver={(e) => {
                if (!drop) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                const ms = start + (r.width > 0 ? ((e.clientX - r.left) / r.width) * len : 0);
                const index = dropIndex(project, drop.from, ms, timeMap);
                if (index !== drop.index) setDrop({ from: drop.from, index });
              }}
              onDrop={(e) => { e.preventDefault(); if (drop) reorder(drop.from, drop.index); setDrop(null); }}
              onDragEnd={() => setDrop(null)}>
              <button className="tl-trim start" disabled={disabled} aria-label={`Trim the start of clip ${i + 1}. Drag, or use the arrow keys (left makes it longer)`}
                onPointerCancel={trimHandlePointer.cancel} onPointerDown={(e) => trimHandlePointer.down(e, c.id, "start")} onPointerMove={trimHandlePointer.move} onPointerUp={trimHandlePointer.up}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); step(c.id, "start", e.key === "ArrowLeft" ? "longer" : "shorter"); } }} />
              <span className="tl-label">{label}</span>
              {c.fx && <span className="tl-fx" title={`Effects: ${Object.entries(c.fx).map(([k, v]) => (v === true ? k : `${k === "punchOn" ? "zoom pulse" : k} on ${v}s`)).join(", ")}`}>FX</span>}
              {c.speed && (() => { const v = clipSpeedEnds(project, c); return <span className="tl-fx" data-testid="tl-speed" title="Speed of this clip">{v.from === v.to ? speedText(v.from) : `${speedText(v.from)}→${speedText(v.to)}`}</span>; })()}
              <span className="tl-len muted">{seconds(len)}</span>
              {beats.filter((b) => b >= start && b < start + len).map((b) => <span key={`b${b}`} className="tl-beat" data-testid="tl-beat" data-ms={b} style={{ left: `${((b - start) / Math.max(len, 1)) * 100}%` }} />)}
              {mine.map((x) => <span key={`${x.firstTokenId}`} className="tl-cap" style={{ left: `${((x.start - start) / Math.max(len, 1)) * 100}%` }} title={`Caption: ${x.text}`} />)}
              {framingKeys(c, ratio)?.filter((_, n, all) => n % Math.ceil(all.length / 100) === 0).map((k) => {
                const at = timeMap.toTimeline(c.id, k.t, "start");
                return at === null ? null : <span key={`k${k.t}`} className="tl-key" data-testid="tl-key" style={{ left: `${((at - start) / Math.max(len, 1)) * 100}%` }} title={`Crop position ${Math.round(k.x / 100)}% across`} />;
              })}
              {here && <span className="tl-head" style={{ left: `${((playheadMs - start) / Math.max(len, 1)) * 100}%` }} />}
              {drag?.clipId === c.id && dragNote && <span className="tl-note" data-testid="tl-trim-preview">{dragNote}</span>}
              <button className="tl-trim end" disabled={disabled} aria-label={`Trim the end of clip ${i + 1}. Drag, or use the arrow keys (right makes it longer)`}
                onPointerCancel={trimHandlePointer.cancel} onPointerDown={(e) => trimHandlePointer.down(e, c.id, "end")} onPointerMove={trimHandlePointer.move} onPointerUp={trimHandlePointer.up}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); step(c.id, "end", e.key === "ArrowRight" ? "longer" : "shorter"); } }} />
            </div>
          );
        })}
      </div>
        {!touch && waves.size > 0 && <VoiceLane segments={timeMap.segments} waves={waves} at={at} />}
        {music && (() => {
          const g = laneGeometry(total, music.durationMs, music.blocks);
          const place = (pct: number) => (boxes ? across((pct / 100) * total) : pct);
          const barPct = place(g.widthPct);
          const label = `Music: ${music.name}, ${music.gainDb} dB${music.duckOn ? ", lowered under speech" : ""}${music.durationMs !== null && music.durationMs < total ? ", ends before the video does" : ""}`;
          return (
            <div className="tl-music" style={{ width: laneWidth }} data-testid="music-lane" role="img" aria-label={label}>
              <div className="tl-music-bar" style={{ width: `${barPct}%` }} data-testid="music-bar">
                <span className="tl-music-label">♪ {music.name}</span>
                {music.duckOn && g.ducks.map((d, i) => <span key={i} className="tl-duck" style={{ left: `${(place(d.leftPct) / Math.max(barPct, 0.01)) * 100}%`, width: `${((place(d.leftPct + d.widthPct) - place(d.leftPct)) / Math.max(barPct, 0.01)) * 100}%` }} />)}
              </div>
            </div>
          );
        })()}
        {sfx.length > 0 && (
          <div className="tl-sfx" style={{ width: laneWidth }} data-testid="sfx-lane" role="group" aria-label="Sound effects lane">
            {sfx.map((s) => (
              <button key={s.id} data-sfx={s.id} className="tl-sfx-mark" style={{ left: `${across(s.at)}%` }} data-ms={s.at}
                title={`${s.name} at ${seconds(s.at)}`} aria-label={`Sound effect ${s.name} at ${seconds(s.at)}`} onClick={() => seek(Math.max(0, s.at - s.hitMs))}>{s.name}</button>
            ))}
          </div>
        )}
      </div>
      {!touch && <p className="muted tl-help">
        {project.sequence.length} {project.sequence.length === 1 ? "clip" : "clips"}, {seconds(total)}. Click a clip to select it and move the playhead (clicks there and on the ruler snap to clip edges{snapBeats && beats.length ? ", caption starts and beats" : " and caption starts"}).
        Drag the ends to trim (they land on word edges); drag a clip to move it, or Alt+←/→. S splits at the playhead; Delete removes the selected clip and closes the gap.
      </p>}
    </div>
  );
}
