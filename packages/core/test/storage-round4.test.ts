import { expect, it } from "vitest";
import { buildTokens, createClip, createTimeMap, emptyProject, removeTokens, rippleDeleteClip, setClipSpeed, splitClip, trimClip, type Project } from "../src";

it("removedMs is what the whole timeline lost, the neighbour's reach included", () => {
  let t = 50;
  const words = [0, 0, 0, 40].map((gap) => { t += gap; const w = { text: "we", startMs: t, endMs: t + 60 }; t += 60; return w; });
  const k = buildTokens({ assetId: "a", words, durationMs: t + 50 });
  let p: Project = { ...emptyProject(), tokens: k };
  p = createClip(p, { id: "c0", firstTokenId: k[0]!.id, lastTokenId: k[1]!.id });
  p = createClip(p, { id: "c1", firstTokenId: k[2]!.id, lastTokenId: k[3]!.id });
  for (const c of ["c0", "c1"]) p = setClipSpeed(p, c, 50, 50).project;
  p = trimClip(p, "c0", "end", k[3]!.id).project;
  p = splitClip(p, "c0", k[3]!.id, "n2").project;
  p = removeTokens(p, "c1", [k[2]!.id]);
  const before = createTimeMap(p).duration;
  const done = rippleDeleteClip(p, "n2");
  expect(done.removedMs).toBe(before - createTimeMap(done.project).duration);
});
