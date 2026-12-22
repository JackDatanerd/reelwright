"use client";
// Session 16: read pictures out of a video, in the browser, for the hook checks and the scopes.
// It opens its OWN hidden video with crossOrigin="anonymous" instead of touching the one that plays, because a
// cross-origin video that is not allowed to be read would taint the canvas; if the storage server does not send the
// right CORS headers this fails cleanly ("cors") and playback is not affected.
import type { Frame } from "./frame-stats";

export type GrabResult = { ok: true; frames: Frame[] } | { ok: false; reason: "cors" | "load" | "seek" | "unsupported" };
export type Grab = (url: string, timesSec: readonly number[], size: { w: number; h: number } | { w: number }) => Promise<GrabResult>;

const wait = (el: HTMLVideoElement, ok: string, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const t = setTimeout(() => done(false), ms);
    const done = (v: boolean) => { clearTimeout(t); el.removeEventListener(ok, onOk); el.removeEventListener("error", onErr); resolve(v); };
    const onOk = () => done(true);
    const onErr = () => done(false);
    el.addEventListener(ok, onOk, { once: true });
    el.addEventListener("error", onErr, { once: true });
  });

export const grabFrames: Grab = async (url, timesSec, size) => {
  if (typeof document === "undefined") return { ok: false, reason: "unsupported" };
  // jsdom (the unit tests) has no video decoder; ask nothing of it instead of waiting for a load that never comes.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return { ok: false, reason: "unsupported" };
  const v = document.createElement("video");
  v.crossOrigin = "anonymous";
  v.muted = true;
  v.preload = "auto";
  v.playsInline = true;
  v.src = url;
  try {
    if (v.readyState < 2 && !(await wait(v, "loadeddata", 20_000))) return { ok: false, reason: v.error ? "cors" : "load" };
    const vw = v.videoWidth || 1, vh = v.videoHeight || 1;
    const w = size.w, h = "h" in size ? size.h : Math.max(1, Math.round((size.w * vh) / vw));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ok: false, reason: "unsupported" };
    const frames: Frame[] = [];
    for (const t of timesSec) {
      const at = Math.max(0, Math.min(t, Math.max(0, (v.duration || t) - 0.001)));
      v.currentTime = at;
      if (!(await wait(v, "seeked", 10_000))) return { ok: false, reason: "seek" };
      ctx.drawImage(v, 0, 0, w, h);
      try { const d = ctx.getImageData(0, 0, w, h); frames.push({ width: w, height: h, data: d.data }); }
      catch { return { ok: false, reason: "cors" }; }
    }
    return { ok: true, frames };
  } finally { v.removeAttribute("src"); v.load(); }
};
