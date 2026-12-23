"use client";
// Session 20 (SPEC 13.7): highlight keywords and pop on stress. Words are marked by hand or from a rule's suggestions,
// which are reviewed before anything changes. Styling only: the transcript is never edited.
import { useMemo, useState } from "react";
import { REPEAT_AT, suggestEmphasis, type Project } from "@reelwright/core";
import { normalizeCaptionStyle, withEmphasis, type CaptionStyleSetting } from "@reelwright/templates";

const WHY = { number: "a number", name: "looks like a name", repeated: `said ${REPEAT_AT} times or more` } as const;
const SHOWN = 30;

export interface KeywordsPanelProps {
  project: Project;
  disabled: boolean;
  style: (next: CaptionStyleSetting) => void;
  mark: (tokenIds: string[], on: boolean) => void;
}

export function KeywordsPanel({ project, disabled, style, mark }: KeywordsPanelProps) {
  const [open, setOpen] = useState(false);
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const setting = normalizeCaptionStyle(project.captionStyle);
  const marked = useMemo(() => project.tokens.filter((t) => t.emphasis).map((t) => t.id), [project]);
  const all = useMemo(() => (open ? suggestEmphasis(project) : []), [open, project]);
  const shown = all.slice(0, SHOWN);
  const chosen = shown.filter((s) => !unticked.has(s.tokenId)).map((s) => s.tokenId);
  return (
    <div data-testid="keywords">
      <label className="check"><input type="checkbox" checked={setting.highlight !== false} onChange={(e) => style(withEmphasis(project.captionStyle, { highlight: e.currentTarget.checked }))} /> Highlight marked words</label>
      <label className="check"><input type="checkbox" checked={setting.popStress === true} onChange={(e) => style(withEmphasis(project.captionStyle, { popStress: e.currentTarget.checked }))} /> Pop on stress (as the word is spoken)</label>
      <p className="muted" data-testid="marked-count">{marked.length} {marked.length === 1 ? "word" : "words"} marked. To mark words yourself, pick them in the script and press “Mark as keyword”.</p>
      <div className="row">
        <button className="secondary" aria-expanded={open} disabled={disabled} onClick={() => { setOpen(!open); setUnticked(new Set()); }}>{open ? "Close suggestions" : "Suggest words"}</button>
        <button className="secondary" disabled={disabled || marked.length === 0} onClick={() => mark(marked, false)}>Clear all marks</button>
      </div>
      {open && !disabled && (shown.length === 0 ? <p className="muted">The rule finds no number, name or repeated word to suggest.</p> : (
        <div data-testid="keyword-review">
          <ul className="list" aria-label="Suggested words">
            {shown.map((s) => (
              <li key={s.tokenId}>
                <label><input type="checkbox" checked={!unticked.has(s.tokenId)} onChange={(e) => { const next = new Set(unticked); if (e.currentTarget.checked) next.delete(s.tokenId); else next.add(s.tokenId); setUnticked(next); }} /> “{s.text}” <span className="muted">{WHY[s.reason]}</span></label>
              </li>
            ))}
          </ul>
          {all.length > SHOWN && <p className="muted">And {all.length - SHOWN} more after these.</p>}
          <div className="row"><button disabled={chosen.length === 0} onClick={() => { mark(chosen, true); setOpen(false); }}>Mark {chosen.length} {chosen.length === 1 ? "word" : "words"}</button></div>
        </div>
      ))}
      <p className="muted">Suggestions come from a rule (numbers, capitalised names, repeated words), not from understanding what you said.</p>
    </div>
  );
}
