"use client";
// The look of single words: pick them in the script, then colour, enlarge or underline just those.
import { setWordLook, WORD_SCALE, type HistoryMerge, type Project, type WordLookChange } from "@reelwright/core";

export function WordLookPanel({ project, tokenIds, disabled, apply }: {
  project: Project;
  /** The words picked in the script. */
  tokenIds: readonly string[];
  disabled: boolean;
  apply: (next: Project, merge?: HistoryMerge) => void;
}) {
  const ids = new Set(tokenIds);
  const picked = project.tokens.filter((t) => ids.has(t.id));
  const none = picked.length === 0;
  const first = picked[0]?.look;
  const all = (k: "bold" | "italic" | "underline") => !none && picked.every((t) => t.look?.[k]);
  const off = disabled || none;
  const set = (change: WordLookChange | null, key?: string) =>
    apply(setWordLook(project, tokenIds, change), key ? { key: `word-look-${key}-${tokenIds[0]}`, at: Date.now() } : undefined);
  const colour = (label: string, k: "color" | "bg", fallback: string) => (
    <label className="colourfield">
      <input type="color" value={first?.[k] ?? fallback} disabled={off} onChange={(e) => set({ [k]: e.currentTarget.value }, k)} />
      <span>{label}</span>
    </label>
  );
  const styled = project.tokens.filter((t) => t.look).length;
  return (
    <div data-testid="word-look">
      <p className="muted">{none ? "Pick one word or more in the script to give them their own look." : `${picked.length} ${picked.length === 1 ? "word" : "words"} picked.`}{styled ? ` ${styled} ${styled === 1 ? "word has" : "words have"} a look of their own.` : ""}</p>
      <div className="row">
        {colour("Word colour", "color", "#ffd60a")}
        {colour("Highlight", "bg", "#7c3aed")}
      </div>
      <div className="row" role="group" aria-label="Style of the picked words">
        {(["bold", "italic", "underline"] as const).map((k) => (
          <button key={k} className="secondary" aria-pressed={all(k)} disabled={off} onClick={() => set({ [k]: all(k) ? null : true })}>{k[0]!.toUpperCase() + k.slice(1)}</button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="word-scale">Size <span className="muted">{Math.round((first?.scale ?? 1) * 100)}%</span></label>
        <input id="word-scale" type="range" min={WORD_SCALE.min * 100} max={WORD_SCALE.max * 100} step={5} value={Math.round((first?.scale ?? 1) * 100)} disabled={off}
          onChange={(e) => set({ scale: Number(e.currentTarget.value) / 100 }, "scale")} />
      </div>
      <button className="secondary" disabled={off || !picked.some((t) => t.look)} onClick={() => set(null)}>Back to the captions' look</button>
    </div>
  );
}
