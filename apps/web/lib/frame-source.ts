"use client";
// Session 16: read pictures out of a video, in the browser, for the hook checks and the scopes.
// It opens its OWN hidden video with crossOrigin="anonymous" instead of touching the one that plays, because a
// cross-origin video that is not allowed to be read would taint the canvas; if the storage server does not send the
// right CORS headers this fails cleanly ("cors") and playback is not affected.
import type { Frame } from "./frame-stats";
import { viewRect, type View } from "./view";

export type GrabResult =
  | { ok: true; frames: Frame[] }
  /** `frames` are the ones read before it failed (the first of the times asked for). */
  | { ok: false; reason: "cors" | "load" | "seek" | "unsupported"; frames?: Frame[] };
/** `views`, one per time, draws each picture as framed; without it the whole source picture is read. */
export type Grab = (url: string, timesSec: readonly number[], size: { w: number; h: number } | { w: number }, views?: readonly View[]) => Promise<GrabResult>;

const wait = (el: HTMLVideoElement, ok: string, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const t = setTimeout(() => done(false), ms);
    const done = (v: boolean) => { clearTimeout(t); el.removeEventListener(ok, onOk); el.removeEventListener("error", onErr); resolve(v); };
    const onOk = () => done(true);
    const onErr = () => done(false);
    el.addEventListener(ok, onOk, { once: true });
    el.addEventListener("error", onErr, { once: true });
  });

/**
 * Why a video would not load. A media element does not say, so ask for the file the way the video did: a request the
 * browser blocks outright while online is the CORS header; an answer of any kind (expired link, bad file) is not.
 */
export async function loadFailure(url: string, fetchImpl: typeof fetch = fetch, online: boolean = typeof navigator === "undefined" || navigator.onLine !== false): Promise<"cors" | "load"> {
  const abort = new AbortController();
  try {
    await fetchImpl(url, { mode: "cors", cache: "no-store", signal: abort.signal });
    return "load";
  } catch {
    return online ? "cors" : "load";
  } finally {
    abort.abort(); // only the answer's arrival matters, never its body
  }
}

export const grabFrames: Grab = async (url, timesSec, size, views) => {
  if (typeof document === "undefined") return { ok: false, reason: "unsupported" };
  // jsdom (the unit tests) has no video decoder; ask nothing of it instead of waiting for a load that never comes.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return { ok: false, reason: "unsupported" };
  const v = document.createElement("video");
  v.crossOrigin = "anonymous";
  v.muted = true;
  v.preload = "auto";
  v.playsInline = true;
  v.src = url;
  const frames: Frame[] = [];
  try {
    if (v.readyState < 2 && !(await wait(v, "loadeddata", 20_000))) return { ok: false, reason: await loadFailure(url) };
    const vw = v.videoWidth || 1, vh = v.videoHeight || 1;
    const shape = views?.[0]?.out ?? { width: vw, height: vh };
    const w = size.w, h = "h" in size ? size.h : Math.max(1, Math.round((size.w * shape.height) / shape.width));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { ok: false, reason: "unsupported" };
    for (const [i, t] of timesSec.entries()) {
      const at = Math.max(0, Math.min(t, Math.max(0, (v.duration || t) - 0.001)));
      v.currentTime = at;
      if (!(await wait(v, "seeked", 10_000))) return { ok: false, reason: "seek", frames };
      const view = views?.[i];
      if (view) {
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, w, h);
        const r = viewRect(vw, vh, view, w, h);
        ctx.drawImage(v, r.x, r.y, r.w, r.h);
      } else ctx.drawImage(v, 0, 0, w, h);
      try { const d = ctx.getImageData(0, 0, w, h); frames.push({ width: w, height: h, data: d.data }); }
      catch { return { ok: false, reason: "cors" }; }
    }
    return { ok: true, frames };
  } finally { v.removeAttribute("src"); v.load(); }
};
