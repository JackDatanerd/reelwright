"use client";
// Moments: the parts of a long recording that could stand alone as short videos. A model proposes them from the
// transcript; the person previews, moves the start and end a line at a time, or picks their own, and keeps the ones
// wanted as saved clips. Saving leaves the timeline as it is; "Save and edit" also puts the clip on it.
import { useEffect, useMemo, useRef, useState } from "react";
import { MOMENT_LENGTHS, MOMENT_LIMITS, openMoment, openSaved, saveStretch, savedStretch, transcriptLines, type EditResult, type Moment, type MomentLength, type Project, type TranscriptLine } from "@reelwright/core";
import { newClipId } from "./saved-panel";
import { findMoments, momentError, savedMoments, type MomentSearch } from "../../lib/moments";

export const MOMENTS_TEXT = {
  opinion: "Suggested by a language model, strongest first. That order is its opinion, not a prediction of views.",
  none: "Nothing was found that stands alone at this length. Try another length, or say what you are looking for.",
  unsaved: "Found, but they could not be saved: they will be gone after a reload.",
  gone: "The script no longer holds these words.",
  keep: "Save the ones you want: each becomes a clip of its own under Saved clips, with its hook as the post title.",
  notReady: "Waiting for the project to save.",
} as const;

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

interface Span { from: number; to: number }

export function MomentsPanel({ projectId, project, videos, saved, disabled, previewing, preview, open }: {
  projectId: string;
  project: Project;
  videos: readonly { id: string; filename: string }[];
  /** The server searches the SAVED script, so it must be the one on screen. */
  saved: boolean;
  disabled: boolean;
  previewing: boolean;
  preview: (next: Project | null) => void;
  /** One Undo step. `moved` = another timeline came on. */
  open: (next: Project, note: string, moved: boolean) => void;
}) {
  const [shown, setShown] = useState(false);
  const withWords = useMemo(() => [...new Set(project.tokens.filter((t) => t.kind === "word").map((t) => t.assetId))], [project.tokens]);
  const [picked, setPicked] = useState("");
  const assetId = withWords.includes(picked) ? picked : withWords[0] ?? "";
  const [length, setLength] = useState<MomentLength>("medium");
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [searches, setSearches] = useState<Record<string, MomentSearch>>({});
  /** Starts and ends the person moved, and moments of their own, as line numbers. */
  const [moved, setMoved] = useState<Record<string, Span>>({});
  const [own, setOwn] = useState<Record<string, Span[]>>({});
  const [playing, setPlaying] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [start, setStart] = useState<number | null>(null);
  // The column is short: without this a finished search can look as if nothing happened.
  const results = useRef<HTMLDivElement>(null);
  const [fresh, setFresh] = useState(0);
  useEffect(() => { if (fresh) results.current?.scrollIntoView?.({ block: "start", behavior: "smooth" }); }, [fresh]);

  const lines = useMemo(() => (shown && assetId ? transcriptLines(project, assetId) : []), [shown, assetId, project]);
  const lineOf = useMemo(() => {
    const index = new Map(project.tokens.map((t, i) => [t.id, i]));
    const at = new Map<string, number>();
    let n = 0;
    for (const t of project.tokens) {
      if (t.assetId !== assetId || t.kind !== "word") continue;
      while (n < lines.length - 1 && index.get(lines[n]!.lastTokenId)! < index.get(t.id)!) n++;
      at.set(t.id, n);
    }
    return at;
  }, [lines, assetId, project.tokens]);

  useEffect(() => {
    if (!shown) return;
    let alive = true;
    savedMoments(projectId).then((list) => {
      if (alive) setSearches((now) => ({ ...Object.fromEntries(list.map((s) => [s.assetId, s])), ...now }));
    }).catch((e) => { if (alive) setProblem(momentError(e)); });
    return () => { alive = false; };
  }, [shown, projectId]);

  const stop = () => { setPlaying(null); preview(null); };
  const search = async () => {
    stop(); setBusy(true); setProblem("");
    try {
      const found = await findMoments(projectId, assetId, length, focus);
      setSearches((now) => ({ ...now, [found.assetId]: found }));
      setMoved({});
      setFresh((n) => n + 1);
    } catch (e) { setProblem(momentError(e)); }
    setBusy(false);
  };

  if (withWords.length === 0) return null;
  const found = searches[assetId];
  const name = (id: string) => videos.find((v) => v.id === id)?.filename ?? "A deleted video";

  const spanOf = (m: Moment): Span | null => {
    const from = lineOf.get(m.firstTokenId), to = lineOf.get(m.lastTokenId);
    return from === undefined || to === undefined ? null : { from, to };
  };
  const onTimeline = (a: TranscriptLine, b: TranscriptLine) => project.sequence.length === 1 && project.sequence[0]!.firstTokenId === a.firstTokenId && project.sequence[0]!.lastTokenId === b.lastTokenId;
  const keep = (from: Project, a: TranscriptLine, b: TranscriptLine, title: string, hook: string): EditResult =>
    saveStretch(from, { id: newClipId(), name: title, hook, assetId, firstTokenId: a.firstTokenId, lastTokenId: b.lastTokenId }, (base) => openMoment(base, assetId, a.firstTokenId, b.lastTokenId));

  const card = (key: string, span: Span | null, title: string, hook: string, why: string) => {
    if (!span) return <li key={key}><span>{title} <span className="muted">{MOMENTS_TEXT.gone}</span></span></li>;
    const now = moved[key] ?? span;
    const a = lines[now.from], b = lines[now.to];
    if (!a || !b) return null;
    const nudge = (d: Partial<Span>) => { stop(); setMoved((m) => ({ ...m, [key]: { ...now, ...d } })); };
    const result = () => openMoment(project, assetId, a.firstTokenId, b.lastTokenId);
    const current = onTimeline(a, b);
    const kept = savedStretch(project, a.firstTokenId, b.lastTokenId);
    const editing = !!kept && project.saved?.open === kept;
    return (
      <li key={key}>
        <div className="moment">
          <strong>{title}</strong>
          <span className="muted">{clock(a.startMs)} to {clock(b.endMs)}, {clock(b.endMs - a.startMs)} long{kept ? ". Saved." : ""}{current ? " On the timeline now." : ""}</span>
          {hook && <span>Hook: “{hook}”</span>}
          {why && <span className="muted">{why}</span>}
          <span className="moment-edge"><span className="muted">Starts:</span> {a.text}</span>
          <div className="row">
            <button className="secondary" disabled={now.from === 0} aria-label={`Start ${title} one line earlier`} onClick={() => nudge({ from: now.from - 1 })}>Earlier</button>
            <button className="secondary" disabled={now.from >= now.to} aria-label={`Start ${title} one line later`} onClick={() => nudge({ from: now.from + 1 })}>Later</button>
          </div>
          <span className="moment-edge"><span className="muted">Ends:</span> {b.text}</span>
          <div className="row">
            <button className="secondary" disabled={now.to <= now.from} aria-label={`End ${title} one line earlier`} onClick={() => nudge({ to: now.to - 1 })}>Earlier</button>
            <button className="secondary" disabled={now.to >= lines.length - 1} aria-label={`End ${title} one line later`} onClick={() => nudge({ to: now.to + 1 })}>Later</button>
          </div>
          <div className="row">
            <button className="secondary" disabled={disabled || current} aria-label={`${playing === key && previewing ? "Stop" : "Preview"} ${title}`} onClick={() => {
              if (playing === key && previewing) return stop();
              const r = result();
              if (r.changed) { setPlaying(key); preview(r.project); } else setProblem(r.reason ?? "");
            }}>{playing === key && previewing ? "Stop" : "Preview"}</button>
            <button className="secondary" disabled={disabled || previewing || !!kept} aria-label={`Save ${title} as a clip`} onClick={() => {
              const r = keep(project, a, b, title, hook);
              if (r.changed) open(r.project, `Saved “${title}” as a clip.`, false); else setProblem(r.reason ?? "");
            }}>{kept ? "Saved" : "Save as clip"}</button>
            <button disabled={disabled || editing} aria-label={`Edit ${title} as a clip`} onClick={() => {
              const made = kept ? null : keep(project, a, b, title, hook);
              if (made && !made.changed) { setProblem(made.reason ?? ""); return; }
              const from = made ? made.project : project;
              const id = kept ?? from.saved!.clips.at(-1)!.id;
              const r = openSaved(from, id);
              if (r.changed) { setPlaying(null); open(r.project, `Editing “${title}”.`, true); } else setProblem(r.reason ?? "");
            }}>{kept ? "Edit" : "Save and edit"}</button>
          </div>
        </div>
      </li>
    );
  };

  /** Every suggestion not saved yet, with any start or end the person moved, as one Undo step. */
  const saveAll = (items: readonly Moment[]) => {
    let next = project, done = 0, why = "";
    for (const m of items) {
      const span = moved[`${assetId}:${m.firstTokenId}:${m.lastTokenId}`] ?? spanOf(m);
      const a = span && lines[span.from], b = span && lines[span.to];
      if (!a || !b || savedStretch(next, a.firstTokenId, b.lastTokenId)) continue;
      const r = keep(next, a, b, m.title, m.hook);
      if (r.changed) { next = r.project; done++; } else why = r.reason ?? "";
    }
    setProblem(why);
    if (done) open(next, `Saved ${done} ${done === 1 ? "clip" : "clips"}.`, false);
  };
  const words = project.tokens.filter((t) => t.assetId === assetId);
  const q = query.trim().toLowerCase();
  const hits = q.length >= 2 ? lines.map((l, i) => [l, i] as const).filter(([l]) => l.text.toLowerCase().includes(q)).slice(0, 12) : [];
  const whole = () => openMoment(project, assetId, words[0]!.id, words[words.length - 1]!.id);
  const isMoment = project.saved?.open === undefined && project.sequence.length === 1 && project.sequence[0]!.id.startsWith("moment-") && project.sequence[0]!.assetId === assetId;

  return (
    <div className="cleanup moments">
      <div className="row">
        <button className="secondary" aria-expanded={shown} onClick={() => { if (shown) stop(); setShown(!shown); }}>{shown ? "Close moments" : "Find moments"}</button>
        {isMoment && <button className="secondary" disabled={disabled} onClick={() => { const r = whole(); if (r.changed) open(r.project, "The whole video is back on the timeline.", true); }}>Back to the whole video</button>}
      </div>
      {shown && (
        <>
          {withWords.length > 1 && <label className="field">Video
            <select value={assetId} onChange={(e) => { stop(); setPicked(e.currentTarget.value); setStart(null); }}>{withWords.map((id) => <option key={id} value={id}>{name(id)}</option>)}</select>
          </label>}
          <label className="field">Length
            <select value={length} onChange={(e) => setLength(e.currentTarget.value as MomentLength)}>
              {(Object.keys(MOMENT_LENGTHS) as MomentLength[]).map((k) => <option key={k} value={k}>{MOMENT_LENGTHS[k].label}</option>)}
            </select>
          </label>
          <label className="field">What are you looking for? (optional)
            <input type="text" value={focus} maxLength={MOMENT_LIMITS.maxFocus} placeholder="e.g. pricing advice, funny stories" onChange={(e) => setFocus(e.currentTarget.value)} />
          </label>
          <div className="row">
            <button disabled={busy || disabled || !saved} onClick={() => void search()}>{busy ? "Reading the transcript…" : found ? "Search again" : "Search"}</button>
            {!saved && <span className="muted">{MOMENTS_TEXT.notReady}</span>}
          </div>
          {busy && <p className="muted" role="status">A long recording can take a couple of minutes.</p>}
          {problem && <p className="error" role="alert">{problem}</p>}
          <div ref={results}>
          {found && (found.items.length === 0 ? <p className="muted" role="status">{MOMENTS_TEXT.none}</p> : (
            <>
              <p className="muted">{MOMENTS_TEXT.opinion}</p>
              {found.saved === false && <p className="warn" role="status">{MOMENTS_TEXT.unsaved}</p>}
              <ol className="list" aria-label="Suggested moments">
                {found.items.map((m) => card(`${assetId}:${m.firstTokenId}:${m.lastTokenId}`, spanOf(m), m.title, m.hook, m.why))}
              </ol>
              {found.items.length > 1 && <div className="row"><button className="secondary" disabled={disabled || previewing} onClick={() => saveAll(found.items)}>Save all as clips</button></div>}
            </>
          ))}
          </div>
          <p className="muted">{MOMENTS_TEXT.keep}</p>
          <details>
            <summary>Pick your own</summary>
            <label className="field">Search the transcript
              <input type="search" value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
            </label>
            {start !== null && lines[start] && <p className="muted" role="status">Starts at {clock(lines[start]!.startMs)}. Now choose where it ends. <button className="secondary" onClick={() => setStart(null)}>Clear</button></p>}
            <ul className="list" aria-label="Matching lines">
              {hits.map(([l, i]) => (
                <li key={l.firstTokenId}>
                  <span><span className="muted">{clock(l.startMs)}</span> {l.text}</span>
                  {start === null
                    ? <button className="secondary" aria-label={`Start at ${clock(l.startMs)}`} onClick={() => setStart(i)}>Start here</button>
                    : <button className="secondary" aria-label={`End at ${clock(l.startMs)}`} disabled={i < start} onClick={() => { setOwn((o) => ({ ...o, [assetId]: [...(o[assetId] ?? []), { from: start, to: i }] })); setStart(null); setQuery(""); }}>End here</button>}
                </li>
              ))}
            </ul>
          </details>
          {(own[assetId]?.length ?? 0) > 0 && <ol className="list" aria-label="Your own moments">
            {own[assetId]!.map((s, n) => card(`${assetId}:own:${n}`, s, `Your moment ${n + 1}`, "", ""))}
          </ol>}
        </>
      )}
    </div>
  );
}
