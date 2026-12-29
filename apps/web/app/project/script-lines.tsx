"use client";
// Session 18: the script as lines (one per clip): thumbnail, section label, move up/down or drag.
import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { LABEL_MAX, SECTION_LABELS, suggestLabels, type Project, type ScriptItem } from "@reelwright/core";

export interface ScriptLinesProps {
  project: Project;
  items: readonly ScriptItem[];
  thumbs: ReadonlyMap<string, string>;
  disabled: boolean;
  label: (labels: Record<string, string>) => void;
  reorder: (clipId: string, toIndex: number) => void;
  word: (item: ScriptItem, index: number) => ReactNode;
  /** Session 28: what the phone layout puts under a line. */
  actions?: ((clipId: string, at: number) => ReactNode) | undefined;
}

// Memoised: the editor redraws on every step of the playhead, and a long script is thousands of words.
export const ScriptLines = memo(function ScriptLines({ project, items, thumbs, disabled, label, reorder, word, actions }: ScriptLinesProps) {
  const [drag, setDrag] = useState<string | null>(null);
  const suggested = useMemo(() => suggestLabels(project), [project]);
  // Each line's words, worked out once per edit: searching the whole script once per line is quadratic.
  const byLine = useMemo(() => {
    const out = new Map<string, Array<[ScriptItem, number]>>();
    items.forEach((it, i) => { const line = out.get(it.clipId); if (line) line.push([it, i]); else out.set(it.clipId, [[it, i]]); });
    return out;
  }, [items]);
  const count = project.sequence.length;
  return (
    <div className="script">
      <datalist id="section-labels">{SECTION_LABELS.map((l) => <option key={l} value={l} />)}</datalist>
      {Object.keys(suggested).length > 0 && (
        <p className="row"><button className="secondary" disabled={disabled} onClick={() => label(suggested)}>Accept all suggested labels</button></p>
      )}
      {project.sequence.map((clip, at) => (
        <Fragment key={clip.id}>
          {clip.label && clip.label !== project.sequence[at - 1]?.label && <h3 className="section">{clip.label}</h3>}
          <div className="line" data-testid="line" data-clip={clip.id}
            onDragOver={(e) => { if (drag) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (drag) reorder(drag, at); setDrag(null); }}>
            <div className="line-head">
              {/* The number the command bar goes by. */}
              <span className="line-no" aria-hidden="true">{at + 1}</span>
              <span className="thumb" draggable={!disabled} title="Drag to move this line" onDragStart={(e) => { e.dataTransfer.setData("text/plain", clip.id); setDrag(clip.id); }} onDragEnd={() => setDrag(null)}>
                {thumbs.has(clip.id) ? <img src={thumbs.get(clip.id)} alt="" draggable={false} /> : "⠿"}
              </span>
              <input key={clip.label ?? ""} list="section-labels" aria-label={`Label of line ${at + 1}`} placeholder="Label" maxLength={LABEL_MAX} defaultValue={clip.label ?? ""} disabled={disabled}
                onBlur={(e) => label({ [clip.id]: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
              {suggested[clip.id] && <button className="secondary" disabled={disabled} aria-label={`Use suggested label ${suggested[clip.id]} for line ${at + 1}`} onClick={() => label({ [clip.id]: suggested[clip.id]! })}>{suggested[clip.id]}?</button>}
              <button className="secondary" disabled={disabled || at === 0} aria-label={`Move line ${at + 1} up`} onClick={() => reorder(clip.id, at - 1)}>↑</button>
              <button className="secondary" disabled={disabled || at === count - 1} aria-label={`Move line ${at + 1} down`} onClick={() => reorder(clip.id, at + 1)}>↓</button>
            </div>
            <div className="words">{(byLine.get(clip.id) ?? []).map(([it, i]) => <Fragment key={it.key}>{word(it, i)}</Fragment>)}</div>
            {actions?.(clip.id, at)}
          </div>
        </Fragment>
      ))}
    </div>
  );
});
