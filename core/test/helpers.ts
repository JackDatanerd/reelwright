import { emptyProject, type Project, type Token } from "../src";

/** Build a project from [kind, start, end] triples for one asset. Ids are t0, t1, ... */
export function projectFrom(spec: Array<["w" | "g", number, number]>, assetId = "a1"): Project {
  const tokens: Token[] = spec.map(([k, start, end], i) =>
    k === "w"
      ? { id: `t${i}`, assetId, kind: "word", start, end, text: `w${i}` }
      : { id: `t${i}`, assetId, kind: "gap", start, end },
  );
  return { ...emptyProject(), tokens };
}

/** word 0-100, gap 100-400, word 400-500, word 500-700, gap 700-1000, word 1000-1100 */
export const BASIC = (): Project =>
  projectFrom([
    ["w", 0, 100],
    ["g", 100, 400],
    ["w", 400, 500],
    ["w", 500, 700],
    ["g", 700, 1000],
    ["w", 1000, 1100],
  ]);
