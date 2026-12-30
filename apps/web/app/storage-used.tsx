"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { formatBytes } from "../lib/exports";

const CHANGED = "rw-storage-changed";
/** Say that something was added or removed, so that every figure on screen is read again. */
export const storageChanged = () => window.dispatchEvent(new Event(CHANGED));

/** How much of the storage allowance is taken. Shows nothing if it cannot be read. `refresh`: change it to read again. */
export function StorageUsed({ refresh = "", projects = [] }: { refresh?: string | number; /** Named, to show what each one keeps. */ projects?: readonly { id: string; name: string }[] }) {
  const [s, setS] = useState<{ usedBytes: number; maxBytes: number; per: { projectId: string; bytes: number }[] } | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const again = () => setChanges((n) => n + 1);
    window.addEventListener(CHANGED, again);
    return () => window.removeEventListener(CHANGED, again);
  }, []);
  useEffect(() => {
    let live = true;
    api<{ usedBytes?: unknown; maxBytes?: unknown; projects?: { projectId: string; bytes: number }[] }>("/api/storage").then(
      (r) => { if (live && typeof r.usedBytes === "number" && typeof r.maxBytes === "number") setS({ usedBytes: r.usedBytes, maxBytes: r.maxBytes, per: Array.isArray(r.projects) ? r.projects : [] }); },
      () => {},
    );
    return () => { live = false; };
  }, [refresh, changes]);
  if (!s) return null;
  const size = (n: number) => (n === 0 ? "0 MB" : formatBytes(n));
  // Largest first: what to open when room is needed. (Just deleted files are held for up to an hour and are in the total only.)
  const per = s.per.filter((p) => p.bytes > 0).flatMap((p) => {
    const project = projects.find((x) => x.id === p.projectId);
    return project ? [{ ...project, bytes: p.bytes }] : [];
  }).sort((a, b) => b.bytes - a.bytes);
  return (
    <>
      <p className="muted" data-testid="storage-used">Storage used: {size(s.usedBytes)} of {size(s.maxBytes)}. Clips, music and finished videos all count.</p>
      {per.length > 0 && (
        <details className="muted" data-testid="storage-by-project">
          <summary>What is using it</summary>
          <ul>{per.map((p) => <li key={p.id}><a href={`/project?id=${p.id}`}>{p.name}</a>: {size(p.bytes)}</li>)}</ul>
        </details>
      )}
    </>
  );
}
