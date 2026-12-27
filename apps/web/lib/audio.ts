// Sound in the preview on phones. iOS does not let a page set a media element's volume (so music could not be turned
// down or ducked), and it only starts sound from inside a tap. So there the music goes through Web Audio, and the
// context and the parked media elements are readied on the first tap or key press.

let shared: { ctx: AudioContext; make: typeof AudioContext } | null = null;

/** The page's one audio context; null where Web Audio is missing. */
export function audioContext(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  if (!shared || shared.make !== AudioContext || shared.ctx.state === "closed") shared = { ctx: new AudioContext(), make: AudioContext };
  return shared.ctx;
}

/** True where setting `volume` does nothing (iOS). */
export function volumeLocked(): boolean {
  if (typeof document === "undefined") return false;
  const probe = document.createElement("audio");
  try { probe.volume = 0.5; } catch { return true; }
  return probe.volume !== 0.5;
}

const gains = new WeakMap<HTMLMediaElement, GainNode>();

/**
 * Where volume is locked, send the element through a gain node. Call before giving it a source: a file from another
 * origin is silent through Web Audio unless it was asked for with CORS.
 */
export function routeThroughGain(el: HTMLMediaElement): void {
  if (gains.has(el) || !volumeLocked()) return;
  const ctx = audioContext();
  if (!ctx) return;
  el.crossOrigin = "anonymous";
  const gain = ctx.createGain();
  ctx.createMediaElementSource(el).connect(gain);
  gain.connect(ctx.destination);
  gains.set(el, gain);
}

export function setLevel(el: HTMLMediaElement, level: number): void {
  const gain = gains.get(el);
  if (gain) gain.gain.value = level; else el.volume = level;
}

const waiting = new Set<HTMLMediaElement>();
const opened = new WeakSet<HTMLMediaElement>();
let listening = false;

function onGesture(): void {
  const locked = volumeLocked();
  // Play sound even with the ringer switch off, as the video element does (Safari 16.4+).
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (locked && session) session.type = "playback";
  const ctx = locked ? audioContext() : shared?.ctx;
  if (ctx && ctx.state !== "running" && ctx.state !== "closed") void ctx.resume()?.catch(() => {});
  if (!locked) return;
  for (const el of waiting) {
    if (opened.has(el) || !el.paused || el.ended) continue; // play() on an ended element starts it over
    opened.add(el);
    // A play() or load() made inside the tap lets this element start by itself later.
    if (el.getAttribute("src")) { const p = el.play(); el.pause(); void p?.catch(() => {}); } else el.load();
  }
}

/** Ready this element on the next tap or key press. Returns a function that forgets it. */
export function unlockOnGesture(el: HTMLMediaElement): () => void {
  waiting.add(el);
  if (!listening && typeof document !== "undefined") {
    listening = true;
    for (const type of ["touchend", "click", "keydown"]) document.addEventListener(type, onGesture, true);
  }
  return () => { waiting.delete(el); };
}
