"use client";
import { useSyncExternalStore } from "react";

/** A Mac (or an iPad with a keyboard): its "delete" key sends Backspace, and Cmd does what Ctrl does elsewhere. */
export function isMac(): boolean {
  return typeof navigator !== "undefined" && /^(Mac|iPhone|iPad|iPod)/.test(navigator.platform ?? "");
}
const never = () => () => {};
/** For what is written on screen: false while the page is prerendered. */
export const useMac = (): boolean => useSyncExternalStore(never, isMac, () => false);
