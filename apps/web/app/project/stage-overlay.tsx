"use client";
import { useRef } from "react";
import { ZONES, coveredRects, type CaptionBox, type PlatformZone, type ZoneId } from "@reelwright/templates";
import { frameRect, moveBox, resizeBox, toShares, nudgeBox, type Dir } from "../../lib/caption-box";

// Session 16: what sits on top of the preview. Both parts are drawn from data: the hatched areas from the dated zone
// table (templates/zones.ts, the same table the checks read), the caption frame from the stored box.

const pct = (n: number): string => `${Math.round(n * 10000) / 100}%`;

/** Safe zones: a row of toggle buttons. Pressing the pressed one turns the overlay off. */
export function ZoneSwitch({ zone, onChange }: { zone: ZoneId | null; onChange: (z: ZoneId | null) => void }) {
  return (
    <div className="zones" role="group" aria-label="Safe zones">
      <span className="muted">Safe zones</span>
      {ZONES.map((z) => (
        <button key={z.id} className="secondary" aria-pressed={zone === z.id} onClick={() => onChange(zone === z.id ? null : z.id)}
          title={`${z.basis} Checked on ${z.checkedOn}.`}>{z.label}</button>
      ))}
    </div>
  );
}

/** The hatched areas of one platform. `data-rect` carries the exact shares so a test can compare them with the table. */
export function ZoneOverlay({ zone }: { zone: PlatformZone }) {
  return (
    <div className="zone-overlay" data-testid="zone-overlay" data-zone={zone.id} aria-hidden="true">
      {coveredRects(zone).map((r, i) => (
        <div key={i} className="zone-rect" data-rect={[r.x, r.y, r.w, r.h].map((n) => Math.round(n * 10000) / 10000).join(",")}
          style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }} />
      ))}
      <span className="zone-label">{zone.label}: {zone.note}</span>
    </div>
  );
}

interface FrameProps {
  box: CaptionBox;
  /** Height of the block, as a share of the picture. */
  height: number;
  /** Top of the block, as a share of the picture (from the last drawing); null = centred on box.cy. */
  top: number | null;
  disabled: boolean;
  /** Keeps a box where captions can go (see holdBox). */
  hold?: (b: CaptionBox) => CaptionBox;
  /** Live while dragging: nothing is saved. */
  onDraft: (b: CaptionBox | null) => void;
  /** Once, when the drag ends or a key is pressed: one undo step. */
  /** `byKey`: from an arrow key, which repeats while held. */
  onCommit: (b: CaptionBox, byKey?: boolean) => void;
}

/** The caption's frame: drag it to move, drag its left or right edge to change how wide the text may be. */
export function CaptionFrame({ box, height, top, disabled, hold = (b) => b, onDraft, onCommit }: FrameProps) {
  const drag = useRef<{ mode: "move" | "left" | "right"; x: number; y: number; start: CaptionBox; last: CaptionBox; stage: DOMRect } | null>(null);
  const r = frameRect(box, height);
  const y = top ?? r.y;

  const begin = (mode: "move" | "left" | "right") => (e: React.PointerEvent<HTMLElement>) => {
    if (disabled || e.button !== 0) return;
    const stage = e.currentTarget.closest(".stage")?.getBoundingClientRect();
    if (!stage) return;
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* the pointer is gone or capture is unsupported: the drag still works while it stays over the frame */ }
    drag.current = { mode, x: e.clientX, y: e.clientY, start: box, last: box, stage };
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const { dx, dy } = toShares(e.clientX - d.x, e.clientY - d.y, d.stage);
    d.last = hold(d.mode === "move" ? moveBox(d.start, dx, dy) : resizeBox(d.start, d.mode, dx));
    onDraft(d.last);
  };
  const end = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    onDraft(null);
    // ONE commit for the whole drag (never one per pointer event), and none if nothing moved.
    if (d.last.cx !== d.start.cx || d.last.cy !== d.start.cy || d.last.w !== d.start.w) onCommit(d.last);
  };
  // The browser took the pointer (a system gesture, a call): the move was not finished, so nothing is saved.
  const cancel = () => { drag.current = null; onDraft(null); };
  const key = (e: React.KeyboardEvent<HTMLElement>) => {
    const dir: Dir | undefined = ({ ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" } as const)[e.key as "ArrowUp"];
    if (!dir || disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const next = hold(nudgeBox(box, dir, e.shiftKey ? 0.05 : 0.01));
    if (next.cx !== box.cx || next.cy !== box.cy || next.w !== box.w) onCommit(next, true);
  };

  return (
    <div className="caption-frame" data-testid="caption-box" data-box={`${box.cx},${box.cy},${box.w}`} role="group" aria-label="Caption box. Drag to move, or use the arrow keys."
      tabIndex={disabled ? -1 : 0} aria-disabled={disabled} data-disabled={disabled ? "true" : undefined}
      style={{ left: pct(r.x), top: pct(y), width: pct(r.w), height: pct(r.h) }}
      onPointerDown={begin("move")} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onKeyDown={key}>
      <span className="cb-handle left" data-testid="caption-box-left" role="presentation" onPointerDown={begin("left")} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} />
      <span className="cb-handle right" data-testid="caption-box-right" role="presentation" onPointerDown={begin("right")} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} />
    </div>
  );
}
