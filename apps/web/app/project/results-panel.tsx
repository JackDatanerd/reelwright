"use client";
import { clipKind } from "../../lib/exports";
import type { BrollFile } from "../../lib/broll";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RESULT_RULES, countedPosts, evaluateResults, videoFeatures, type PostPlatform, type Project, type ResultPost } from "@reelwright/core";
import { ApiError, api, explain as explainCode } from "../../lib/api";
import type { ExportView } from "../../lib/exports";
import { APPS } from "../../lib/publish";
import { percent, verdict } from "../../lib/results";

type Saved = ResultPost & { projectId: string };

const PROBLEM: Record<string, string> = {
  bad_request: "Check the date (not in the future), the views and the watch time.",
  watch_time_too_long: "That watch time is more than five times the video's length. Check it.",
  no_consent: "Saving results is switched off.",
  not_postable: "Choose a finished 9:16 export.",
  network: "Network error. Check your connection and try again.",
};
const HALF_UPDATED = new Set(["old", "internal", "not_found", "error"]);
const explain = (e: unknown) => { const c = e instanceof ApiError ? e.code : "network"; return PROBLEM[c] ?? explainCode(c); };
const two = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
/** In the person's own time, not the server's. */
const when = (iso: string) => { const d = new Date(iso); return `${day(d)} ${two(d.getHours())}:${two(d.getMinutes())}`; };

const NO_VIDEOS: readonly BrollFile[] = [];

/** Session 29: type in how a post did. An estimate appears only when the test on your own posts passes. */
export function ResultsPanel({ videos = NO_VIDEOS, projectId, project, platform, newExport }: {
  videos?: readonly BrollFile[]; projectId: string; project: Project; platform: PostPlatform; newExport: string }) {
  const app = APPS[platform].tab;
  const [data, setData] = useState<{ consent: boolean; results: Saved[] } | null>(null);
  const [exports, setExports] = useState<ExportView[]>([]);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [chosen, setChosen] = useState("");
  const [postedOn, setPostedOn] = useState("");
  const [views, setViews] = useState("");
  const [watch, setWatch] = useState("");
  const [said, setSaid] = useState("");
  const [sure, setSure] = useState(false); // asked before results are deleted

  const load = useCallback(async () => {
    try {
      const [r, x] = await Promise.all([api<{ consent: boolean; results: Saved[] }>("/api/results"), api<{ exports: ExportView[] }>(`/api/projects/${projectId}/exports?postable=1`)]);
      if (!Array.isArray(r.results)) throw new Error("old");
      setData(r);
      setLoadFailed(false);
      setExports(x.exports.filter((e) => e.status === "done" && (e.ratio ?? "9:16") === "9:16"));
      setProblem("");
    } catch (e) {
      // Only what a half-done update causes gets the update advice: a table that is not there, a route that is not there,
      // or a reply of the old shape. Anything else (busy, offline, signed out) says what it is.
      const c = e instanceof ApiError ? e.code : e instanceof Error && e.message === "old" ? "old" : "network";
      setLoadFailed(true);
      setProblem(HALF_UPDATED.has(c) ? "Results could not be loaded. If you have just updated Reelwright, run the new migration and deploy the API Worker."
        : explainCode(c));
    }
  }, [projectId]);
  useEffect(() => { void load(); }, [load, newExport]);
  useEffect(() => { setSaid(""); setViews(""); setWatch(""); setPostedOn(""); }, [platform]);

  const run = async (f: () => Promise<unknown>, done: string) => {
    setBusy(true); setProblem(""); setSaid("");
    try { await f(); await load(); setSaid(done); } catch (e) { setProblem(explain(e)); }
    setBusy(false);
  };

  const exportId = exports.some((e) => e.id === chosen) ? chosen : exports[0]?.id ?? "";
  const viewCount = Number(views), seconds = Number(watch);
  const complete = exportId !== "" && postedOn !== "" && views.trim() !== "" && Number.isInteger(viewCount) && viewCount >= 0 && seconds > 0;
  const save = () => run(
    () => api("/api/results", { method: "POST", body: { exportId, platform, postedOn, views: viewCount, avgWatchMs: Math.round(seconds * 1000) } }),
    "Saved.",
  );
  const toggle = (on: boolean) => {
    if (!on && (data?.results.length ?? 0) > 0 && !sure) { setSure(true); return; }
    setSure(false);
    void run(() => api("/api/results/consent", { method: "PUT", body: { consent: on } }), on ? "" : "Switched off. Your saved results are deleted.");
  };
  const evaluation = useMemo(() => evaluateResults(data?.results ?? [], platform), [data, platform]);
  const now = useMemo(() => videoFeatures(project, (id) => videos.find((v) => v.id === id)?.durationMs ?? null), [project, videos]);
  const shown = useMemo(() => verdict(evaluation, app, now, countedPosts(data?.results ?? [], platform)), [evaluation, app, now, data, platform]);
  const here = (data?.results ?? []).filter((r) => r.projectId === projectId && r.platform === platform);

  return (
    <section className="hook-card" aria-label="Results">
      <h2>5. Results, after you post</h2>
      {data && <>
        <label className="check">
          <input type="checkbox" checked={data.consent} disabled={busy} onChange={(e) => toggle(e.currentTarget.checked)} />
          {" "}Save my post results
        </label>
        <p className="muted">You type in the numbers. They are stored with a few measures of the video (length, cuts and so on), used only for your own estimates, and deleted when you switch this off or delete the project.</p>
        {sure && (
          <div className="row">
            <span className="warn">This deletes all {data.results.length} saved results.</span>
            <button disabled={busy} onClick={() => toggle(false)}>Delete them and switch off</button>
            <button className="secondary" onClick={() => setSure(false)}>Keep them</button>
          </div>
        )}
      </>}
      {data?.consent && <>
        {exports.length === 0 ? <p className="muted">Export the video first.</p> : <>
          <p className="muted">Enter the {app} numbers a week or more after posting, so that posts can be compared.</p>
          <div className="field"><label htmlFor="result-export">Video posted (export made)</label>
            <select id="result-export" value={exportId} onChange={(e) => setChosen(e.currentTarget.value)}>
              {exports.map((e) => <option key={e.id} value={e.id}>{when(e.createdAt)}{e.opening?.startsWith("clip:") ? ` (${project.saved?.clips.find((c) => clipKind(c.id) === e.opening)?.name ?? "removed clip"})` : e.opening ? ` (${e.opening} opening)` : ""}{e.expired ? " (files removed)" : ""}</option>)}
            </select></div>
          <div className="field"><label htmlFor="result-date">Date posted</label>
            <input id="result-date" type="date" max={day(new Date())} value={postedOn} onChange={(e) => setPostedOn(e.currentTarget.value)} /></div>
          <div className="field"><label htmlFor="result-views">Views</label>
            <input id="result-views" type="number" inputMode="numeric" min={0} step={1} value={views} onChange={(e) => setViews(e.currentTarget.value)} /></div>
          <div className="field"><label htmlFor="result-watch">Average watch time (seconds)</label>
            <input id="result-watch" type="number" inputMode="decimal" min={0} step={0.1} value={watch} onChange={(e) => setWatch(e.currentTarget.value)} /></div>
          <button disabled={busy || !complete} onClick={() => void save()}>Save results</button>
        </>}
        {here.length > 0 && (
          <ul className="checks results-list" aria-label={`Saved ${app} results of this project`}>
            {here.map((r) => (
              <li key={r.id}>
                <span>Posted {r.postedOn}: {r.views} views, {percent(r.avgWatchMs / 1000 / r.features.lengthSec)} watched</span>
                <button className="secondary" disabled={busy} aria-label={`Delete the results posted ${r.postedOn}`} onClick={() => void run(() => api(`/api/results/${r.id}`, { method: "DELETE" }), "Deleted.")}>Delete</button>
              </li>
            ))}
          </ul>
        )}
        <p className="hook-count" data-testid="verdict">{shown.headline}</p>
        {shown.lines.map((l) => <p key={l} className="muted">{l}</p>)}
      </>}
      {said && <p className="muted" role="status">{said}</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      {loadFailed && <div className="row"><button className="secondary" onClick={() => void load()}>Try again</button></div>}
    </section>
  );
}
