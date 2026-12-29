"use client";
// The real dependencies of measureHook (see measure.ts): the API, the storage links, the browser.
import { api, ApiError } from "./api";
import { hasEmoji, resolveTemplate, type FontFamilyId } from "@reelwright/templates";
import { drawEndCard, type EndCardCtx } from "@reelwright/renderer";
import { ensureEmojiFont, ensureTemplateFont } from "./fonts";
import { grabFrames } from "./frame-source";
import type { MeasureDeps } from "./measure";
import { fetchWaveform } from "./waveform";

export const liveMeasureDeps: MeasureDeps = {
  async playback(assetId) {
    const r = await api<{ videoUrl: string; waveformUrl?: string | null }>(`/api/assets/${assetId}/playback`);
    return { videoUrl: r.videoUrl, waveformUrl: r.waveformUrl ?? null };
  },
  waveform: fetchWaveform,
  async faces(assetId) {
    try { return await api<unknown>(`/api/assets/${assetId}/faces`); } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
  },
  grab: grabFrames,
  // Drawn as the export draws it (at 1080 wide), then shrunk to the size the other pictures are read at.
  async card(spec, size) {
    const base = resolveTemplate({});
    await ensureTemplateFont({ ...base, font: { ...base.font, family: spec.font as FontFamilyId, weight: 700 } });
    if (hasEmoji(spec.lines.join(" "))) await ensureEmojiFont();
    let logo: HTMLImageElement | null = null;
    if (spec.logo) { logo = new Image(); logo.src = spec.logo; await logo.decode(); }
    const full = document.createElement("canvas");
    full.width = 1080; full.height = Math.round((1080 * size.h) / size.w);
    const small = document.createElement("canvas");
    small.width = size.w; small.height = size.h;
    const big = full.getContext("2d"), ctx = small.getContext("2d");
    if (!big || !ctx) throw new Error("no canvas");
    drawEndCard(big as unknown as EndCardCtx, spec, { width: full.width, height: full.height }, logo);
    ctx.drawImage(full, 0, 0, size.w, size.h);
    return ctx.getImageData(0, 0, size.w, size.h).data;
  },
};
