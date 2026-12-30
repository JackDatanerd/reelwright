import { overlayProblems } from "./broll";
import { CoreError } from "./errors";
import { OTHER_RATIOS } from "./ratio";
import { keysProblem } from "./reframe";
import { sfxProblems } from "./sfx";
import { speedProblem } from "./speed";
import type { Clip, Project, Token } from "./types";

/** How far a clip's span may reach into the word next to it, to carry the padding of a cut (the time map's CUT_PADDING_MS). */
const SPAN_REACH_MS = 40;

/**
 * What is wrong with one line. `index` says where each id stands in `tokens`, so that many lines can be checked against
 * the same words without reading them all again.
 */
export function clipProblems(tokens: readonly Token[], index: ReadonlyMap<string, number>, c: Clip): string[] {
  const issues: string[] = [];
  const a = index.get(c.firstTokenId);
  const b = index.get(c.lastTokenId);
  if (a === undefined) issues.push(`clip ${c.id}: unknown first token ${c.firstTokenId}`);
  if (b === undefined) issues.push(`clip ${c.id}: unknown last token ${c.lastTokenId}`);
  if (a === undefined || b === undefined) return issues;
  if (a > b) {
    issues.push(`clip ${c.id}: first token is after last token`);
    return issues;
  }
  for (let i = a; i <= b; i++) {
    if (tokens[i]!.assetId !== c.assetId) {
      issues.push(`clip ${c.id}: token ${tokens[i]!.id} is not from asset ${c.assetId}`);
      break;
    }
  }
  // Session 12: the span may reach into the silence next to the clip's own tokens, and SPAN_REACH_MS into the word
  // after that silence (the padding of a cut that a split keeps).
  const firstTok = tokens[a]!;
  const lastTok = tokens[b]!;
  let before = 0;
  for (let i = a - 1; i >= 0 && tokens[i]!.assetId === c.assetId; i--) {
    if (tokens[i]!.kind === "word") { before = Math.max(0, tokens[i]!.end - SPAN_REACH_MS); break; }
  }
  let after = lastTok.end;
  for (let i = b + 1; i < tokens.length && tokens[i]!.assetId === c.assetId; i++) {
    if (tokens[i]!.kind === "word") { after = tokens[i]!.start + SPAN_REACH_MS; break; }
    after = tokens[i]!.end;
  }
  if (c.spanStart !== undefined && (!Number.isInteger(c.spanStart) || c.spanStart > firstTok.start || c.spanStart < before)) issues.push(`clip ${c.id}: spanStart is outside the silence before the clip`);
  if (c.spanEnd !== undefined && (!Number.isInteger(c.spanEnd) || c.spanEnd < lastTok.end || c.spanEnd > after)) issues.push(`clip ${c.id}: spanEnd is outside the silence after the clip`);
  if (c.speed !== undefined) {
    const bad = speedProblem(c.speed);
    if (bad !== null) issues.push(`clip ${c.id}: ${bad}`);
  }
  if (c.reframe !== undefined) {
    const bad = keysProblem(c.reframe.keys);
    if (bad !== null) issues.push(`clip ${c.id}: reframe has ${bad}`);
  }
  for (const [ratio, framing] of Object.entries(c.reframeAt ?? {})) {
    if (!(OTHER_RATIOS as readonly string[]).includes(ratio)) issues.push(`clip ${c.id}: reframe for an unknown ratio`);
    else if (framing !== "fit") {
      const bad = keysProblem(framing.keys);
      if (bad !== null) issues.push(`clip ${c.id}: reframe for ${ratio} has ${bad}`);
    }
  }
  const seen = new Set<string>();
  for (const id of c.removed) {
    const i = index.get(id);
    if (i === undefined || i < a || i > b) issues.push(`clip ${c.id}: removed token ${id} is not in the clip`);
    if (seen.has(id)) issues.push(`clip ${c.id}: removed token ${id} listed twice`);
    seen.add(id);
  }
  const tight = new Set<string>();
  for (const id of c.tightened ?? []) {
    const i = index.get(id);
    if (i === undefined || i < a || i > b || tokens[i]!.kind !== "gap") issues.push(`clip ${c.id}: shortened token ${id} is not a pause in the clip`);
    if (tight.has(id)) issues.push(`clip ${c.id}: shortened token ${id} listed twice`);
    tight.add(id);
  }
  return issues;
}

/** Returns a list of problems; empty means the project is consistent. */
export function validateProject(p: Project): string[] {
  const issues: string[] = [];
  const index = new Map<string, number>();

  p.tokens.forEach((t, i) => {
    if (index.has(t.id)) issues.push(`duplicate token id ${t.id}`);
    index.set(t.id, i);
    if (!Number.isInteger(t.start) || !Number.isInteger(t.end)) issues.push(`token ${t.id} has non-integer time`);
    if (t.end < t.start) issues.push(`token ${t.id} ends before it starts`);
    if (t.kind === "word" && (t.text === undefined || t.text === "")) issues.push(`word token ${t.id} has no text`);
  });

  const lastEnd = new Map<string, number>();
  const closedAssets = new Set<string>();
  let prevAsset: string | null = null;
  for (const t of p.tokens) {
    if (t.assetId !== prevAsset) {
      if (closedAssets.has(t.assetId)) issues.push(`tokens of asset ${t.assetId} are not contiguous`);
      if (prevAsset !== null) closedAssets.add(prevAsset);
      prevAsset = t.assetId;
    }
    const prev = lastEnd.get(t.assetId);
    if (prev !== undefined && t.start < prev) issues.push(`token ${t.id} overlaps or precedes the previous token`);
    lastEnd.set(t.assetId, t.end);
  }

  const clipIds = new Set<string>();
  for (const c of p.sequence) {
    if (clipIds.has(c.id)) issues.push(`duplicate clip id ${c.id}`);
    clipIds.add(c.id);
    issues.push(...clipProblems(p.tokens, index, c));
  }
  issues.push(...overlayProblems(p, index), ...sfxProblems(p));
  return issues;
}

export function assertValidProject(p: Project): void {
  const issues = validateProject(p);
  if (issues.length > 0) throw new CoreError("invalid_project", issues.join("; "));
}
