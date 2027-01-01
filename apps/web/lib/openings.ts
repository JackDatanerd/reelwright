// Session 24: the parts of the Hook lab that need no React and no browser, so they can be tested alone. The two
// measuring helpers are also used by the editor's own Checks panel, so a card and the panel cannot disagree.
import { HOOK_CHECK_LIMITS, cutsOf, hookChecks, nearestBeat, type BrollSpan, type Caption, type Check, type HookInput, type OpeningChoice, type OpeningKind, type Project, type TimeMap } from "@reelwright/core";
import { explainExport, isLive, type ExportView } from "./exports";

export type Measured = Pick<HookInput, "faceFirstMs" | "faceCut" | "soundHitMs" | "motion" | "loop" | "why">;

export const BROLL_HIDES = "B-roll covers this part of the video, so the picture of the clip underneath was not measured.";

/** The picture checks read the clips' own video. Where B-roll covers that stretch they say "not measured" instead. */
export function visibleMeasured(measured: Measured, broll: readonly BrollSpan[], totalMs: number, endsOnCard = false): Measured {
  if (!broll.length) return measured;
  const over = (from: number, to: number) => broll.some((s) => s.start < to && s.end > from);
  const out: Measured = { ...measured, why: { ...measured.why } };
  const opening = over(0, HOOK_CHECK_LIMITS.motionGapMs + 1);
  if (over(0, HOOK_CHECK_LIMITS.faceByMs)) { delete out.faceFirstMs; delete out.faceCut; out.why!.face = BROLL_HIDES; }
  if (opening) { delete out.motion; out.why!.motion = BROLL_HIDES; }
  if (opening || (!endsOnCard && over(totalMs - 80, totalMs))) { delete out.loop; out.why!.loop = BROLL_HIDES; }
  return out;
}

/** How far the last cut is from a beat: undefined = no beats (no such check), null = no cut. */
export function lastCutOff(project: Project, timeMap: TimeMap, beats: readonly number[] | null): number | null | undefined {
  if (!beats) return undefined;
  const last = cutsOf(timeMap, project).at(-1);
  return last ? Math.abs(nearestBeat(beats, last.at)! - last.at) : null;
}

/** The hook checklist. A sound effect that hits earlier than anything in the clip's own sound is the first hit. */
export function hookList(i: { captions: readonly Caption[]; /** When speech starts (core firstVoiceMs). */ voiceStartMs: number | null; measured: Measured; firstEffectMs: number | undefined; lastCutOffMs: number | null | undefined }): Check[] {
  const effect = i.firstEffectMs !== undefined && i.firstEffectMs <= HOOK_CHECK_LIMITS.soundByMs ? i.firstEffectMs : undefined;
  return hookChecks({
    captionStartMs: i.captions[0]?.start ?? null,
    voiceStartMs: i.voiceStartMs,
    ...i.measured,
    ...(effect === undefined ? {} : { soundHitMs: Math.min(i.measured.soundHitMs ?? effect, effect) }),
    ...(i.lastCutOffMs === undefined ? {} : { lastCutOffMs: i.lastCutOffMs }),
  });
}

// ---- export all three ------------------------------------------------------------------------------------------

export type QueueState = "waiting" | "rendering" | "done" | "failed" | "not_started";
export interface QueueUpdate<K extends string = OpeningKind> { kind: K; state: QueueState; text?: string }

export interface QueueDeps<C extends { kind: string } = OpeningChoice> {
  /** Start one export. Throws an error carrying the API's `code`. `opening` echoes what the server took it to be. */
  start(choice: C): Promise<{ exportId: string; opening?: string }>;
  list(): Promise<ExportView[]>;
  sleep(): Promise<void>;
  cancelled(): boolean;
}

export const OLD_SERVER = "The server is an older version and started an ordinary export instead. Deploy the API Worker, then try again.";
/** After these nothing else can succeed, so the rest is not tried. */
const STOPS = new Set(["document_changed", "no_document", "network", "invalid_project"]);
/** The project can be saved again while the queue runs, so a start that was a version behind is asked again. */
const CHANGED_TRIES = 3;
const codeOf = (e: unknown): string => (typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" ? e.code : "network");

/**
 * Render the openings one after another: a project can hold one live export at a time. It runs in the browser, so
 * closing the tab stops what has not started.
 */
export async function runQueue<C extends { kind: string } = OpeningChoice>(choices: readonly C[], deps: QueueDeps<C>, on: (u: QueueUpdate<C["kind"]>) => void): Promise<void> {
  for (const c of choices) on({ kind: c.kind, state: "waiting" });
  let stopped = "";
  for (const choice of choices) {
    const kind = choice.kind;
    if (stopped) { on({ kind, state: "not_started", text: stopped }); continue; }
    let exportId = "";
    let changed = 0;
    while (!exportId) {
      if (deps.cancelled()) return;
      try {
        const r = await deps.start(choice);
        if (r.opening !== kind) { stopped = OLD_SERVER; on({ kind, state: "failed", text: OLD_SERVER }); break; }
        exportId = r.exportId;
      } catch (e) {
        const code = codeOf(e);
        // Another export of this project is running: wait for it, then start ours.
        if (code === "already_running") { on({ kind, state: "waiting", text: explainExport(code) }); await deps.sleep(); continue; }
        if (code === "document_changed" && ++changed < CHANGED_TRIES) { on({ kind, state: "waiting", text: "Waiting for your latest changes to be saved." }); await deps.sleep(); continue; }
        const text = code === "opening_unavailable" ? "This opening can no longer be built from the saved project." : explainExport(code);
        if (STOPS.has(code)) stopped = text;
        on({ kind, state: "failed", text });
        break;
      }
    }
    if (!exportId) continue;
    on({ kind, state: "rendering" });
    for (;;) {
      await deps.sleep();
      if (deps.cancelled()) return;
      let item: ExportView | undefined;
      try { item = (await deps.list()).find((e) => e.id === exportId); } catch { continue; } // ask again
      if (item && isLive(item)) continue;
      // Gone from the list means deleted with the project.
      on(item?.status === "done" ? { kind, state: "done" } : { kind, state: "failed", text: explainExport(item?.error) });
      break;
    }
  }
}
