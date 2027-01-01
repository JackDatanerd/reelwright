"use client";
// Saved clips: their exports. It lives in the editor, so it goes on while the person opens another clip.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Ratio } from "@reelwright/core";
import { ApiError, api } from "./api";
import { clipKind, explainExport, isLive, type ExportView } from "./exports";
import { runQueue, type QueueUpdate } from "./openings";

type Kind = `clip:${string}`;
export type SavedQueue = Record<string, QueueUpdate<Kind>>;

export function useSavedExports(projectId: string, watch: boolean, pollMs = 3000) {
  const [list, setList] = useState<ExportView[]>([]);
  const [queue, setQueue] = useState<SavedQueue>({});
  const [running, setRunning] = useState(false);
  // The shape the queue's messages are about.
  const [ratioOf, setRatioOf] = useState<Ratio>("9:16");
  const [problem, setProblem] = useState("");
  const busy = useRef(false);
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  // What has not started exists only in this page: ask before it is closed or left.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const read = useCallback(async () => (await api<{ exports: ExportView[] }>(`/api/projects/${projectId}/exports`)).exports, [projectId]);
  const refresh = useCallback(async () => {
    try { const now = await read(); if (!gone.current) { setList(now); setProblem(""); } }
    catch (e) { if (!gone.current) setProblem(explainExport(e instanceof ApiError ? e.code : "network")); }
  }, [read]);
  useEffect(() => { if (watch) void refresh(); }, [watch, refresh]);
  const live = list.some(isLive);
  useEffect(() => {
    if (!watch || (!live && !running)) return;
    const t = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(t);
  }, [watch, live, running, refresh, pollMs]);

  /** Export these clips one after another: a project renders one video at a time. */
  const run = useCallback(async (ids: readonly string[], savedVersion: () => number | null, ratio: Ratio) => {
    if (busy.current || !ids.length) return;
    busy.current = true;
    setRunning(true);
    setQueue({});
    setRatioOf(ratio);
    try {
      await runQueue(ids.map((id) => ({ kind: clipKind(id), id })), {
        start: async ({ id }) => {
          const v = savedVersion();
          const r = await api<{ exportId: string; clip?: string }>(`/api/projects/${projectId}/exports`, { method: "POST", body: { ...(v === null ? {} : { expectedVersion: v }), ...(ratio === "9:16" ? {} : { ratio }), clip: id } });
          void refresh();
          return { exportId: r.exportId, ...(r.clip ? { opening: clipKind(r.clip) } : {}) };
        },
        list: read,
        sleep: () => new Promise((r) => setTimeout(r, pollMs)),
        cancelled: () => gone.current,
      }, (u) => { if (!gone.current) setQueue((q) => ({ ...q, [u.kind]: u })); });
    } finally {
      busy.current = false;
      if (!gone.current) { setRunning(false); void refresh(); }
    }
  }, [projectId, pollMs, read, refresh]);

  return { list, queue, ratio: ratioOf, running, problem, run, refresh };
}
