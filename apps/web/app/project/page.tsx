"use client";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "../../lib/supabase";
import { ApiError, api, explain, putFile } from "../../lib/api";
import { Editor, type DraftRequest, type PlayRequest } from "./editor";
import { DRAFT_TEXT, liveDraftDeps, prepareDraft, type DraftStage } from "../../lib/draft";
import { contentTypeFor, explainMusic, type MusicFile } from "../../lib/music";

interface Asset { id: string; filename: string; status: string; error: string | null; size_bytes: number; duration_ms: number | null; has_audio: boolean | null; width: number | null; height: number | null; kind: "video" | "audio" }
interface Job { asset_id: string; status: string; error: string | null }

export default function ProjectPage() {
  return <Suspense fallback={<main className="page"><p className="muted">Loading…</p></main>}><Inner /></Suspense>;
}

/** Failures that were not the file's fault (TRANSIENT_JOB_ERRORS on the server). */
const RETRYABLE = new Set(["ffmpeg_failed", "storage_failed", "output_failed", "timeout"]);

/** Repeats a call that did not get through (no connection, or the server failed). */
async function retrying<T>(call: () => Promise<T>, tries = 3): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (e) {
      if (n >= tries || (e instanceof ApiError && e.status < 500)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * n));
    }
  }
}

function Inner() {
  const id = useSearchParams().get("id") ?? "";
  const [name, setName] = useState<string | null>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [msg, setMsg] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [request, setRequest] = useState<PlayRequest | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const musicInput = useRef<HTMLInputElement>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [transcribed, setTranscribed] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<Record<string, string[]>>({});
  const [main, setMain] = useState("en");
  const [other, setOther] = useState("sw");
  // The one-click draft (Session 15): which clip, and what it is waiting for.
  const [drafting, setDrafting] = useState<{ assetId: string; stage: DraftStage } | null>(null);
  const [draftReq, setDraftReq] = useState<DraftRequest | null>(null);
  const draftStop = useRef({ cancelled: false });
  // Videos that have words in the script (Session 18b: some may come from a pasted SRT, with no transcript).
  const [inScript, setInScript] = useState<string[]>([]);
  useEffect(() => () => { draftStop.current.cancelled = true; }, []);

  const load = useCallback(async () => {
    const sb = supabase();
    const p = await sb.from("projects").select("name").eq("id", id).maybeSingle();
    if (!p.data) { setName(null); setMsg("Project not found."); return; }
    setName(p.data.name as string);
    const a = await sb.from("assets").select("id,filename,status,error,size_bytes,duration_ms,has_audio,width,height,kind").eq("project_id", id).order("created_at", { ascending: false });
    const ids = ((a.data ?? []) as Asset[]).map((x) => x.id);
    const [j, t] = await Promise.all([
      sb.from("jobs").select("asset_id,status,error").eq("kind", "transcribe").in("asset_id", ids).order("created_at", { ascending: false }),
      sb.from("transcripts").select("asset_id,warnings").eq("project_id", id).order("created_at"),
    ]);
    setJobs((j.data ?? []) as Job[]);
    const done = (t.data ?? []) as { asset_id: string; warnings: string[] | null }[];
    setTranscribed(done.map((x) => x.asset_id));
    setWarnings(Object.fromEntries(done.map((x) => [x.asset_id, x.warnings ?? []])));
    setAssets((a.data ?? []) as Asset[]);
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  // Poll while anything is still being prepared.
  useEffect(() => {
    if (!assets.some((a) => ["uploading", "uploaded", "processing"].includes(a.status)) && !jobs.some((j) => ["queued", "running"].includes(j.status))) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [assets, jobs, load]);

  async function upload(f: File, music = false) {
    setMsg(""); setProgress(0);
    let pending: string | null = null; // the asset whose file has not arrived yet
    try {
      const u = await api<{ assetId: string; uploadUrl: string; headers: Record<string, string> }>(`/api/projects/${id}/uploads`, {
        method: "POST", body: { filename: f.name, contentType: contentTypeFor(f), size: f.size },
      });
      pending = u.assetId;
      await putFile(u.uploadUrl, f, u.headers, setProgress);
      pending = null;
      // The file is up. A lost answer here must not strand it, and the call is safe to repeat.
      await retrying(() => api(`/api/assets/${u.assetId}/complete`, { method: "POST" }));
      await load();
    } catch (e) {
      // A file that did not arrive must not keep its space. (If this fails too, it is cleared after a day.)
      if (pending) await api(`/api/assets/${pending}`, { method: "DELETE" }).catch(() => {});
      await load().catch(() => {});
      const c = e instanceof ApiError ? e.code : "network";
      setMsg(music ? explainMusic(c, explain) : explain(c));
    } finally { setProgress(null); if (file.current) file.current.value = ""; if (musicInput.current) musicInput.current.value = ""; }
  }

  // One player for everything (Session 6): the clip's Play button asks the editor to play it.
  const play = (assetId: string) => setRequest((r) => ({ assetId, n: (r?.n ?? 0) + 1 }));

  async function transcribe(assetId: string) {
    setMsg("");
    try {
      await api(`/api/assets/${assetId}/transcribe`, { method: "POST", body: { mainLanguage: main || null, secondaryLanguages: other && other !== main ? [other] : [] } });
      await load();
    } catch (e) { setMsg(explain(e instanceof ApiError ? e.code : "network")); }
  }

  async function remove(a: Asset) {
    if (!window.confirm(`Delete “${a.filename}”? Its file and transcript are removed for good.`)) return;
    setMsg("");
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
  const deleteButton = (a: Asset) => <button className="secondary" aria-label={`Delete ${a.filename}`} onClick={() => void remove(a)}>Delete</button>;

  async function makeDraft(a: Asset) {
    if (drafting) return;
    setMsg("");
    draftStop.current = { cancelled: false };
    const stop = draftStop.current;
    setDrafting({ assetId: a.id, stage: "transcribing" });
    const r = await prepareDraft({ id: a.id, hasAudio: a.has_audio, width: a.width, height: a.height }, { mainLanguage: main || null, secondaryLanguages: other && other !== main ? [other] : [] }, liveDraftDeps, stop, (stage) => setDrafting({ assetId: a.id, stage }));
    if (stop.cancelled) return;
    if (!r.ok) { setMsg(r.text); setDrafting(null); return; }
    await load(); // the new transcript reaches the editor, which builds the draft once it is merged
    if (stop.cancelled) return;
    setDraftReq((q) => ({ assetId: a.id, n: (q?.n ?? 0) + 1, faces: r.faces, note: r.note }));
    setDrafting(null);
  }

  function transcriptControl(a: Asset) {
    if (transcribed.includes(a.id)) {
      return <span className="muted">Transcribed{(warnings[a.id] ?? []).map((w) => <span key={w} className="warn"> · Check: {w}</span>)}</span>;
    }
    if (a.has_audio === false) return <span className="muted">No sound</span>;
    if (inScript.includes(a.id)) return <span className="muted">Script from SRT</span>;
    const job = jobs.find((j) => j.asset_id === a.id); // newest first
    if (job && (job.status === "queued" || job.status === "running")) return <span className="muted">Transcribing…</span>;
    return (
      <>
        {job?.status === "failed" && <span className="error">{explain(job.error ?? "")} </span>}
        <button className="secondary" onClick={() => void transcribe(a.id)}>Transcribe</button>
      </>
    );
  }

  // Rows from before the migration have no kind: they are clips.
  const clips = assets.filter((a) => a.kind !== "audio");
  const videos = clips.map((a) => ({ id: a.id, filename: a.filename, status: a.status, durationMs: a.duration_ms }));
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
      {progress !== null && <p><progress value={progress} max={1} /> {Math.round(progress * 100)}%</p>}
      {msg && <p className="error" role="alert">{msg}</p>}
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
              : <span className="muted">{a.status === "uploading" ? "Uploading…" : "Preparing…"}</span>} {deleteButton(a)}</span>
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
            <span>{a.filename}</span>
            <span>
              {a.status === "ready" ? <span className="row">{transcriptControl(a)}
                {drafting?.assetId === a.id ? <span className="muted" role="status">{drafting.stage === "transcribing" ? "Draft: transcribing…" : "Draft: looking for faces…"}</span>
                  : <button disabled={!!drafting || a.has_audio === false || pasted(a.id)} title={pasted(a.id) ? "This clip's script came from an SRT. A draft needs a transcription." : a.has_audio === false ? DRAFT_TEXT.noSound : "Transcribes the clip (this costs money for each minute of speech), cuts fillers and long pauses, frames the main face and suggests an opening line. Nothing is final."} onClick={() => void makeDraft(a)}>Make a draft</button>}
                <button onClick={() => play(a.id)}>Play</button></span>
                : a.status === "failed" ? <><span className="error">{explain(a.error ?? "")}</span>{retryButton(a)}</>
                : <span className="muted">{a.status === "uploading" ? "Uploading…" : "Preparing…"}</span>}
              {" "}{deleteButton(a)}
            </span>
          </li>
        ))}
      </ul>
      {clips.length === 0 && <p className="muted">No clips yet. Choose a phone clip above.</p>}
    </>
  );
  if (!name) return <main className="page"><p><a href="/">← Projects</a></p><h1>Project</h1>{msg && <p className="error" role="alert">{msg}</p>}</main>;
  return <Editor key={id} projectId={id} name={name} media={media} transcribed={transcribed} durations={durations} request={request} music={musicFiles} videos={videos} draft={draftReq} pasteTargets={pasteTargets} onScript={setInScript} />;
}

function Language({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="en">English</option><option value="sw">Swahili</option><option value="">Not set</option>
    </select>
  );
}
