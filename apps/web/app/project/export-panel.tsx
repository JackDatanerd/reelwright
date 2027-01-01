"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../lib/api";
import { RATIO_SIZE, loudnessCheck, parseExportLoudness, type ExportLoudness, type Ratio } from "@reelwright/core";
import { OLD_SERVER } from "../../lib/openings";
import { clipKind, explainExport, isListed, isLive, statusText, type ExportView } from "../../lib/exports";
import { exportIsStale, type FinishedExport } from "../../lib/publish";
import { storageChanged } from "../storage-used";
import { useFreshLinks } from "../../lib/use-fresh-links";

interface Links { id: string; at: number; videoUrl: string; srtUrl: string; vttUrl: string; loudness?: unknown; renderKey?: string | null }

/** What the newest finished export measures, for the Checks panel. loudness null = that export has no report. */
export interface ExportMeasured { exportId: string; docVersion: number; loudness: ExportLoudness | null; renderKey: string | null; ratio?: Ratio }

export interface ExportPanelProps {
  projectId: string;
  /** Everything is saved and there is something to export. */
  ready: boolean;
  /** Why Export is off, in words, when `ready` is false. */
  whyNot: string;
  /** The saved document version the person is looking at. */
  savedVersion: () => number | null;
  pollMs?: number;
  /** Called when the newest finished export's links (and so its measured sound) are known. */
  onMeasured?: (m: ExportMeasured) => void;
  /** Session 17: the shape chosen above the preview: what Export makes, and whose files are shown. */
  ratio?: Ratio;
  /** Session 26: the fingerprint of the project now, to tell whether a finished video is out of date. */
  keyNow?: (ratio?: Ratio) => string;
  /** The saved clip on the timeline: Export makes that clip, and its files are the ones shown. */
  clip?: string | undefined;
  /** Session 26: the finished export whose links are showing, or null when there is none. */
  onDone?: (e: FinishedExport | null) => void;
  /** Something in the project that the exported video would silently leave out. */
  warning?: { text: string; fix?: { label: string; run: () => void } } | null;
}

/** A list that could not be read is asked for again this often. */
const LIST_RETRY_MS = 10_000;

/** Start an export of the saved project, watch it, and download the video, SRT and VTT. */
export function ExportPanel({ projectId, ready, whyNot, savedVersion, pollMs = 3000, onMeasured, ratio = "9:16", keyNow, clip, onDone, warning = null }: ExportPanelProps) {
  const [list, setList] = useState<ExportView[] | null>(null);
  const [problem, setProblem] = useState(""); // a start or retry that was refused
  const [listProblem, setListProblem] = useState(""); // the list could not be read
  const [busy, setBusy] = useState(false);
  const [links, setLinks] = useState<Links | null>(null);
  const [linkProblem, setLinkProblem] = useState("");
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const refresh = useCallback(async () => {
    try {
      const r = await api<{ exports: ExportView[] }>(`/api/projects/${projectId}/exports`);
      if (alive.current) { setList(r.exports); setListProblem(""); }
    } catch (e) { if (alive.current) setListProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
  }, [projectId]);
  useEffect(() => { void refresh(); }, [refresh]);
  // A video that was made or removed changes how much is stored.
  const keptCount = list ? list.filter((e) => e.status === "done" && !e.expired).length : null;
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (keptCount === null) return;
    if (lastCount.current !== null && lastCount.current !== keptCount) storageChanged();
    lastCount.current = keptCount;
  }, [keptCount]);

  // Hook lab openings have their own place (Session 24); this panel is about the timeline as it is: the whole video,
  // or the saved clip that is open.
  const wanted = clip ? clipKind(clip) : null;
  const latest = list?.find((e) => isListed(e) && (e.opening ?? null) === wanted && (e.ratio ?? "9:16") === ratio);
  // The newest finished video that is still there. A later attempt that is waiting, failed or cancelled does not replace it.
  const kept = list?.find((e) => e.status === "done" && !e.expired && (e.opening ?? null) === wanted && (e.ratio ?? "9:16") === ratio);
  // One render per project at a time, whatever its shape, so the newest of all is what decides.
  const running = list?.find((e) => isLive(e));
  const live = !!running;
  // A list that could not be read is read again, or a running export would never be followed.
  useEffect(() => {
    if (!live && !listProblem) return;
    // (Slowly while nothing is known to be running: there is a button for someone who is waiting.)
    const t = setInterval(() => void refresh(), live ? pollMs : Math.max(pollMs, LIST_RETRY_MS));
    return () => clearInterval(t);
  }, [live, listProblem, refresh, pollMs]);

  const fetchLinks = useCallback(async (id: string) => {
    try {
      const r = await api<{ videoUrl: string; srtUrl: string; vttUrl: string; loudness?: unknown; renderKey?: string | null }>(`/api/exports/${id}/downloads`);
      if (alive.current) { setLinks({ id, at: Date.now(), ...r }); setLinkProblem(""); }
    } catch (e) { if (alive.current) setLinkProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
  }, []);
  const doneId = kept?.id ?? null;
  useEffect(() => { if (doneId && links?.id !== doneId) void fetchLinks(doneId); }, [doneId, links?.id, fetchLinks]);
  useFreshLinks(links && links.id === doneId ? links.at : null, () => { if (doneId) void fetchLinks(doneId); });
  const measured = links && kept && links.id === kept.id ? parseExportLoudness(links.loudness ?? null) : null;
  const keptVersion = kept?.docVersion;
  useEffect(() => { if (links && doneId && links.id === doneId && keptVersion !== undefined) onMeasured?.({ exportId: links.id, docVersion: keptVersion, loudness: parseExportLoudness(links.loudness ?? null), renderKey: links.renderKey ?? null, ratio }); }, [links, doneId, keptVersion, ratio, onMeasured]);
  const durationMs = kept?.durationMs ?? null, videoBytes = kept?.videoBytes ?? null;
  useEffect(() => {
    if (!onDone) return;
    onDone(links && doneId && links.id === doneId && keptVersion !== undefined
      ? { exportId: links.id, docVersion: keptVersion, loudness: parseExportLoudness(links.loudness ?? null), renderKey: links.renderKey ?? null, videoUrl: links.videoUrl, durationMs, videoBytes }
      : null);
  }, [links, doneId, keptVersion, durationMs, videoBytes, onDone]);

  async function start() {
    setBusy(true); setProblem(""); setLinks(null);
    try {
      const v = savedVersion();
      const r = await api<{ clip?: string } | undefined>(`/api/projects/${projectId}/exports`, { method: "POST", body: { ...(v === null ? {} : { expectedVersion: v }), ...(ratio === "9:16" ? {} : { ratio }), ...(clip ? { clip } : {}) } });
      // A Worker that predates saved clips ignores `clip` and renders whatever is on the timeline.
      if (clip && r?.clip !== clip) setProblem(OLD_SERVER);
    } catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    finally { setBusy(false); await refresh(); }
  }
  async function retry(id: string) {
    setBusy(true); setProblem("");
    try { await api(`/api/exports/${id}/retry`, { method: "POST" }); }
    catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    finally { setBusy(false); await refresh(); }
  }

  async function cancel(id: string) {
    setBusy(true); setProblem("");
    try { await api(`/api/exports/${id}/cancel`, { method: "POST" }); }
    catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    finally { setBusy(false); await refresh(); }
  }

  async function remove(id: string) {
    if (!window.confirm("Delete this video and its caption files? This cannot be undone.")) return;
    setBusy(true); setProblem("");
    try { await api(`/api/exports/${id}`, { method: "DELETE" }); setLinks(null); }
    catch (e) { setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
    finally { setBusy(false); await refresh(); }
  }

  const stale = !!kept && exportIsStale({ ratio, docVersion: kept.docVersion, renderKey: links && links.id === kept.id ? links.renderKey ?? null : null }, keyNow, savedVersion());
  return (
    <section aria-label="Export" className="export">
      <h2>Export</h2>
      <div className="row">
        <button disabled={!ready || busy || live} onClick={() => void start()} title={ready ? "" : whyNot}>Export video</button>
        {!ready && <span className="muted">{whyNot}</span>}
        <span className="muted">{RATIO_SIZE[ratio].width} × {RATIO_SIZE[ratio].height}, with captions. Also gives you SRT and VTT caption files.</span>
      </div>
      {warning && (
        <div className="row">
          <span className="warn" role="status" data-testid="export-warning">{warning.text}</span>
          {warning.fix && <button className="secondary" onClick={warning.fix.run}>{warning.fix.label}</button>}
        </div>
      )}
      {running && running !== latest && <p className="muted" data-testid="export-other">{running.opening?.startsWith("clip:") ? "A saved clip's export" : running.opening ? "A Hook lab export" : `A ${running.ratio ?? "9:16"} export`} is running. You can start this one when it has finished.</p>}
      {latest && (
        <p className={latest.status === "failed" ? "error" : "muted"} role="status" data-testid="export-status">{statusText(latest)}</p>
      )}
      {running && <div className="row"><button className="secondary" disabled={busy} onClick={() => void cancel(running.id)}>Cancel export</button></div>}
      {latest?.status === "failed" && !latest.expired && <div className="row"><button className="secondary" disabled={busy} onClick={() => void retry(latest.id)}>Try again</button></div>}
      {kept && latest !== kept && <p className="muted" data-testid="export-kept">Your last finished video is still here.</p>}
      {kept && (
        <div className="row" data-testid="export-links">
          {links && links.id === kept.id ? (
            <>
              <a href={links.videoUrl} download>Download video (MP4)</a>
              <a href={links.srtUrl} download>Captions (SRT)</a>
              <a href={links.vttUrl} download>Captions (VTT)</a>
              <button className="secondary" onClick={() => void fetchLinks(kept.id)}>Refresh links</button>
              <button className="secondary" disabled={busy} onClick={() => void remove(kept.id)}>Delete video</button>
            </>
          ) : <span className="muted">Getting your download links…</span>}
          {linkProblem && <><span className="error" role="alert">{linkProblem}</span>{links?.id !== kept.id && <button className="secondary" onClick={() => { setLinkProblem(""); void fetchLinks(kept.id); }}>Get the links again</button>}</>}
        </div>
      )}
      {kept && links && links.id === kept.id && (
        <p className="muted" data-testid="export-loudness">Sound as exported: {loudnessCheck(measured).detail}</p>
      )}
      {stale && <p className="muted">This video was made from an earlier version of the project. Export again to include your latest changes.</p>}
      {(problem || listProblem) && <p className="error" role="alert">{problem || listProblem}</p>}
      {listProblem && !live && <div className="row"><button className="secondary" onClick={() => void refresh()}>Check again</button></div>}
    </section>
  );
}
