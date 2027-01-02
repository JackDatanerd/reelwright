"use client";
// After an unreadable project has been restored or repaired, the file as it was, and the earlier copy of that time, are
// kept. This is where both can be had again.
import { useEffect, useState } from "react";
import { api } from "../../lib/api";

export interface SetAsideFiles { at: string; document: unknown; previous: unknown; previousSavedAt: string | null }

type Older = { id: number; at: string };
type Props = {
  path: string; disabled: boolean;
  download: (document_: unknown, filename: string) => void;
  /** Make the earlier copy the project, as one edit. Returns what to tell the person. */
  putBack: (copy: unknown) => Promise<string>;
};

/** The three things that can be done with one set-aside. Its files are fetched only when one of them is asked for. */
function Actions({ from, suffix, disabled, download, putBack, say }: Omit<Props, "path"> & { from: string; suffix: string; say: (what: string) => void }) {
  const [files, setFiles] = useState<SetAsideFiles | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (use: (f: SetAsideFiles) => unknown) => {
    if (busy) return;
    setBusy(true); say("");
    try {
      const got = files ?? await api<SetAsideFiles>(from);
      setFiles(got);
      await use(got);
    } catch { say("The set-aside files could not be fetched. Try again."); }
    finally { setBusy(false); }
  };
  const none = "There was no earlier copy to set aside.";
  return (
    <p>
      <button className="secondary" disabled={busy} onClick={() => void run((f) => download(f.document, `reelwright-set-aside-project${suffix}.json`))}>Download that file</button>{" "}
      <button className="secondary" disabled={busy} onClick={() => void run((f) => (f.previous ? download(f.previous, `reelwright-earlier-copy${suffix}.json`) : say(none)))}>Download the earlier copy</button>{" "}
      <button className="secondary" disabled={busy || disabled} onClick={() => void run(async (f) => say(f.previous ? await putBack(f.previous) : none))}>Put the earlier copy back</button>
    </p>
  );
}

export function SetAside({ path, disabled, download, putBack }: Props) {
  const [at, setAt] = useState<string | null>(null);
  const [older, setOlder] = useState<Older[]>([]);
  const [said, setSaid] = useState("");
  useEffect(() => {
    let live = true;
    // Only an offer: if it cannot be asked, the project opens as usual.
    void Promise.resolve(api<{ at?: unknown; older?: Older[] }>(`${path}/set-aside`)).then((r) => {
      if (live && typeof r?.at === "string") { setAt(r.at); setOlder(r.older ?? []); }
    }).catch(() => {});
    return () => { live = false; };
  }, [path]);
  if (!at) return null;
  const day = (when: string) => new Date(when).toLocaleDateString();
  const shared = { disabled, download, putBack, say: setSaid };
  return (
    <details className="help">
      <summary>A file that could not be read was set aside on {day(at)}</summary>
      <Actions from={`${path}/set-aside/files`} suffix="" {...shared} />
      {older.map((o, i) => (
        <div key={o.id}>
          <p>Set aside earlier, on {day(o.at)}:</p>
          <Actions from={`${path}/set-aside/files?older=${o.id}`} suffix={`-${i + 2}`} {...shared} />
        </div>
      ))}
      <p className="muted">Putting an earlier copy back replaces the project as it is now. Undo brings it back.</p>
      {said && <p role="status">{said}</p>}
    </details>
  );
}
