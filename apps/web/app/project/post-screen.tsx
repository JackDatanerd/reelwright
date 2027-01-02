"use client";
import type { BrollFile } from "../../lib/broll";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PLATFORM_TEXT, POST_PLATFORMS, PUBLISH_LIMITS, EDIT_TOO_BIG, brandedStyle, coverAt, coverTime, endCardMs, createTimeMap, parseHashtags, platformText, setPublish, summarize, type Check, type PostPlatform, type Project, type PublishChange, type PublishCover, type Ratio } from "@reelwright/core";
import { fontFileFor, coveredRects, resolveTemplate, styleForRatio, zoneById } from "@reelwright/templates";
import { formatBytes } from "../../lib/exports";
import { APPS, canShareVideo, drawCoverTitle, exportIsStale, fetchVideo, postChecks, postProjectChecks, type FinishedExport } from "../../lib/publish";
import { ExportPanel, type ExportMeasured } from "./export-panel";
import { ResultsPanel } from "./results-panel";

export interface PostScreenProps {
  /** The project's B-roll videos, for their lengths. */
  videos?: readonly BrollFile[];
  projectId: string;
  project: Project;
  ready: boolean;
  whyNot: string;
  savedVersion: () => number | null;
  keyNow: (ratio?: Ratio) => string;
  /** Goes up when a caption font becomes ready. */
  fontEpoch: number;
  onMeasured: (m: ExportMeasured) => void;
  /** Goes up when an edit is refused because the project is too big to save. */
  refused?: number;
  /** Save the post details as one undo step. */
  onChange: (change: PublishChange) => void;
  onClose: () => void;
}

const MARK: Record<Check["status"], string> = { pass: "✓", fail: "✗", unknown: "?" };
const SAID: Record<Check["status"], string> = { pass: "Passes", fail: "Fails", unknown: "Not measured" };
const at = (ms: number) => `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, "0")}`;

/** Session 26 and 26b: get a finished video, a cover and the post text ready, and post them yourself. Nothing is posted from here. */
export function PostScreen({ videos = [], projectId, project, ready, whyNot, savedVersion, keyNow, fontEpoch, refused = 0, onMeasured, onChange, onClose }: PostScreenProps) {
  const [refusedBefore] = useState(refused); // only what is refused while this screen is up
  // Which app the checks and the words are for. A view: it is not saved, and the video is the same for all three.
  const [platform, setPlatform] = useState<PostPlatform>("tiktok");
  const to = APPS[platform];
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
  const fromProject = useMemo(() => postProjectChecks(project, platform), [project, platform, fontEpoch]);
  const checks = postChecks({ platform, fromProject, publish: typed, video: state, loudness: done?.loudness ?? null });
  const counted = summarize(checks);

  // ---- cover ---------------------------------------------------------------------------------------------------
  // The player is opened so that the canvas may read it; if storage does not allow that, it is opened again plainly.
  const video = useRef<HTMLVideoElement>(null);
  const picture = useRef<HTMLCanvasElement>(null);
  // Where the player is in this video. Its links are replaced before they expire, which loads the player afresh.
  const place = useRef({ of: "", seconds: 0 });
  const [frameAt, setFrameAt] = useState<number | null>(null); // the second the canvas holds
  const [coverProblem, setCoverProblem] = useState("");
  const url = done?.videoUrl ?? "";
  // Remembered by address, so a new video is tried as readable again with no reset that could undo a failure.
  const [unreadable, setUnreadable] = useState("");
  const readable = unreadable !== url;
  // Opened plainly, it either plays (so reading it was what was refused) or does not (so the address is the trouble).
  const [plain, setPlain] = useState({ url: "", plays: false });
  const answered = plain.url === url ? plain.plays : null;
  useEffect(() => { setFrameAt(null); setCoverProblem(""); }, [url]);
  const cover: PublishCover | undefined = project.publish?.cover;
  const coverMs = cover && state === "current" ? coverTime(tm, cover, endCardMs(project)) : null;
  const titleFont = resolveTemplate(brandedStyle(project, styleForRatio(project.captionStyle, "9:16"))).font;
  const family = fontFileFor(titleFont.family, titleFont.weight); // the name the canvas knows it by

  // The cover's frame is read from a second, hidden copy of the finished video, so scrubbing the player does not move it.
  const source = useRef<HTMLVideoElement>(null);
  const [loaded, setLoaded] = useState(0);
  const paint = useCallback(() => {
    const v = source.current, c = picture.current;
    if (!v || !c || v.readyState < 2 || coverMs === null) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, c.width, c.height);
    if (coverTitle && title.trim()) drawCoverTitle(ctx, title, family.family, family.weight, project.brand?.colors);
    setFrameAt(v.currentTime);
  }, [coverMs, coverTitle, title, family.family, family.weight, project.brand?.colors]);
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
    const next = coverAt(tm, Math.round(v.currentTime * 1000), endCardMs(project));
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
  const { body, leftOut } = platformText(platform, typed);
  useEffect(() => setCopied(""), [platform, title, body]);
  const copy = async (words: string, said: string) => {
    save();
    try { await navigator.clipboard.writeText(words); setCopied(said); }
    catch { setCopied("The browser would not copy. Select the text above and copy it yourself."); }
  };
  const [shareable] = useState(canShareVideo);
  // Two steps: fetching a video takes longer than the browser lets one press open the share sheet.
  const [file, setFile] = useState<{ of: string; file: File } | null>(null);
  const [sending, setSending] = useState<"" | "fetching">("");
  const [shareProblem, setShareProblem] = useState("");
  const [percent, setPercent] = useState<number | null>(null);
  const ready2 = file && done && file.of === done.exportId ? file.file : null;
  const fetching = useRef<AbortController | null>(null);
  // Leaving the screen, or a newer video, stops the one being fetched.
  useEffect(() => () => { fetching.current?.abort(); fetching.current = null; setSending(""); }, [done?.exportId]);
  const prepare = async () => {
    if (!done) return;
    const stop = new AbortController();
    fetching.current = stop;
    setSending("fetching"); setShareProblem(""); setPercent(null);
    try {
      const blob = await fetchVideo(done.videoUrl, { signal: stop.signal, expectedBytes: done.videoBytes, onProgress: (f) => { if (!stop.signal.aborted) setPercent(Math.floor(f * 100)); } });
      if (!stop.signal.aborted) setFile({ of: done.exportId, file: new File([blob], "reelwright.mp4", { type: "video/mp4" }) });
    } catch { if (!stop.signal.aborted) setShareProblem("The video could not be fetched. Use Download instead; if the link is old, press Refresh links."); }
    // A newer fetch, or a stop, has its own say.
    if (fetching.current === stop) { fetching.current = null; setSending(""); }
  };
  const stopFetching = () => { fetching.current?.abort(); fetching.current = null; setSending(""); };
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
    <div className="hooklab post" role="dialog" aria-modal="true" aria-label="Export for posting" ref={root} onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
      <header className="hooklab-head">
        <div>
          <h1>Export for posting</h1>
          <p className="muted">Reelwright makes the video, the cover and the post text. You post them in {to.app} yourself; nothing is sent from here to your account.</p>
        </div>
        <button className="secondary" ref={back} onClick={close}>Back to the editor</button>
      </header>

      <div className="zones post-to" role="group" aria-label="Post to">
        <span className="muted">Post to</span>
        {POST_PLATFORMS.map((p) => (
          <button key={p} className="secondary" aria-pressed={platform === p} onClick={() => setPlatform(p)}>{APPS[p].tab}</button>
        ))}
        <span className="muted">All three take the same video.</span>
      </div>

      <div className="hook-grid">
        <section className="hook-card" aria-label="Video">
          <h2>1. Video</h2>
          <ExportPanel ratio="9:16" clip={project.saved?.open} key={project.saved?.open ?? "whole"} projectId={projectId} ready={ready} whyNot={whyNot} savedVersion={savedVersion} keyNow={keyNow} onMeasured={onMeasured} onDone={setDone} />
          {done && (
            <video key={`${done.exportId} ${readable}`} ref={video} className="post-video" controls playsInline preload="metadata" src={done.videoUrl}
              {...(readable ? { crossOrigin: "anonymous" as const } : {})} onError={() => (readable ? setUnreadable(url) : setPlain({ url, plays: false }))}
              onTimeUpdate={(e) => { const v = e.currentTarget; if (v.readyState >= 1) place.current = { of: done.exportId, seconds: v.currentTime }; }}
              onLoadedMetadata={(e) => {
                if (place.current.of === done.exportId) e.currentTarget.currentTime = place.current.seconds;
                if (!readable) setPlain({ url, plays: true });
              }} aria-label="Finished video" />
          )}
          {done?.durationMs != null && <p className="muted">{at(done.durationMs)}{done.videoBytes != null ? ` · ${formatBytes(done.videoBytes)}` : ""} · 1080 × 1920 MP4</p>}
          {shareable && done && (
            <div className="row">
              {ready2
                ? <button onClick={() => void send()}>Send to another app</button>
                : <button className="secondary" disabled={sending !== ""} onClick={() => void prepare()}>{sending ? `Getting the video…${percent === null ? "" : ` ${percent}%`}` : "Get the video ready to send"}</button>}
              {sending !== "" && <button className="secondary" onClick={stopFetching}>Cancel</button>}
              <span className="muted">Opens your device’s share sheet. Choose {to.app} if it is listed.</span>
            </div>
          )}
          {shareProblem && <p className="error" role="alert">{shareProblem}</p>}
        </section>

        <section className="hook-card" aria-label="Cover">
          <h2>2. Cover</h2>
          {!done && <p className="muted">Export the video first. The cover is a frame of the finished video.</p>}
          {done && !readable && answered === null && <p className="muted">Checking the video…</p>}
          {done && !readable && answered === false && <p className="warn">The video could not be loaded, so a cover cannot be made yet. Its link may have expired: press Refresh links, or check your connection.</p>}
          {done && !readable && answered === true && <p className="warn">This browser was not allowed to read the video’s pictures (the storage CORS setting), so a cover cannot be made here. In {to.app} you can still choose a cover.</p>}
          {done && readable && <>
            {state === "stale" && <p className="warn">Export again before choosing a cover: this video is older than your project.</p>}
            <button className="secondary" disabled={state !== "current"} onClick={useThisFrame}>Use the frame the video is paused on</button>
            <video ref={source} src={done.videoUrl} crossOrigin="anonymous" muted playsInline preload="auto" hidden data-testid="cover-source"
              onLoadedData={() => setLoaded((n) => n + 1)} onSeeked={paint} />
            {cover && state === "current" && coverMs === null && <p className="warn">The moment you chose has been cut. Choose another frame.</p>}
            <div className="post-cover" hidden={coverMs === null}>
              <canvas ref={picture} width={1080} height={1920} data-testid="cover-canvas" data-frame={frameAt === null ? "" : frameAt.toFixed(3)} aria-label="Cover picture" role="img" />
              {grid && to.gridCrop && coveredRects(grid).map((r, i) => <div key={i} className="post-crop" aria-hidden="true" style={{ top: `${r.y * 100}%`, height: `${r.h * 100}%` }} />)}
            </div>
            <label className="check"><input type="checkbox" checked={coverTitle} onChange={(e) => onChange({ ...typed, coverTitle: e.currentTarget.checked ? true : undefined })} /> Write the title on the cover</label>
            {coverMs !== null && <>
              <p className="muted">Frame at {at(coverMs)}. {to.coverNote}</p>
              <button disabled={frameAt === null} onClick={download}>Download cover (JPG)</button>
            </>}
            {coverProblem && <p className="error" role="alert">{coverProblem}</p>}
          </>}
        </section>

        <section className="hook-card" aria-label="Post text">
          <h2>3. Post text</h2>
          <div className="field"><label htmlFor="post-title">Title</label>
            <input id="post-title" type="text" value={title} maxLength={PUBLISH_LIMITS.titleChars} onChange={(e) => setTitle(e.currentTarget.value)} onBlur={save} aria-describedby="post-title-note" />
            <span id="post-title-note" className={platform === "shorts" && title.trim().length > PLATFORM_TEXT.shorts.titleChars ? "warn" : "muted"}>
              {platform === "shorts" ? `${title.trim().length} of ${PLATFORM_TEXT.shorts.titleChars} characters. Also used on the cover if you tick it.` : "Only used on the cover."}
            </span></div>
          <div className="field"><label htmlFor="post-caption">{platform === "shorts" ? "Description" : "Caption"}</label>
            <textarea id="post-caption" rows={6} value={caption} maxLength={PUBLISH_LIMITS.postChars} onChange={(e) => setCaption(e.currentTarget.value)} onBlur={save} /></div>
          <div className="field"><label htmlFor="post-tags">Hashtags</label>
            <input id="post-tags" type="text" value={tags} onChange={(e) => setTags(e.currentTarget.value)} onBlur={save} placeholder="#one #two" /></div>
          {leftOut.length > 0 && <p className="warn" data-testid="left-out">{to.app} takes {PLATFORM_TEXT[platform].hashtags} hashtags, so the copy leaves out {leftOut.map((t) => `#${t}`).join(" ")}.</p>}
          {platform === "shorts" ? (
            <div className="row">
              <button disabled={!title.trim()} onClick={() => void copy(title.trim(), "Title copied.")}>Copy title</button>
              <button disabled={!body} onClick={() => void copy(body, "Description copied.")}>Copy description and hashtags</button>
            </div>
          ) : <>
            <p className={body.length > PLATFORM_TEXT[platform].postChars ? "warn" : "muted"} data-testid="post-count">{body.length} of {PLATFORM_TEXT[platform].postChars} characters</p>
            <button disabled={!body} onClick={() => void copy(body, "Copied.")}>Copy caption and hashtags</button>
          </>}
          {copied && <p className="muted" role="status">{copied}</p>}
        </section>

        {refused > refusedBefore && <p className="error" role="alert">{EDIT_TOO_BIG}</p>}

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
          <p className="muted">These are reminders, not rules: you can post whatever they say. To post on a set day, use {to.app}’s own scheduling if your account has it.</p>
        </section>

        <ResultsPanel videos={videos} projectId={projectId} project={project} platform={platform} newExport={done?.exportId ?? ""} />
      </div>
    </div>
  );
}
