import { CoreError } from "./errors";
import { DOCUMENT_LIMITS } from "./document";
import type { Project } from "./types";

// Session 7: choosing a template changes ONLY `captionStyle`. Tokens, break flags, clips and cuts are the
// very same objects afterwards, which is what makes "switch and switch back" safe (SPEC 7: styling never
// edits the transcript). The shape inside captionStyle belongs to @reelwright/templates; core only keeps it small and plain.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON with object keys sorted, so two styles that differ only in key order count as equal. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/**
 * A new project with a different caption style, version + 1, so it can be undone and autosaved like any edit.
 * The same project object comes back when nothing would change. Throws CoreError("bad_style") for a style
 * that is not a plain object or is too big to save.
 */
export function setCaptionStyle(p: Project, style: Record<string, unknown>): Project {
  if (!isRecord(style)) throw new CoreError("bad_style", "caption style must be an object");
  const json = JSON.stringify(style);
  if (json.length > DOCUMENT_LIMITS.maxCaptionStyleBytes) throw new CoreError("bad_style", "caption style is too big");
  if (canonical(style) === canonical(p.captionStyle)) return p;
  return { ...p, captionStyle: JSON.parse(json) as Record<string, unknown>, version: p.version + 1 };
}
