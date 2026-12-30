"use client";
// After an unreadable project has been restored or repaired, the file as it was, and the earlier copy of that time, are
// kept. This is where both can be had again.
import { useEffect, useState } from "react";
import { api } from "../../lib/api";

export interface SetAsideFiles { at: string; document: unknown; previous: unknown; previousSavedAt: string | null }

export function SetAside({ path, disabled, download, putBack }: {
  path: string; disabled: boolean;
  download: (document_: unknown, filename: string) => void;
  /** Make the earlier copy the project, as one edit. Returns what to tell the person. */
  putBack: (copy: unknown) => Promise<string>;
}) {
  const [at, setAt] = useState<string | null>(null);
  const [files, setFiles] = useState<SetAsideFiles | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    let live = true;
    // Only an offer: if it cannot be asked, the project opens as usual.
    void Promise.resolve(api<{ at?: unknown }>(`${path}/set-aside`)).then((r) => { if (live && typeof r?.at === "string") setAt(r.at); }).catch(() => {});
    return () => { live = false; };
  }, [path]);
  if (!at) return null;
  const run = async (use: (f: SetAsideFiles) => unknown) => {
    if (busy) return;
    setBusy(true); setSaid("");
    try {
      const got = files ?? await api<SetAsideFiles>(`${path}/set-aside/files`);
      setFiles(got);
      await use(got);
    } catch { setSaid("The set-aside files could not be fetched. Try again."); }
    finally { setBusy(false); }
  };
  const none = "There was no earlier copy to set aside.";
  return (
    <details className="help">
      <summary>A file that could not be read was set aside on {new Date(at).toLocaleDateString()}</summary>
      <p>
        <button className="secondary" disabled={busy} onClick={() => void run((f) => download(f.document, "reelwright-set-aside-project.json"))}>Download that file</button>{" "}
        <button className="secondary" disabled={busy} onClick={() => void run((f) => (f.previous ? download(f.previous, "reelwright-earlier-copy.json") : setSaid(none)))}>Download the earlier copy</button>{" "}
        <button className="secondary" disabled={busy || disabled} onClick={() => void run(async (f) => setSaid(f.previous ? await putBack(f.previous) : none))}>Put the earlier copy back</button>
      </p>
      <p className="muted">Putting the earlier copy back replaces the project as it is now. Undo brings it back.</p>
      {said && <p role="status">{said}</p>}
    </details>
  );
}
