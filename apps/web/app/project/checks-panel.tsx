"use client";
import { useEffect, useRef } from "react";
import { summarize, type Check, type ExportLoudness, type PacingReport } from "@reelwright/core";
import { loudnessCheck } from "@reelwright/core";
import { clipping, histogram, lumaWaveform, type Frame } from "../../lib/frame-stats";

// Session 16 (SPEC 13.2): the checks, shown as rules with their numbers. No score, no prediction.

const MARK: Record<Check["status"], string> = { pass: "✓ Pass", fail: "✗ Fix", unknown: "? Not measured" };
const cls = (s: Check["status"]) => (s === "fail" ? "warn" : s === "unknown" ? "muted" : "");

export function CheckList({ checks, testId }: { checks: readonly Check[]; testId: string }) {
  return (
    <ul className="checks" data-testid={testId}>
      {checks.map((c) => (
        <li key={c.id} data-check={c.id} data-status={c.status}>
          <strong className={cls(c.status)}>{MARK[c.status]}</strong> {c.label}
          <div className="muted">{c.detail}</div>
        </li>
      ))}
    </ul>
  );
}

export interface ScopesState { state: "idle" | "reading" | "ok" | "unavailable"; frame: Frame | null; why: string }

/** Histogram (red, green, blue, luma) and luma waveform of one picture, drawn on two small canvases. */
export function Scopes({ scopes }: { scopes: ScopesState }) {
  const hist = useRef<HTMLCanvasElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const f = scopes.frame;
  useEffect(() => {
    const h = hist.current, w = wave.current;
    if (!f || !h || !w) return;
    const hc = h.getContext?.("2d"), wc = w.getContext?.("2d");
    if (!hc || !wc) return;
    const H = histogram(f);
    hc.clearRect(0, 0, h.width, h.height);
    const peak = Math.max(1, ...H.luma);
    const lines: Array<[number[], string]> = [[H.r, "rgb(255 90 90 / 0.8)"], [H.g, "rgb(90 220 120 / 0.8)"], [H.b, "rgb(100 140 255 / 0.8)"], [H.luma, "rgb(255 255 255 / 0.9)"]];
    for (const [bins, color] of lines) {
      hc.strokeStyle = color; hc.beginPath();
      bins.forEach((v, i) => { const x = (i / 255) * (h.width - 1), y = h.height - (v / peak) * (h.height - 2); if (i === 0) hc.moveTo(x, y); else hc.lineTo(x, y); });
      hc.stroke();
    }
    const W = lumaWaveform(f, w.width, w.height);
    const img = wc.createImageData(w.width, w.height);
    const top = Math.max(1, ...W.flat());
    for (let y = 0; y < w.height; y++) for (let x = 0; x < w.width; x++) {
      const v = Math.min(255, Math.round((W[y]![x]! / top) * 255 * 4));
      const i = (y * w.width + x) * 4; img.data[i] = 120; img.data[i + 1] = 255; img.data[i + 2] = 140; img.data[i + 3] = v;
    }
    wc.clearRect(0, 0, w.width, w.height);
    wc.putImageData(img, 0, 0);
  }, [f]);
  const clip = f ? clipping(f) : null;
  return (
    <div data-testid="scopes" data-state={scopes.state}>
      {scopes.state === "unavailable" && <p className="muted" role="status">{scopes.why}</p>}
      {scopes.state === "reading" && <p className="muted" role="status">Reading the picture…</p>}
      {f && (
        <>
          <canvas ref={hist} width={256} height={64} className="scope" aria-label="Histogram of the picture at the playhead: red, green, blue and brightness" data-testid="scope-histogram" />
          <canvas ref={wave} width={128} height={64} className="scope" aria-label="Brightness waveform of the picture at the playhead" data-testid="scope-waveform" />
        </>
      )}
      {clip && <p className="muted" data-testid="scope-clip">{(clip.black * 100).toFixed(1)}% of the picture is crushed to black, {(clip.white * 100).toFixed(1)}% is clipped to white.</p>}
    </div>
  );
}

export interface ChecksPanelProps {
  hook: readonly Check[];
  measuring: boolean;
  /** The measurements for the current first and last piece have been taken (whatever they found). */
  measuredDone: boolean;
  pacing: PacingReport | null;
  onGoTo: (ms: number) => void;
  /** Session 20: split 5 s into a long shot and punch in the rest. */
  onPunch?: ((startMs: number) => void) | undefined;
  preflight: readonly Check[];
  loudness: { loudness: ExportLoudness | null; stale: boolean } | null;
  scopes: ScopesState;
  readScopes: () => void;
  canReadScopes: boolean;
  /** Measure the video again (after a network problem, say). */
  onRemeasure?: (() => void) | undefined;
}

export function ChecksPanel({ hook, measuring, measuredDone, pacing, onGoTo, onPunch, preflight, loudness, scopes, readScopes, canReadScopes, onRemeasure }: ChecksPanelProps) {
  const h = summarize(hook);
  const p = summarize(preflight);
  const sound = loudnessCheck(loudness?.loudness ?? null);
  return (
    <section aria-label="Checks" data-testid="checks" data-measured={measuredDone ? "true" : "false"}>
      <h2>Checks</h2>
      <p className="muted">Rules with their numbers shown. They are not scores and they do not predict how a video will do.</p>

      <h3>Hook: the first 3 seconds</h3>
      <p role="status" data-testid="hook-summary">{h.pass} of {h.total} pass{h.fail > 0 ? `, ${h.fail} to fix` : ""}{h.unknown > 0 ? `, ${h.unknown} not measured` : ""}{measuring ? " (measuring…)" : ""}</p>
      <CheckList checks={hook} testId="hook-checks" />
      {onRemeasure && <div className="row"><button className="secondary" disabled={measuring} onClick={onRemeasure}>Measure again</button></div>}

      <h3>Pacing</h3>
      {pacing && pacing.shots > 0 ? (
        <div data-testid="pacing">
          <p>{pacing.shots} shot{pacing.shots === 1 ? "" : "s"}, {(pacing.meanShotMs / 1000).toFixed(1)} s on average.</p>
          {pacing.longShots.length === 0 ? <p className="muted">No shot keeps the same framing for more than 5 s.</p> : (
            <ul className="checks">
              {pacing.longShots.map((s) => (
                <li key={s.startMs} data-testid="long-shot">
                  <strong className="warn">✗ Fix</strong> Same framing for {(s.lengthMs / 1000).toFixed(1)} s, from {(s.startMs / 1000).toFixed(1)} s.
                  <div className="row">
                    <button className="secondary" onClick={() => onGoTo(s.startMs + 5000 > s.endMs ? s.startMs : s.startMs + 5000)}>Go to 5 s into it</button>
                    {onPunch && <button className="secondary" aria-label={`Change the framing 5 s into the shot at ${(s.startMs / 1000).toFixed(1)} s`} onClick={() => onPunch(s.startMs)}>Punch in from there</button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">This is a rule: a shot is a stretch with the same framing, and one over 5 s is flagged. It cannot tell whether a still shot is dull. “Punch in from there” splits the shot at the word 5 s in and changes how close the second part is; Undo takes it back. You can also cut in a different clip or move the crop in Framing. B-roll over a shot changes the picture too.</p>
        </div>
      ) : <p className="muted">Nothing on the timeline yet.</p>}

      <h3>Before you export</h3>
      <p role="status" data-testid="preflight-summary">{p.pass} of {p.total} pass{p.fail > 0 ? `, ${p.fail} to fix` : ""}{p.unknown > 0 ? `, ${p.unknown} not measured` : ""}</p>
      <CheckList checks={preflight} testId="preflight" />

      <h3>Sound</h3>
      <CheckList checks={[sound]} testId="sound-check" />
      {loudness?.stale && <p className="muted">That is from an export of an earlier version of the project. Export again to measure the current one.</p>}

      <h3>Scopes</h3>
      <div className="row"><button className="secondary" disabled={!canReadScopes || scopes.state === "reading"} onClick={readScopes}>Read the picture at the playhead</button></div>
      <Scopes scopes={scopes} />
    </section>
  );
}
