import { useEffect, useRef } from "react";

/** Download links stop working after an hour: they are replaced well before that. */
export const LINK_MAX_AGE_MS = 45 * 60 * 1000;
const CHECK_MS = 30_000;

/**
 * Calls `again` once links fetched at `since` are old: on a timer, and as soon as a tab that was asleep is looked at.
 * A fetch that fails leaves `since` as it was, so it is tried again at the next check.
 */
export function useFreshLinks(since: number | null, again: () => void): void {
  const run = useRef(again);
  run.current = again;
  useEffect(() => {
    if (since === null) return;
    const check = () => { if (Date.now() - since >= LINK_MAX_AGE_MS) run.current(); };
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [since]);
}
