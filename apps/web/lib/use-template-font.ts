"use client";
import { useCallback, useEffect, useState } from "react";
import type { Template } from "@reelwright/templates";
import { ensureEmojiFont, ensureTemplateFont } from "./fonts";

/** Loads the font of the chosen template. `epoch` goes up each time a font becomes ready, so the canvas redraws with it. */
export function useTemplateFont(t: Template): { epoch: number; problem: boolean; retry: () => void } {
  const [state, setState] = useState({ epoch: 0, problem: false });
  const [attempt, setAttempt] = useState(0);
  const { family, weight } = t.font;
  useEffect(() => {
    let live = true;
    void ensureTemplateFont(t).then((ok) => { if (live) setState((s) => ({ epoch: s.epoch + 1, problem: !ok })); });
    return () => { live = false; };
    // The font is identified by family and weight, not by the template object.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family, weight, attempt]);
  const retry = useCallback(() => { setState((s) => ({ ...s, problem: false })); setAttempt((n) => n + 1); }, []);
  return { ...state, retry };
}

/** Loads the emoji face once it is needed. `epoch` goes up when it is ready. */
export function useEmojiFont(needed: boolean): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    if (!needed) return;
    let live = true;
    void ensureEmojiFont().then((ok) => { if (live && ok) setEpoch((n) => n + 1); });
    return () => { live = false; };
  }, [needed]);
  return epoch;
}

/** Loads every face these looks need (titles, bold words). `epoch` goes up as they become ready. */
export function useFonts(templates: readonly Template[]): number {
  const [epoch, setEpoch] = useState(0);
  const wanted = [...new Set(templates.map((t) => `${t.font.family}/${t.font.weight}`))].sort().join();
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    for (const t of templates) void ensureTemplateFont(t).then((ok) => { if (live && ok) setEpoch((n) => n + 1); });
    return () => { live = false; };
    // The faces are named by `wanted`, not by the objects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  return epoch;
}
