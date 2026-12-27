"use client";
import { useCallback, useEffect, useState } from "react";
import type { Template } from "@reelwright/templates";
import { ensureTemplateFont } from "./fonts";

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
