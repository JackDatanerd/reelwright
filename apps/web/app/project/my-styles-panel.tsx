"use client";
// Styles saved for use in any project, and the person's own font files.
import { useState } from "react";
import { normalizeCaptionStyle, withCustom, type CaptionStyleSetting } from "@reelwright/templates";
import { errorText, fontStore, presetStore, removeFont, removePreset, savePreset, uploadFont } from "../../lib/user-fonts";

interface Props {
  style: Record<string, unknown>;
  disabled: boolean;
  choose(next: CaptionStyleSetting): void;
}

/** Runs one request at a time and says what went wrong. */
function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem("");
    work().catch((e: unknown) => setProblem(errorText(e))).finally(() => setBusy(false));
  };
  return { busy, problem, run };
}

export function SavedStylesPanel({ style, disabled, choose }: Props) {
  const saved = presetStore.useList();
  const [name, setName] = useState("");
  const { busy, problem, run } = useWork();
  const clean = name.trim();
  const replaces = saved.items.some((p) => p.name === clean);
  return (
    <div data-testid="saved-styles">
      <p className="muted">Keep the captions&rsquo; whole look and use it in any project.</p>
      <div className="row">
        <input aria-label="Name for this style" placeholder="Name for this style" maxLength={40} value={name} disabled={disabled} onChange={(e) => setName(e.currentTarget.value)} />
        <button className="secondary" disabled={disabled || busy || !clean} onClick={() => run(async () => { await savePreset(clean, { ...normalizeCaptionStyle(style) }); setName(""); })}>
          {replaces ? "Replace saved style" : "Save style"}
        </button>
      </div>
      <ul className="list">
        {saved.items.map((p) => (
          <li className="row" key={p.id}>
            <span className="title-pick">{p.name}</span>
            <button className="secondary" disabled={disabled} aria-label={`Use ${p.name}`} onClick={() => choose(normalizeCaptionStyle(p.style))}>Use</button>
            <button className="secondary" disabled={busy} aria-label={`Delete ${p.name}`} onClick={() => run(() => removePreset(p.id))}>Delete</button>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="error">{problem}</p>}
      {/* Not an alert: a list that did not load is not something the person just did. */}
      {!problem && saved.problem && <p className="muted">Saved styles could not be loaded. {saved.problem}</p>}
    </div>
  );
}

export function MyFontsPanel({ style, disabled, choose }: Props) {
  const fonts = fontStore.useList();
  const { busy, problem, run } = useWork();
  const [tooBig, setTooBig] = useState(false);
  const add = (file: File) => run(async () => {
    const font = await uploadFont(file, file.name.replace(/\.(ttf|otf)$/iu, "").slice(0, 60) || "My font");
    choose(normalizeCaptionStyle(withCustom(style, { font: `u:${font.id}` })));
  });
  return (
    <div data-testid="my-fonts">
      <p className="muted">Add a .ttf or .otf file up to 5 MB. Upload only fonts you are allowed to use in videos. For bold, upload the bold file as its own font.</p>
      <label className="field">
        <span>{busy ? "Working…" : "Add a font"}</span>
        <input type="file" accept=".ttf,.otf,font/ttf,font/otf" disabled={disabled || busy}
          onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (!file) return; setTooBig(file.size > 5 * 1024 * 1024); if (file.size <= 5 * 1024 * 1024) add(file); }} />
      </label>
      <ul className="list">
        {fonts.items.map((f) => (
          <li className="row" key={f.id}>
            <span className="title-pick">{f.name}</span>
            <button className="secondary" disabled={disabled} aria-label={`Use ${f.name}`} onClick={() => choose(normalizeCaptionStyle(withCustom(style, { font: `u:${f.id}` })))}>Use</button>
            <button className="secondary" disabled={busy} aria-label={`Remove ${f.name}`}
              onClick={() => { if (window.confirm(`Remove ${f.name}? Projects using it will need another font before they can export.`)) run(() => removeFont(f.id)); }}>Remove</button>
          </li>
        ))}
      </ul>
      {(tooBig || problem) && <p role="alert" className="error">{tooBig ? "That file is over 5 MB." : problem}</p>}
      {!tooBig && !problem && fonts.problem && <p className="muted">Your fonts could not be loaded. {fonts.problem}</p>}
    </div>
  );
}
