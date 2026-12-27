"use client";
// Session 18: one small picture per script line, read from the video in the browser and never stored.
// A line without one (every word cut, no CORS header, or a browser that cannot seek) keeps its number.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@reelwright/core";
import { grabFrames, type Grab } from "./frame-source";
import { liveMeasureDeps } from "./measure-live";

export interface Want { clipId: string; assetId: string; ms: number; key: string }

/** The first word still spoken in each line, looking only inside that line. */
export function thumbWants(project: Pick<Project, "sequence" | "tokens"> | null): Want[] {
  if (!project) return [];
  const index = new Map(project.tokens.map((t, i) => [t.id, i]));
  return project.sequence.flatMap((c) => {
    const from = index.get(c.firstTokenId), to = index.get(c.lastTokenId);
    if (from === undefined || to === undefined) return [];
    const cut = new Set(c.removed);
    for (let i = from; i <= to; i++) {
      const t = project.tokens[i]!;
      if (t.kind === "word" && t.assetId === c.assetId && !cut.has(t.id)) return [{ clipId: c.id, assetId: c.assetId, ms: t.start + 100, key: `${c.assetId}:${t.start}` }];
    }
    return [];
  });
}

/**
 * Read the pictures of one video. One that cannot be sought to is skipped and the rest are still read; a video that
 * cannot be read at all ends it. `keep` gets each picture as soon as it exists.
 */
export async function readThumbs(url: string, wants: readonly Want[], grab: Grab, keep: (w: Want, frame: { width: number; height: number; data: Uint8ClampedArray }) => void): Promise<void> {
  let todo = wants;
  while (todo.length) {
    const got = await grab(url, todo.map((w) => w.ms / 1000), { w: 54 });
    const frames = got.frames ?? [];
    frames.forEach((f, i) => keep(todo[i]!, f));
    if (got.ok || got.reason !== "seek") return;
    todo = todo.slice(frames.length + 1);
  }
}

export function useThumbs(project: Project | null): ReadonlyMap<string, string> {
  const wants = useMemo(() => thumbWants(project), [project?.sequence, project?.tokens]); // eslint-disable-line react-hooks/exhaustive-deps
  const cache = useRef(new Map<string, string>());
  const busy = useRef(new Set<string>());
  const [done, setDone] = useState(0);
  const signature = wants.map((w) => w.key).sort().join();

  useEffect(() => {
    // jsdom has no video or canvas.
    if (/jsdom/i.test(navigator.userAgent)) return;
    let stop = false;
    void (async () => {
      for (const assetId of new Set(wants.map((w) => w.assetId))) {
        if (stop) return; // a newer run has the newer list
        const todo = [...new Map(wants.filter((w) => w.assetId === assetId && !cache.current.has(w.key) && !busy.current.has(w.key)).map((w) => [w.key, w])).values()];
        if (!todo.length) continue;
        for (const w of todo) busy.current.add(w.key);
        try {
          const url = (await liveMeasureDeps.playback(assetId)).videoUrl;
          await readThumbs(url, todo, grabFrames, (w, f) => {
            const canvas = document.createElement("canvas");
            canvas.width = f.width;
            canvas.height = f.height;
            canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
            cache.current.set(w.key, canvas.toDataURL());
          });
          setDone((n) => n + 1);
        } catch { /* the numbers stay */ } finally { for (const w of todo) busy.current.delete(w.key); }
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  // `done` changes when pictures arrive.
  return useMemo(() => new Map(wants.flatMap((w) => { const src = cache.current.get(w.key); return src ? [[w.clipId, src] as const] : []; })), [wants, done]);
}
