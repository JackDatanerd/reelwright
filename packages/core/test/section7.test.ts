import { describe, expect, it } from "vitest";
import { buildExportPlan, buildTokens, createClip, emptyProject, parseExportPlan, projectDuckBlocks, setClipSpeed, setMusicTrack, type Project } from "../src";

describe("a word too short to take any time on a sped piece", () => {
  it("leaves no empty ducking block, so the export plan is accepted", () => {
    let found = 0;
    // Rounding decides which start times collapse, so try a run of them.
    for (let at = 3000; at < 3012; at++) {
      const tokens = buildTokens({ assetId: "a", words: [{ text: "one", startMs: 0, endMs: 500 }, { text: "two", startMs: at, endMs: at + 1 }], durationMs: at + 1 });
      let p: Project = createClip({ ...emptyProject(), tokens }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
      p = setClipSpeed(setMusicTrack(p, "m"), "c", 150).project;
      const blocks = projectDuckBlocks(p);
      for (const b of blocks) expect(b.end).toBeGreaterThan(b.start);
      if (blocks.length === 1) found++;
      const r = buildExportPlan(p);
      if (!r.ok) throw new Error(r.error);
      expect(parseExportPlan(JSON.parse(JSON.stringify(r.plan)))).toMatchObject({ ok: true });
    }
    expect(found).toBeGreaterThan(0);
  });
});
