"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PUBLISH_LIMITS, coverAt, coverTime, createTimeMap, parseHashtags, postText, setPublish, summarize, type Check, type Project, type PublishChange, type PublishCover } from "@reelwright/core";
import { coveredRects, resolveTemplate, styleForRatio, zoneById } from "@reelwright/templates";
import { formatBytes } from "../../lib/exports";
import { canShareVideo, drawCoverTitle, exportIsStale, tiktokChecks, tiktokProjectChecks, type FinishedExport } from "../../lib/publish";
import { ExportPanel, type ExportMeasured } from "./export-panel";

export interface TikTokScreenProps {
  projectId: string;
  project: Project;
  ready: boolean;
  whyNot: string;
  savedVersion: () => number | null;
  keyNow: () => string;
  /** Goes up when a caption font becomes ready. */
  fontEpoch: number;
  onMeasured: (m: ExportMeasured) => void;
  /** Save the post details as one undo step. */
  onChange: (change: PublishChange) => void;
  onClose: () => void;
}

const MARK: Record<Check["status"], string> = { pass: "✓", fail: "✗", unknown: "?" };
const SAID: Record<Check["status"], string> = { pass: "Passes", fail: "Fails", unknown: "Not measured" };
const at = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, "0")}`;

/** Session 26: get a finished video, a cover and the post text ready, and hand them to TikTok yourself. Nothing is posted from here. */
export function TikTokScreen({ projectId, project, ready, whyNot, savedVersion, keyNow, fontEpoch, onMeasured, onChange, onClose }: TikTokScreenProps) {
  const [title, setTitle] = useState(project.publish?.title ?? "");
  const [caption, setCaption] = useState(project.publish?.caption ?? "");
  const [tags, setTags] = useState((project.publish?.hashtags ?? []).map((t) => `#${t}`).join(" "));
  const coverTitle = project.publish?.coverTitle === true;
  const typed = useMemo(() => ({ title, caption, hashtags: parseHashtags(tags) }), [title, caption, tags]);
  const save = () => onChange(typed);

  // Leaving the tab with words still in a box: ask first.
  const unsaved = setPublish(project, typed) !== project;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const [done, setDone] = useState<FinishedExport | null>(null);
  const state: "none" | "current" | "stale" = !done ? "none" : exportIsStale(done, keyNow, savedVersion()) ? "stale" : "current";
  const tm = useMemo(() => createTimeMap(project), [project]);
  // Laying captions out needs the font, so it is done again when one arrives.
  const fromProject = useMemo(() => tiktokProjectChecks(project), [project, fontEpoch]);
  const checks = tiktokChecks({ fromProject, publish: typed, video: state, loudness: done?.loudness ?? null });
  const counted = summarize(checks);

  // ---- cover ---------------------------------------------------------------------------------------------------
  // The player is opened so that the canvas may read it; if storage does not allow that, it is opened again plainly.
  const video = useRef<HTMLVideoElement>(null);
  const picture = useRef<HTMLCanvasElement>(null);
  const [readable, setReadable] = useState(true);
  const [frameAt, setFrameAt] = useState<number | null>(null); // the second the canvas holds
  const [coverProblem, setCoverProblem] = useState("");
  const url = done?.videoUrl ?? "";
  useEffect(() => { setReadable(true); setFrameAt(null); setCoverProblem(""); }, [url]);
  const cover: PublishCover | undefined = project.publish?.cover;
  const coverMs = cover && state === "current" ? coverTime(tm, cover) : null;
  const family = resolveTemplate(styleForRatio(project.captionStyle, "9:16")).font;

  // The cover's frame is read from a second, hidden copy of the finished video, so scrubbing the player does not move it.
  const source = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(0);
  const paint = useCallback(() => {
    const v = source.current, c = picture.current;
    if (!v || !c || v.readyState < 2 || coverMs === null) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, c.width, c.height);
    if (coverTitle && title.trim()) drawCoverTitle(ctx, title, family.family, family.weight);
    setFrameAt(v.currentTime);
  }, [coverMs, coverTitle, title, family.family, family.weight]);
  useEffect(() => {
    const v = source.current;
    if (!v || coverMs === null || v.readyState < 1) return;
    // Half a frame in, so the seek lands on this frame and not the one before it.
    const t = coverMs / 1000 + 1 / 60;
    if (Math.abs(v.currentTime - t) > 0.005) { setFrameAt(null); v.currentTime = t; }
    else paint();
  }, [coverMs, loaded, paint, fontEpoch]);

  const useThisFrame = () => {
    const v = video.current;
    if (!v) return;
    const next = coverAt(tm, Math.round(v.currentTime * 1000));
    if (next) onChange({ ...typed, cover: next });
  };
  const download = () => {
    picture.current?.toBlob((blob) => {
      if (!blob) { setCoverProblem("This browser could not make the picture."); return; }
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href; a.download = "reelwright-cover.jpg"; a.click();
      setTimeout(() => URL.revokeObjectURL(href), 10_000);
    }, "image/jpeg", 0.92);
  };
  const grid = zoneById("grid");

  // ---- copy and send -------------------------------------------------------------------------------------------
  const [copied, setCopied] = useState("");
  const text = postText(typed);
  useEffect(() => setCopied(""), [text]);
  const copy = async () => {
    save();
    try { await navigator.clipboard.writeText(text); setCopied("Copied."); }
    catch { setCopied("The browser would not copy. Select the text above and copy it yourself."); }
  };
  const [shareable] = useState(canShareVideo);
  // Two steps: fetching a video takes longer than the browser lets one press open the share sheet.
  const [file, setFile] = useState<{ of: string; file: File } | null>(null);
  const [sending, setSending] = useState<"" | "fetching">("");
  const [shareProblem, setShareProblem] = useState("");
  const ready2 = file && done && file.of === done.exportId ? file.file : null;
  const prepare = async () => {
    if (!done) return;
    setSending("fetching"); setShareProblem("");
    try {
      const r = await fetch(done.videoUrl);
      if (!r.ok) throw new Error("bad");
      setFile({ of: done.exportId, file: new File([await r.blob()], "reelwright-tiktok.mp4", { type: "video/mp4" }) });
    } catch { setShareProblem("The video could not be fetched. Use Download instead; if the link is old, press Refresh links."); }
    setSending("");
  };
  const send = async () => {
    if (!ready2) return;
    setShareProblem("");
    try { await navigator.share({ files: [ready2] }); }
    catch (e) { if ((e as Error).name !== "AbortError") setShareProblem("The browser would not send the video. Use Download instead."); }
  };

  // ---- the dialog ----------------------------------------------------------------------------------------------
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const behind = [...(root.current?.parentElement?.children ?? [])].filter((el) => el !== root.current);
    for (const el of behind) el.setAttribute("inert", "");
    back.current?.focus();
    return () => { for (const el of behind) el.removeAttribute("inert"); };
  }, []);
  const close = () => { save(); onClose(); };

  return (
    <div className="hooklab tiktok" role="dialog" aria-modal="true" aria-label="Export for TikTok" ref={root} onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
      <header className="hooklab-head">
        <div>
          <h1>Export for TikTok</h1>
          <p className="muted">Reelwright makes the video, the cover and the post text. You post them in TikTok yourself; nothing is sent from here to your account.</p>
        </div>
        <button className="secondary" ref={back} onClick={close}>Back to the editor</button>
      </header>

      <div className="hook-grid">
        <section className="hook-card" aria-label="Video">
          <h2>1. Video</h2>
          <ExportPanel ratio="9:16" projectId={projectId} ready={ready} whyNot={whyNot} savedVersion={savedVersion} keyNow={keyNow} onMeasured={onMeasured} onDone={setDone} />
          {done && (
            <video key={`${done.videoUrl} ${readable}`} ref={video} className="tiktok-video" controls playsInline preload="metadata" src={done.videoUrl}
              {...(readable ? { crossOrigin: "anonymous" as const } : {})} onError={() => readable && setReadable(false)} aria-label="Finished video" />
          )}
          {done?.durationMs != null && <p className="muted">{at(done.durationMs)}{done.videoBytes != null ? ` · ${formatBytes(done.videoBytes)}` : ""} · 1080 × 1920 MP4</p>}
          {shareable && done && (
            <div className="row">
              {ready2
                ? <button onClick={() => void send()}>Send to another app</button>
                : <button className="secondary" disabled={sending !== ""} onClick={() => void prepare()}>{sending ? "Getting the video…" : "Get the video ready to send"}</button>}
              <span className="muted">Opens your device’s share sheet. Choose TikTok if it is listed.</span>
            </div>
          )}
          {shareProblem && <p className="error" role="alert">{shareProblem}</p>}
        </section>

        <section className="hook-card" aria-label="Cover">
          <h2>2. Cover</h2>
          {!done && <p className="muted">Export the video first. The cover is a frame of the finished video.</p>}
          {done && !readable && <p className="warn">This browser was not allowed to read the video’s pictures (the storage CORS setting), so a cover cannot be made here. In TikTok you can still choose a cover.</p>}
          {done && readable && <>
            {state === "stale" && <p className="warn">Export again before choosing a cover: this video is older than your project.</p>}
            <button className="secondary" disabled={state !== "current"} onClick={useThisFrame}>Use the frame the video is paused on</button>
            <video ref={source} src={done.videoUrl} crossOrigin="anonymous" muted playsInline preload="auto" hidden data-testid="cover-source"
              onLoadedData={() => setLoaded((n) => n + 1)} onSeeked={paint} />
            {cover && state === "current" && coverMs === null && <p className="warn">The moment you chose has been cut. Choose another frame.</p>}
            <div className="tiktok-cover" hidden={coverMs === null}>
              <canvas ref={picture} width={1080} height={1920} data-testid="cover-canvas" data-frame={frameAt === null ? "" : frameAt.toFixed(3)} aria-label="Cover picture" role="img" />
              {grid && coveredRects(grid).map((r, i) => <div key={i} className="tiktok-crop" aria-hidden="true" style={{ top: `${r.y * 100}%`, height: `${r.h * 100}%` }} />)}
            </div>
            <label className="check"><input type="checkbox" checked={coverTitle} onChange={(e) => onChange({ ...typed, coverTitle: e.currentTarget.checked ? true : undefined })} /> Write the title on the cover</label>
            <div className="field"><label htmlFor="tt-title">Title</label>
              <input id="tt-title" type="text" value={title} maxLength={PUBLISH_LIMITS.titleChars} onChange={(e) => setTitle(e.currentTarget.value)} onBlur={save} /></div>
            {coverMs !== null && <>
              <p className="muted">Frame at {at(coverMs)}. The shaded parts are usually cut off in a profile grid. TikTok may not accept a separate picture: then pick the same moment there.</p>
              <button disabled={frameAt === null} onClick={download}>Download cover (JPG)</button>
            </>}
            {coverProblem && <p className="error" role="alert">{coverProblem}</p>}
          </>}
        </section>

        <section className="hook-card" aria-label="Post text">
          <h2>3. Post text</h2>
          <div className="field"><label htmlFor="tt-caption">Caption</label>
            <textarea id="tt-caption" rows={6} value={caption} maxLength={PUBLISH_LIMITS.postChars} onChange={(e) => setCaption(e.currentTarget.value)} onBlur={save} /></div>
          <div className="field"><label htmlFor="tt-tags">Hashtags</label>
            <input id="tt-tags" type="text" value={tags} onChange={(e) => setTags(e.currentTarget.value)} onBlur={save} placeholder="#one #two" /></div>
          <p className={text.length > PUBLISH_LIMITS.postChars ? "warn" : "muted"} data-testid="post-count">{text.length} of {PUBLISH_LIMITS.postChars} characters</p>
          <button disabled={!text} onClick={() => void copy()}>Copy caption and hashtags</button>
          {copied && <p className="muted" role="status">{copied}</p>}
        </section>

        <section className="hook-card" aria-label="Before you post">
          <h2>4. Before you post</h2>
          <p className="hook-count"><strong>{counted.pass} of {counted.total}</strong> checks pass{counted.unknown ? `, ${counted.unknown} not measured` : ""}</p>
          <ul className="checks hook-checks">
            {checks.map((c) => (
              <li key={c.id} data-check={c.id} data-status={c.status}>
                <span aria-hidden="true" className={c.status === "fail" ? "warn" : c.status === "unknown" ? "muted" : ""}>{MARK[c.status]}</span>
                <span><span className="sr-only">{SAID[c.status]}: </span>{c.label} <span className="muted">{c.detail}</span></span>
              </li>
            ))}
          </ul>
          <p className="muted">These are reminders, not rules: you can post whatever they say. To post on a set day, use TikTok’s own scheduling if your account has it.</p>
        </section>
      </div>
    </div>
  );
}
