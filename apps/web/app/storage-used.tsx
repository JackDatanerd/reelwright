"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/exports";

const CHANGED = "rw-storage-changed";
/** Say that something was added or removed, so that every figure on screen is read again. */
export const storageChanged = () => window.dispatchEvent(new Event(CHANGED));

/** How much of the storage allowance is taken. Shows nothing if it cannot be read. `refresh`: change it to read again. */
export function StorageUsed({ refresh = "" }: { refresh?: string | number }) {
  const [s, setS] = useState<{ usedBytes: number; maxBytes: number } | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const again = () => setChanges((n) => n + 1);
    window.addEventListener(CHANGED, again);
    return () => window.removeEventListener(CHANGED, again);
  }, []);
  useEffect(() => {
    let live = true;
    api<{ usedBytes?: unknown; maxBytes?: unknown }>("/api/storage").then(
      (r) => { if (live && typeof r.usedBytes === "number" && typeof r.maxBytes === "number") setS({ usedBytes: r.usedBytes, maxBytes: r.maxBytes }); },
      () => {},
    );
    return () => { live = false; };
  }, [refresh, changes]);
  if (!s) return null;
  const size = (n: number) => (n === 0 ? "0 MB" : formatBytes(n));
  return <p className="muted" data-testid="storage-used">Storage used: {size(s.usedBytes)} of {size(s.maxBytes)}. Clips, music and finished videos all count.</p>;
}
