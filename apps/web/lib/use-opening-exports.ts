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
  const busy = useRef(false);
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  const list = useCallback(async () => (await api<{ exports: ExportView[] }>(`/api/projects/${projectId}/exports`)).exports, [projectId]);
  const run = useCallback(async (choices: readonly OpeningChoice[], expectedVersion: number | null, ratio: Ratio) => {
    if (busy.current || !choices.length) return;
    busy.current = true;
    setRunning(true);
    setQueue({});
    try {
      await runQueue(choices, {
        start: (opening) => api(`/api/projects/${projectId}/exports`, { method: "POST", body: { ...(expectedVersion === null ? {} : { expectedVersion }), ...(ratio === "9:16" ? {} : { ratio }), opening } }),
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
  return { queue, running, run, list, forget };
}
