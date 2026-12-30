"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "../../lib/supabase";
import { ApiError, api, clipWarning, explain, signInState } from "../../lib/api";
import { UploadStopped, uploadFile } from "../../lib/upload";
import { StorageUsed } from "../storage-used";
import { Editor, type DraftRequest, type PlayRequest } from "./editor";
import { DRAFT_TEXT, liveDraftDeps, prepareDraft, type DraftStage } from "../../lib/draft";
import { contentTypeFor, explainMusic, type MusicFile } from "../../lib/music";

interface Asset { id: string; filename: string; status: string; error: string | null; size_bytes: number; duration_ms: number | null; has_audio: boolean | null; width: number | null; height: number | null; kind: "video" | "audio"; warning?: string | null }
interface Job { asset_id: string; status: string; error: string | null }

export default function ProjectPage() {
  return <Suspense fallback={<main className="page"><p className="muted">Loading…</p></main>}><Inner /></Suspense>;
}

/** Failures that were not the file's fault (TRANSIENT_JOB_ERRORS on the server). */
const RETRYABLE = new Set(["ffmpeg_failed", "storage_failed", "output_failed", "timeout", "unavailable"]);

function Inner() {
  const id = useSearchParams().get("id") ?? "";
  const [name, setName] = useState<string | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [msg, setMsg] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [prepared, setPrepared] = useState<Record<string, number>>({}); // how far each clip being processed is
  const [sending, setSending] = useState<string | null>(null); // the file record this tab is uploading to
  const uploadStop = useRef<AbortController | null>(null);
  // Set when the last read did not work: what was already on screen stays, and it is read again.
  const [loadProblem, setLoadProblem] = useState<"" | "network" | "signed_out" | "gone">("");
  const [request, setRequest] = useState<PlayRequest | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const musicInput = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [transcribed, setTranscribed] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<Record<string, string[]>>({});
  const [main, setMain] = useState("en");
  const [other, setOther] = useState("sw");
  // The one-click draft (Session 15): which clip, and what it is waiting for.
  const [drafting, setDrafting] = useState<{ assetId: string; stage: DraftStage; percent?: number | undefined } | null>(null);
  const [draftReq, setDraftReq] = useState<DraftRequest | null>(null);
  const draftStop = useRef({ cancelled: false });
  // Videos that have words in the script (Session 18b: some may come from a pasted SRT, with no transcript).
  const [inScript, setInScript] = useState<string[]>([]);
  useEffect(() => () => { draftStop.current.cancelled = true; }, []);

  const load = useCallback(async () => {
    const sb = supabase();
    // Signed out, row-level security answers "no rows" rather than an error: that is not a missing project.
    const session = await signInState();
    if (session.state !== "in") { setLoadProblem(session.state === "out" ? "signed_out" : "network"); return; }
    const p = await sb.from("projects").select("name").eq("id", id).maybeSingle();
    // 22P02: the address does not hold an id at all, so there is nothing to try again.
    if (p.error) { setLoadProblem((p.error as { code?: string }).code === "22P02" ? "gone" : "network"); return; }
    // Deleted elsewhere: say so, but never take down an editor that may hold unsaved work.
    if (!p.data) { setLoadProblem("gone"); return; }
    setName(p.data.name as string);
    const a = await sb.from("assets").select("id,filename,status,error,size_bytes,duration_ms,has_audio,width,height,kind,warning").eq("project_id", id).order("created_at", { ascending: false });
    if (a.error) { setLoadProblem("network"); return; }
    const ids = ((a.data ?? []) as Asset[]).map((x) => x.id);
    const [j, t] = await Promise.all([
      sb.from("jobs").select("asset_id,status,error").eq("kind", "transcribe").in("asset_id", ids).order("created_at", { ascending: false }),
      sb.from("transcripts").select("asset_id,warnings").eq("project_id", id).order("created_at"),
    ]);
    if (!j.error) setJobs((j.data ?? []) as Job[]);
    if (!t.error) {
      const done = (t.data ?? []) as { asset_id: string; warnings: string[] | null }[];
      setTranscribed(done.map((x) => x.asset_id));
      setWarnings(Object.fromEntries(done.map((x) => [x.asset_id, x.warnings ?? []])));
    }
    setAssets((a.data ?? []) as Asset[]);
    setLoadProblem(j.error || t.error ? "network" : "");
    // Only a report: a clip whose number cannot be read just says "Preparing…".
    const busy = ((a.data ?? []) as Asset[]).filter((x) => x.status === "processing");
    const read = await Promise.all(busy.map(async (x) => {
      try { return [x.id, (await api<{ percent: number | null }>(`/api/assets/${x.id}/progress`)).percent] as const; }
      catch { return [x.id, null] as const; }
    }));
    setPrepared(Object.fromEntries(read.filter((r): r is readonly [string, number] => typeof r[1] === "number")));
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  // A read that failed is tried again, and at once when the connection or the tab comes back.
  useEffect(() => {
    if (!loadProblem) return;
    const again = () => void load();
    const t = setInterval(again, 5000);
    window.addEventListener("online", again);
    return () => { clearInterval(t); window.removeEventListener("online", again); };
  }, [loadProblem, load]);
  // Leaving now would stop the upload: ask first.
  const uploading = progress !== null;
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploading]);
  // Poll while anything is still being prepared.
  useEffect(() => {
    if (!assets.some((a) => ["uploading", "uploaded", "processing"].includes(a.status)) && !jobs.some((j) => ["queued", "running"].includes(j.status))) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [assets, jobs, load]);

  async function upload(f: File, music = false) {
    setMsg(""); setProgress(0);
    const stop = new AbortController();
    uploadStop.current = stop;
    try {
      await uploadFile(id, f, contentTypeFor(f), { onProgress: setProgress, onAsset: (a) => { setSending(a); void load(); }, signal: stop.signal });
      await load();
    } catch (e) {
      await load().catch(() => {});
      const c = e instanceof ApiError ? e.code : "network";
      const why = music ? explainMusic(c, explain) : explain(c);
      setMsg(c === "cancelled" ? "" : e instanceof UploadStopped ? `${why} What was sent is kept: choose the same file again to continue.` : why);
    } finally { setProgress(null); setSending(null); if (file.current) file.current.value = ""; if (musicInput.current) musicInput.current.value = ""; }
  }

  // One player for everything (Session 6): the clip's Play button asks the editor to play it.
  const play = (assetId: string) => setRequest((r) => ({ assetId, n: (r?.n ?? 0) + 1 }));

  async function transcribe(assetId: string, replace = false) {
    if (replace && !window.confirm("Transcribe this clip again with the languages chosen above? Languages you have not used on this clip cost money again, and the new transcript replaces the old one.")) return;
    setMsg("");
    try {
      await api(`/api/assets/${assetId}/transcribe`, { method: "POST", body: { mainLanguage: main || null, secondaryLanguages: other && other !== main ? [other] : [], ...(replace ? { replace: true } : {}) } });
      await load();
    } catch (e) { setMsg(explain(e instanceof ApiError ? e.code : "network")); }
  }

  async function remove(a: Asset) {
    if (!window.confirm(`Delete “${a.filename}”? Its file and transcript are removed for good.`)) return;
    setMsg("");
    // The one being sent from here: stopping the upload also removes it.
    if (a.id === sending) { uploadStop.current?.abort(); return; }
    try {
      await api(`/api/assets/${a.id}`, { method: "DELETE" });
      // The editor may still hold its words, or bring it back with Undo: start it again from what is saved.
      window.location.reload();
    } catch (e) { setMsg(explain(e instanceof ApiError ? e.code : "network")); }
  }
  async function retry(a: Asset) {
    setMsg("");
    try { await api(`/api/assets/${a.id}/retry`, { method: "POST" }); await load(); }
    catch (e) { setMsg(explain(e instanceof ApiError ? e.code : "network")); }
  }
  const retryButton = (a: Asset) => RETRYABLE.has(a.error ?? "") && <> <button className="secondary" aria-label={`Try ${a.filename} again`} onClick={() => void retry(a)}>Try again</button></>;
  // The link is made when it is asked for; storage sends it as an attachment, so the page stays where it is.
  async function download(a: Asset) {
    setMsg("");
    try {
      const { url } = await api<{ url: string }>(`/api/assets/${a.id}/original`);
      const link = document.createElement("a");
      link.href = url;
      link.download = a.filename;
      link.click();
    } catch (e) { setMsg(explain(e instanceof ApiError ? e.code : "network")); }
  }
  // Not one that is still arriving, nor one that was refused for its own fault (its file is gone).
  const downloadButton = (a: Asset) => a.status !== "uploading" && (a.status !== "failed" || RETRYABLE.has(a.error ?? ""))
    && <><button className="secondary" aria-label={`Download ${a.filename}`} onClick={() => void download(a)}>Download</button> </>;
  const deleteButton = (a: Asset) => <button className="secondary" aria-label={`Delete ${a.filename}`} onClick={() => void remove(a)}>Delete</button>;

  async function makeDraft(a: Asset) {
    if (drafting) return;
    setMsg("");
    draftStop.current = { cancelled: false };
    const stop = draftStop.current;
    setDrafting({ assetId: a.id, stage: "transcribing" });
    const r = await prepareDraft({ id: a.id, hasAudio: a.has_audio, width: a.width, height: a.height }, { mainLanguage: main || null, secondaryLanguages: other && other !== main ? [other] : [] }, liveDraftDeps, stop, (stage, percent) => setDrafting({ assetId: a.id, stage, percent }));
    if (stop.cancelled) return;
    if (!r.ok) { setMsg(r.text); setDrafting(null); return; }
    await load(); // the new transcript reaches the editor, which builds the draft once it is merged
    if (stop.cancelled) return;
    setDraftReq((q) => ({ assetId: a.id, n: (q?.n ?? 0) + 1, faces: r.faces, note: r.note }));
    setDrafting(null);
  }

  function transcriptControl(a: Asset) {
    const job = jobs.find((j) => j.asset_id === a.id); // newest first
    const busy = job && (job.status === "queued" || job.status === "running");
    if (transcribed.includes(a.id)) {
      if (busy) return <span className="muted">Transcribing…</span>;
      return (
        <>
          <span className="muted">Transcribed{(warnings[a.id] ?? []).map((w) => <span key={w} className="warn"> · Check: {w}</span>)}</span>
          {job?.status === "failed" && <span className="error">{explain(job.error ?? "")} The earlier transcript is kept.</span>}
          {/* Words already in the script are a copy: they are removed there first, so no edit is lost by surprise. */}
          <button className="secondary" disabled={inScript.includes(a.id) || drafting?.assetId === a.id} aria-label={`Transcribe ${a.filename} again`}
            title={inScript.includes(a.id) ? "To use other languages, first remove this video's script (Script tab)." : "Transcribe again with the languages chosen above"}
            onClick={() => void transcribe(a.id, true)}>Transcribe again</button>
        </>
      );
    }
    if (a.has_audio === false) return <span className="muted">No sound</span>;
    if (inScript.includes(a.id)) return <span className="muted">Script from SRT</span>;
    if (busy) return <span className="muted">Transcribing…</span>;
    return (
      <>
        {job?.status === "failed" && <span className="error">{explain(job.error ?? "")} </span>}
        <button className="secondary" onClick={() => void transcribe(a.id)}>Transcribe</button>
      </>
    );
  }

  const waiting = (a: Asset) => a.status !== "uploading" ? `Preparing…${a.status === "processing" && prepared[a.id] !== undefined ? ` ${prepared[a.id]}%` : ""}` : a.id === sending ? "Uploading…" : "Upload not finished. If it stopped, choose the same file again to continue.";
  const problem = loadProblem && (
    <p className="error" role="alert">
      {loadProblem === "signed_out" ? <>You are signed out. <a href="/" target="_blank" rel="noopener">Sign in in a new tab</a>, then come back here.</>
        : loadProblem === "gone" ? "This project was not found. It may have been deleted." : "The project could not be loaded. Trying again…"}
    </p>
  );
  // Rows from before the migration have no kind: they are clips.
  const clips = assets.filter((a) => a.kind !== "audio");
  const videos = clips.map((a) => ({ id: a.id, filename: a.filename, status: a.status, durationMs: a.duration_ms, width: a.width, height: a.height }));
  const musicAssets = assets.filter((a) => a.kind === "audio");
  const musicFiles: MusicFile[] = musicAssets.map((a) => ({ id: a.id, filename: a.filename, status: a.status, durationMs: a.duration_ms }));
  const durations = Object.fromEntries(clips.map((a) => [a.id, a.duration_ms]));
  const pasteTargets = clips.filter((a) => a.status === "ready" && !!a.duration_ms && !transcribed.includes(a.id) && drafting?.assetId !== a.id
    && !jobs.some((j) => j.asset_id === a.id && (j.status === "queued" || j.status === "running")))
    .map((a) => ({ id: a.id, filename: a.filename, durationMs: a.duration_ms! }));
  // A pasted script has estimated times: a draft would transcribe (and pay) for words the script would then ignore.
  const pasted = (id: string) => inScript.includes(id) && !transcribed.includes(id);
  if (!id) return <main className="page"><p>Missing project. <a href="/">Back</a></p></main>;
  // The upload and the clip list: the Media tab of the editor (Session 12b).
  const media = (
    <>
      <h2>Media</h2>
      <div className="row">
        <input ref={file} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" disabled={progress !== null}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} aria-label="Choose a clip" />
      </div>
      {progress !== null && <p><progress value={progress} max={1} /> {Math.round(progress * 100)}% <button className="secondary" onClick={() => uploadStop.current?.abort()}>Cancel upload</button></p>}
      {msg && <p className="error" role="alert">{msg}</p>}
      {problem}
      <StorageUsed refresh={assets.map((a) => `${a.id}:${a.status}`).join()} />
      <h2>Music</h2>
      <p className="muted">Sound effects of your own (10 seconds or less) are uploaded here too.</p>
      <div className="row">
        <input ref={musicInput} type="file" accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,.mp3,.m4a,.wav,.ogg" disabled={progress !== null}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f, true); }} aria-label="Choose a music file" />
      </div>
      <ul className="list" aria-label="Music files">
        {musicAssets.map((a) => (
          <li key={a.id}>
            <span>{a.filename}</span>
            <span>{a.status === "ready" ? <span className="muted">Ready. Choose it under Music in the inspector.</span>
              : a.status === "failed" ? <><span className="error">{explainMusic(a.error ?? "", explain)}</span>{retryButton(a)}</>
              : <span className="muted">{waiting(a)}</span>} {downloadButton(a)}{deleteButton(a)}</span>
          </li>
        ))}
      </ul>
      {musicAssets.length === 0 && <p className="muted">No music yet. Add an MP3, M4A, WAV or OGG file (at most 50 MB, 10 minutes). Use music you have the right to use.</p>}
      <h2>Clips</h2>
      <div className="row">
        <label>Main language <Language value={main} onChange={setMain} /></label>
        <label>Also spoken <Language value={other} onChange={setOther} /></label>
      </div>
      <ul className="list">
        {clips.map((a) => (
          <li key={a.id}>
            <span>{a.filename}{a.status === "ready" && a.warning && <span className="error"> {clipWarning(a.warning)}</span>}</span>
            <span>
              {a.status === "ready" ? <span className="row">{transcriptControl(a)}
                {drafting?.assetId === a.id ? <span className="muted" role="status">{drafting.stage === "transcribing" ? "Draft: transcribing…" : `Draft: looking for faces…${drafting.percent === undefined ? "" : ` ${drafting.percent}%`}`}</span>
                  : <button disabled={!!drafting || a.has_audio === false || pasted(a.id)} title={pasted(a.id) ? "This clip's script came from an SRT. A draft needs a transcription." : a.has_audio === false ? DRAFT_TEXT.noSound : "Transcribes the clip (this costs money for each minute of speech), cuts fillers and long pauses, frames the main face and suggests an opening line. Nothing is final."} onClick={() => void makeDraft(a)}>Make a draft</button>}
                <button onClick={() => play(a.id)}>Play</button></span>
                : a.status === "failed" ? <><span className="error">{explain(a.error ?? "")}</span>{retryButton(a)}</>
                : <span className="muted">{waiting(a)}</span>}
              {" "}{downloadButton(a)}{deleteButton(a)}
            </span>
          </li>
        ))}
      </ul>
      {clips.length === 0 && <p className="muted">No clips yet. Choose a phone clip above.</p>}
    </>
  );
  if (!name) return <main className="page"><p><a href="/">← Projects</a></p><h1>Project</h1>{msg && <p className="error" role="alert">{msg}</p>}{problem || <p className="muted">Loading…</p>}</main>;
  return <Editor key={id} projectId={id} name={name} media={media} transcribed={transcribed} durations={durations} request={request} music={musicFiles} videos={videos} draft={draftReq} pasteTargets={pasteTargets} onScript={setInScript} />;
}

function Language({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="en">English</option><option value="sw">Swahili</option><option value="">Not set</option>
    </select>
  );
}
