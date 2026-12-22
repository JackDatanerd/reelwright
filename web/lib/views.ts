// Session 12b: the three views of the editor. Split (everything) is the default.
export type View = "script" | "timeline" | "split";
export const VIEWS: readonly { id: View; label: string }[] = [
  { id: "script", label: "Script" }, { id: "timeline", label: "Timeline" }, { id: "split", label: "Split" },
];
export const DEFAULT_VIEW: View = "split";
/** The preview and the inspector are in every view. */
export const showsScript = (v: View): boolean => v !== "timeline";
export const showsTimeline = (v: View): boolean => v !== "script";
