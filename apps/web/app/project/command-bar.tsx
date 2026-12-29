"use client";
// Session 25 (SPEC 13.11): Ctrl/Cmd+K. Type or speak, review the list of changes, apply them as one undo step.
// Nothing changes until "Apply". The panel stays mounted while closed, so a preview can come back to its list.
import { useEffect, useMemo, useRef, useState } from "react";
import { applyCommands, commandContext, describeCommand, type Command, type Project } from "@reelwright/core";
import { TEMPLATES } from "@reelwright/templates";
import { COMMAND_MAX_CHARS, commandError, record, requestPlan, sendVoice, type Recording } from "../../lib/command";

export interface CommandPlan { of: Project; operations: Command[]; off: ReadonlySet<number> }

export function CommandBar({ open, projectId, project, saved, savedVersion, onClose, onPreview, onApply }: {
  open: boolean; projectId: string; project: Project; saved: boolean; savedVersion: () => number | null;
  onClose: () => void; onPreview: (next: Project) => void; onApply: (next: Project, count: number) => void;
}) {
  const [text, setText] = useState("");
  const [plan, setPlan] = useState<CommandPlan | null>(null);
  const [busy, setBusy] = useState<"" | "asking" | "listening" | "writing">("");
  const [problem, setProblem] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const recording = useRef<Recording | null>(null);
  /** Changes when the bar closes, so a microphone that is only granted afterwards is let go at once. */
  const listening = useRef(0);
  const latest = useRef(project);
  latest.current = project;

  // A list belongs to the project it was made for: after any edit its line numbers may mean something else.
  const current = plan && plan.of === project ? plan : null;
  const chosen = useMemo(() => (current ? current.operations.filter((_, i) => !current.off.has(i)) : []), [current]);
  const result = useMemo(() => (current ? applyCommands(current.of, chosen) : null), [current, chosen]);
  const remarkOn = (c: Command) => { const o = result?.outcomes.find((x) => x.command === c); return o?.why ?? o?.note; };
  // The bar covers the script, so each change that names a line shows how that line begins.
  const lineTexts = useMemo(() => { const c = current && commandContext(current.of, TEMPLATES); return c && c.ok ? c.context.lines.map((l) => l.text) : []; }, [current]);
  const begins = (c: Command) => {
    const words = "line" in c && c.line !== undefined ? (lineTexts[c.line - 1] ?? "").split(" ").filter(Boolean) : [];
    return words.length ? `Line ${(c as { line: number }).line}: “${words.slice(0, 6).join(" ")}${words.length > 6 ? "…" : ""}”` : "";
  };
  const count = result ? result.outcomes.filter((o) => o.changed).length : 0;

  const scrim = useRef<HTMLDivElement | null>(null);
  // While it is open, nothing behind it can be reached; on closing, focus goes back to where it was.
  useEffect(() => {
    if (!open) return;
    const from = document.activeElement as HTMLElement | null;
    const behind = [...(scrim.current?.parentElement?.children ?? [])].filter((el) => el !== scrim.current && !el.hasAttribute("inert"));
    for (const el of behind) el.setAttribute("inert", "");
    input.current?.focus();
    return () => { for (const el of behind) el.removeAttribute("inert"); if (from?.isConnected) from.focus(); };
  }, [open]);
  useEffect(() => { if (!open) { listening.current++; recording.current?.cancel(); recording.current = null; setBusy((b) => (b === "listening" ? "" : b)); } }, [open]);
  useEffect(() => () => { listening.current++; recording.current?.cancel(); }, []);

  const send = async () => {
    const command = text.trim();
    const version = savedVersion();
    if (!command || busy || !saved || version === null) return;
    const of = project;
    setBusy("asking"); setProblem(""); setPlan(null);
    try {
      const operations = await requestPlan(projectId, command, version, of);
      if (latest.current !== of) setProblem("The project changed while asking. Send it again.");
      else if (!operations.length) setProblem("That isn't something the command bar can do.");
      else setPlan({ of, operations, off: new Set() });
    } catch (e) { setProblem(commandError(e)); }
    setBusy("");
  };

  const speak = async () => {
    if (busy === "listening") { recording.current?.stop(); return; }
    if (busy) return;
    setProblem("");
    try {
      setBusy("listening");
      const mine = ++listening.current;
      const started = await record((audio) => {
        recording.current = null;
        setBusy("writing");
        sendVoice(projectId, audio)
          .then((heard) => { if (heard) { setText(heard); setPlan(null); } else setProblem("No words were heard."); })
          .catch((e) => setProblem(commandError(e)))
          .finally(() => { setBusy(""); input.current?.focus(); });
      });
      if (mine !== listening.current) { started.cancel(); return; }
      recording.current = started;
    } catch { setBusy(""); setProblem("The microphone is not available. Allow it in the browser, or type."); }
  };

  return (
    <div className="command-scrim" ref={scrim} hidden={!open} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="command" role="dialog" aria-modal="true" aria-label="Command bar" onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <form className="row" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <input ref={input} aria-label="What should change?" placeholder="What should change? e.g. cut the fillers" maxLength={COMMAND_MAX_CHARS} value={text}
            onChange={(e) => { setText(e.target.value); setPlan(null); setProblem(""); }} />
          <button type="button" className="secondary" aria-pressed={busy === "listening"} disabled={busy === "asking" || busy === "writing"} onClick={() => void speak()}>{busy === "listening" ? "Stop" : "Speak"}</button>
          <button type="submit" disabled={!text.trim() || !!busy || !saved}>Send</button>
        </form>
        <p className="muted" role="status">
          {busy === "asking" ? "Working out the changes…" : busy === "listening" ? "Listening (up to 15 seconds)…" : busy === "writing" ? "Writing down what you said…" : !saved ? "Waiting for your changes to be saved." : problem || (plan && !current ? "The project changed, so that list no longer applies." : "Your script and a few settings are sent to the model. Nothing changes until you apply.")}
        </p>
        {current && (
          <>
            <ul className="command-list">
              {current.operations.map((c, i) => (
                <li key={i}>
                  <label>
                    <input type="checkbox" checked={!current.off.has(i)} onChange={() => { const off = new Set(current.off); if (!off.delete(i)) off.add(i); setPlan({ ...current, off }); }} />
                    <span>{describeCommand(c, TEMPLATES)}{remarkOn(c) && <span className="muted"> — {remarkOn(c)}</span>}{begins(c) && <span className="muted command-line">{begins(c)}</span>}</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="row">
              <button disabled={!result?.changed} onClick={() => { onApply(result!.project, count); setPlan(null); setText(""); }}>Apply</button>
              <button className="secondary" disabled={!result?.changed} onClick={() => onPreview(result!.project)}>Preview</button>
              <button className="secondary" onClick={() => setPlan(null)}>Discard</button>
            </div>
          </>
        )}
        <button type="button" className="secondary command-close" onClick={onClose}>Close (Esc)</button>
      </div>
    </div>
  );
}
