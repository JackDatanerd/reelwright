"use client";
// Session 18: one small picture per script line, read from the video in the browser and never stored.
// A line without one (no CORS header, or a browser that cannot seek) keeps its number.
import { useEffect, useRef, useState } from "react";
import type { Project } from "@reelwright/core";
import { grabFrames } from "./frame-source";
import { liveMeasureDeps } from "./measure-live";

export function useThumbs(project: Project | null): ReadonlyMap<string, string> {
  // The first word still spoken in each line.
  const wants = (project?.sequence ?? []).flatMap((c) => {
    const from = project!.tokens.findIndex((t) => t.id === c.firstTokenId);
    const cut = new Set(c.removed);
    const first = project!.tokens.slice(Math.max(0, from)).find((t) => t.kind === "word" && !cut.has(t.id));
    return first ? [{ clipId: c.id, assetId: c.assetId, ms: first.start + 100, key: `${c.assetId}:${first.start}` }] : [];
  });
  const cache = useRef(new Map<string, string>());
  const [, setDone] = useState(0);
  const signature = wants.map((w) => w.key).sort().join();

  useEffect(() => {
    // jsdom has no video or canvas.
    if (/jsdom/i.test(navigator.userAgent)) return;
    let stop = false;
    void (async () => {
      for (const assetId of new Set(wants.map((w) => w.assetId))) {
        const todo = wants.filter((w) => w.assetId === assetId && !cache.current.has(w.key));
        if (!todo.length) continue;
        try {
          const url = (await liveMeasureDeps.playback(assetId)).videoUrl;
          const got = await grabFrames(url, todo.map((w) => w.ms / 1000), { w: 54 });
          if (!got.ok || stop) continue;
          got.frames.forEach((f, i) => {
            const canvas = document.createElement("canvas");
            canvas.width = f.width;
            canvas.height = f.height;
            canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(f.data), f.width, f.height), 0, 0);
            cache.current.set(todo[i]!.key, canvas.toDataURL());
          });
          setDone((n) => n + 1);
        } catch { /* the numbers stay */ }
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return new Map(wants.flatMap((w) => { const src = cache.current.get(w.key); return src ? [[w.clipId, src] as const] : []; }));
}
