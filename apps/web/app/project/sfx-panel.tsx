"use client";
// Session 23 (SPEC 13.9): sound effects, placed on cuts or beats.
import { useState } from "react";
import { BUILTIN_LICENCE, BUILTIN_SFX, LICENCE_MAX, MAX_SFX, SFX_GAIN_DB, SFX_MAX_MS, type BuiltinSfx, type NewSound, type Project, type Sfx, type SfxPlacement } from "@reelwright/core";
import { SFX_NAME, isShort, type SoundFile } from "../../lib/sfx";

export interface CutChoice { clipId: string; wordId: string; atMs: number; word: string }

export interface SfxPanelProps {
  project: Project;
  files: readonly SoundFile[];
  cuts: readonly CutChoice[];
  /** The beat nearest the playhead; null when there is no beat. */
  beatMs: number | null;
  placed: readonly SfxPlacement[];
  lost: readonly Sfx[];
  /** Ids of beat sounds that are no longer on a beat of the track. */
  offBeat: ReadonlySet<string>;
  disabled: boolean;
  /** Find the hit point of an uploaded file; null when it could not be read. */
  findHit: (assetId: string) => Promise<number | null>;
  /** `hitUnread`: the file could not be read, so its hit point is 0 and the person must be told. */
  add: (sound: NewSound, where: CutChoice[] | { beatMs: number } | { start: true }, gainDb: number, hitUnread?: boolean) => void;
  change: (id: string, c: { gainDb?: number; hitMs?: number; licence?: string }) => void;
  remove: (id: string) => void;
  goTo: (ms: number) => void;
  problem: string;
}

const secs = (ms: number) => (ms / 1000).toFixed(2);

export function SfxPanel({ project, files, cuts, beatMs, placed, lost, offBeat, disabled, findHit, add, change, remove, goTo, problem }: SfxPanelProps) {
  const uploads = files.filter(isShort);
  const [pick, setPick] = useState<string>("builtin:hit");
  const chosen = pick.startsWith("builtin:") || uploads.some((f) => `asset:${f.id}` === pick) ? pick : "builtin:hit";
  const assetId = chosen.startsWith("asset:") ? chosen.slice(6) : null;
  const [licences, setLicences] = useState<Record<string, string>>({});
  const [cutKey, setCutKey] = useState("");
  const [gain, setGain] = useState(-6);
  const [busy, setBusy] = useState(false);
  const used = assetId ? project.sfx?.find((s) => s.assetId === assetId) : undefined;
  const licence = assetId ? licences[assetId] ?? used?.licence ?? "" : "";
  const keyOf = (c: CutChoice) => `${c.clipId} ${c.wordId}`;
  const cut = cuts.find((c) => keyOf(c) === cutKey) ?? cuts[0];
  const full = (project.sfx?.length ?? 0) >= MAX_SFX;
  const blocked = disabled || busy || full || (assetId !== null && !licence.trim());

  const place = async (where: CutChoice[] | { beatMs: number } | { start: true }) => {
    if (assetId === null) { add({ builtin: chosen.slice(8) as BuiltinSfx }, where, gain); return; }
    let hitMs = used?.hitMs;
    let unread = false;
    if (hitMs === undefined) {
      setBusy(true);
      const found = await findHit(assetId);
      setBusy(false);
      unread = found === null;
      hitMs = found ?? 0;
    }
    add({ assetId, licence, hitMs }, where, gain, unread);
  };

  const nameOf = (s: Sfx) => (s.builtin ? SFX_NAME[s.builtin] : files.find((f) => f.id === s.assetId)?.filename ?? "A sound file");
  const rows = [...placed.map((p) => ({ s: p.sfx, at: p.atMs as number | null, onCut: p.cut })), ...lost.map((s) => ({ s, at: null, onCut: s.anchor.on === "cut" }))];
  const where = (s: Sfx, onCut: boolean) => (s.anchor.on === "start" ? "at the start" : onCut ? "on a cut" : "on a beat");

  return (
    <>
      <div className="field"><label htmlFor="sfx-sound">Effect</label>
        <select id="sfx-sound" value={chosen} onChange={(e) => setPick(e.currentTarget.value)}>
          {BUILTIN_SFX.map((n) => <option key={n} value={`builtin:${n}`}>{SFX_NAME[n]} (built in)</option>)}
          {uploads.map((f) => <option key={f.id} value={`asset:${f.id}`}>{f.filename}</option>)}
        </select></div>
      {assetId === null
        ? <p className="muted">{BUILTIN_LICENCE}</p>
        : <div className="field"><label htmlFor="sfx-licence">Source and licence</label>
            <input id="sfx-licence" type="text" maxLength={LICENCE_MAX} value={licence} placeholder="e.g. CC0, from freesound.org" onChange={(e) => { const v = e.currentTarget.value; setLicences((l) => ({ ...l, [assetId]: v })); }} /></div>}
      {uploads.length === 0 && <p className="muted">Your own sounds: upload a file of at most {SFX_MAX_MS / 1000} s under Music in the Media tab.</p>}
      <div className="field"><label htmlFor="sfx-level">Effect level <span className="muted">{gain} dB</span></label>
        <input id="sfx-level" type="range" min={SFX_GAIN_DB[0]} max={SFX_GAIN_DB[1]} step={1} value={gain} onChange={(e) => setGain(Number(e.currentTarget.value))} /></div>
      {cut
        ? <>
            <div className="field"><label htmlFor="sfx-cut">Cut</label>
              <select id="sfx-cut" value={keyOf(cut)} onChange={(e) => setCutKey(e.currentTarget.value)}>
                {cuts.map((c, i) => <option key={keyOf(c)} value={keyOf(c)}>Cut {i + 1} at {secs(c.atMs)} s, {c.word ? `after “${c.word}”` : "after a pause"}</option>)}
              </select></div>
            <div className="row">
              <button className="secondary" disabled={blocked} onClick={() => void place([cut])}>Put on this cut</button>
              <button className="secondary" disabled={blocked} onClick={() => void place([...cuts])}>Put on every cut</button>
            </div>
          </>
        : <p className="muted">There are no cuts yet.</p>}
      <div className="row">
        <button className="secondary" disabled={blocked} onClick={() => void place({ start: true })}>Put at the start of the video</button>
      </div>
      <div className="row">
        <button className="secondary" disabled={blocked || beatMs === null} onClick={() => beatMs !== null && void place({ beatMs })}>Put on the beat at the playhead{beatMs === null ? "" : ` (${secs(beatMs)} s)`}</button>
      </div>
      {beatMs === null && <p className="muted">Beats need a music track with a steady beat.</p>}
      {full && <p className="warn">A project can hold {MAX_SFX} sound effects.</p>}
      {problem && <p className="error" role="alert">{problem}</p>}
      <ul className="list sfx-list" aria-label="Sound effects in this project">
        {rows.map(({ s, at, onCut }, i) => {
          const name = `Effect ${i + 1}`;
          return (
            <li key={s.id} aria-label={name}>
              <span><strong>{nameOf(s)}</strong> {where(s, onCut)}</span>
              {at === null
                ? <span className="warn">Not played: its {onCut ? "cut is gone" : "time is past the end of the video"}.</span>
                : <span className="muted">at {secs(at)} s</span>}
              {offBeat.has(s.id) && <span className="warn">No longer on a beat of this music.</span>}
              <span className="row">
                <label>Level (dB) <input key={`g${s.gainDb}`} type="number" min={SFX_GAIN_DB[0]} max={SFX_GAIN_DB[1]} defaultValue={s.gainDb} disabled={disabled} aria-label={`${name}: level in dB`}
                  onBlur={(e) => { const v = e.currentTarget.value; if (v === "") e.currentTarget.value = String(s.gainDb); else change(s.id, { gainDb: Number(v) }); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>
                {s.assetId !== undefined && <label>Hit point (ms) <input key={`h${s.hitMs}`} type="number" min={0} max={SFX_MAX_MS} step={5} defaultValue={s.hitMs} disabled={disabled} aria-label={`${name}: hit point in ms`}
                  onBlur={(e) => { const v = e.currentTarget.value; if (v === "") e.currentTarget.value = String(s.hitMs); else change(s.id, { hitMs: Number(v) }); }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>}
              </span>
              {s.assetId !== undefined && <label>Licence <input key={`l${s.licence}`} type="text" maxLength={LICENCE_MAX} defaultValue={s.licence} disabled={disabled} aria-label={`${name}: source and licence`}
                onBlur={(e) => { const typed = e.currentTarget.value.trim(); if (!typed) { e.currentTarget.value = s.licence ?? ""; return; } setLicences((l) => { const { [s.assetId!]: _old, ...rest } = l; return rest; }); change(s.id, { licence: typed }); }}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>}
              <span className="row">
                <button className="secondary" disabled={at === null} onClick={() => at !== null && goTo(Math.max(0, at - 1000))}>Go to {name}</button>
                <button className="secondary" disabled={disabled} onClick={() => remove(s.id)}>Remove {name}</button>
              </span>
            </li>
          );
        })}
      </ul>
      {rows.length > 0 && <p className="muted">An effect's hit point lands on the mark; changing an uploaded file's hit point changes it wherever that file is used. Effects are not lowered under speech; loudness is set after they are added.</p>}
    </>
  );
}
