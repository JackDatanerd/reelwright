"use client";
// The person's uploaded fonts and saved caption styles, kept once for the page so that every panel shows the same list.
import { useEffect, useSyncExternalStore } from "react";
import { api, ApiError, explain, fetchBytes, send } from "./api";
import { setUserFontLoader } from "./user-font-loader";

/** What to say about a request that failed. */
export const errorText = (e: unknown): string => explain(e instanceof ApiError ? e.code : "error");

export interface UserFont { id: string; name: string; bytes: number }
export interface Preset { id: string; name: string; style: Record<string, unknown> }

function list<T>(path: string, key: string) {
  let items: readonly T[] = [];
  let problem = "";
  let asked = false;
  const watchers = new Set<() => void>();
  let snapshot = { items, problem };
  const tell = () => { snapshot = { items, problem }; for (const w of watchers) w(); };
  const load = async () => {
    asked = true;
    try {
      const r = await api<Record<string, unknown>>(path);
      items = Array.isArray(r?.[key]) ? (r[key] as T[]) : [];
      problem = "";
    } catch (e) {
      asked = false; // tried again the next time a panel asks
      problem = errorText(e);
    }
    tell();
  };
  const subscribe = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; };
  const read = () => snapshot;
  return {
    load,
    set(next: readonly T[]) { items = next; tell(); },
    get: () => items,
    reset() { items = []; problem = ""; asked = false; tell(); },
    /** The list as it is, without asking for it. */
    useSeen: () => useSyncExternalStore(subscribe, read, read),
    /** The list, asked for the first time somewhere needs it. */
    useList() {
      useEffect(() => { if (!asked) void load(); }, []);
      return useSyncExternalStore(subscribe, read, read);
    },
  };
}

export const fontStore = list<UserFont>("/api/fonts", "fonts");
export const presetStore = list<Preset>("/api/presets", "presets");

setUserFontLoader((id) => fetchBytes(`/api/fonts/${id}/file`));

export async function uploadFont(file: File, name: string): Promise<UserFont> {
  const r = await send<{ font: UserFont }>(`/api/fonts?name=${encodeURIComponent(name)}`, { method: "POST", contentType: "application/octet-stream", body: file, timeoutMs: 180_000 });
  fontStore.set([...fontStore.get(), r.font]);
  return r.font;
}

export async function removeFont(id: string): Promise<void> {
  await api(`/api/fonts/${id}`, { method: "DELETE" });
  fontStore.set(fontStore.get().filter((f) => f.id !== id));
}

export async function savePreset(name: string, style: Record<string, unknown>): Promise<void> {
  const r = await api<{ preset: Preset }>("/api/presets", { method: "PUT", body: { name, style } });
  presetStore.set([...presetStore.get().filter((p) => p.id !== r.preset.id), r.preset].sort((a, b) => a.name.localeCompare(b.name)));
}

export async function removePreset(id: string): Promise<void> {
  await api(`/api/presets/${id}`, { method: "DELETE" });
  presetStore.set(presetStore.get().filter((p) => p.id !== id));
}
