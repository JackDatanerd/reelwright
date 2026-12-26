"use client";
import { useSyncExternalStore } from "react";

/** Session 28: below this width the editor is the phone layout. globals.css uses the same figure. */
export const PHONE_QUERY = "(max-width: 699px)";

function list(): MediaQueryList | null {
  try { return window.matchMedia(PHONE_QUERY); } catch { return null; }
}
const subscribe = (on: () => void) => {
  const mq = list();
  mq?.addEventListener("change", on);
  return () => mq?.removeEventListener("change", on);
};
/** False on the server and where the browser cannot say, so the desktop editor is the default. */
export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, () => list()?.matches ?? false, () => false);
}
