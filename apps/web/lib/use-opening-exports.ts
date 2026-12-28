"use client";
// Session 24: "Export all three". It lives in the editor, not in the Hook lab screen, so going back to the editor
// does not stop it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { OpeningChoice, OpeningKind, Ratio } from "@reelwright/core";
import { api } from "./api";
import type { ExportView } from "./exports";
import { runQueue, type QueueUpdate } from "./openings";

export type QueueView = Partial<Record<OpeningKind, QueueUpdate>>;

export function useOpeningExports(projectId: string, pollMs = 3000) {
  const [queue, setQueue] = useState<QueueView>({});
  const [running, setRunning] = useState(false);
  // The shape the queue's messages are about.
  const [ratioOf, setRatioOf] = useState<Ratio>("9:16");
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

  const list = useCallback(async () => (await api<{ exports: ExportView[] }>(`/api/projects/${projectId}/exports`)).exports, [projectId]);
  const run = useCallback(async (choices: readonly OpeningChoice[], savedVersion: () => number | null, ratio: Ratio) => {
    if (busy.current || !choices.length) return;
    busy.current = true;
    setRunning(true);
    setQueue({});
    setRatioOf(ratio);
    try {
      await runQueue(choices, {
        // The version saved NOW: the person may go on editing, and what is still to come is made from that.
        start: (opening) => { const v = savedVersion(); return api(`/api/projects/${projectId}/exports`, { method: "POST", body: { ...(v === null ? {} : { expectedVersion: v }), ...(ratio === "9:16" ? {} : { ratio }), opening } }); },
        list,
        sleep: () => new Promise((r) => setTimeout(r, pollMs)),
        cancelled: () => gone.current,
      }, (u) => { if (!gone.current) setQueue((q) => ({ ...q, [u.kind]: u })); });
    } finally {
      busy.current = false;
      if (!gone.current) setRunning(false);
    }
  }, [projectId, pollMs, list]);
  /** Drop what the queue said about one opening, for example when its failed export is tried again. */
  const forget = useCallback((kind: OpeningKind) => setQueue((q) => { const { [kind]: _gone, ...rest } = q; return rest; }), []);
  return { queue, ratio: ratioOf, running, run, list, forget };
}
