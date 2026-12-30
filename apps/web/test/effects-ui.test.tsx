// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setClipFx, setEmphasis, type Clip, type Project } from "@reelwright/core";
import { EffectsPanel, type EffectsPanelProps } from "../app/project/effects-panel";
import { KeywordsPanel } from "../app/project/keywords-panel";

afterEach(cleanup);

const words = "Today I paid 500 to Amina".split(" ");
const project: Project = {
  version: 1, music: null,
  tokens: words.map((text, i) => ({ id: `t${i}`, assetId: "a", kind: "word", text, start: i * 500, end: i * 500 + 400 })),
  sequence: [{ id: "c1", assetId: "a", firstTokenId: "t0", lastTokenId: "t2", removed: [] }, { id: "c2", assetId: "a", firstTokenId: "t3", lastTokenId: "t5", removed: [] }],
  captionStyle: {},
};
const panel = (over: Partial<EffectsPanelProps> = {}) => {
  const p = over.project ?? project;
  const props: EffectsPanelProps = { project: p, clip: p.sequence[1] as Clip, label: "Clip 2", span: null, beats: { kind: "off" }, missing: false, disabled: false, change: vi.fn(), useTrackTimes: vi.fn(), ...over };
  render(<EffectsPanel {...props} />);
  return props;
};

describe("effects panel", () => {
  it("turns punch and whip on for the clip, and needs music for beat effects", () => {
    const props = panel();
    fireEvent.click(screen.getByLabelText(/Punch in \(15% closer\)/));
    expect(props.change).toHaveBeenLastCalledWith("c2", { punch: true });
    fireEvent.click(screen.getByLabelText("Whip-pan into this clip"));
    expect(props.change).toHaveBeenLastCalledWith("c2", { whip: true });
    expect((screen.getByLabelText("Shake") as HTMLSelectElement).disabled).toBe(true);
    screen.getByText("Add music to fire effects on its beats or hits.");
  });
  it("offers a zoom pulse on the music's beats or hits", () => {
    const withMusic = { ...project, music: { assetId: "m", gainDb: -12, duck: { on: true, amountDb: 9 } } };
    const props = panel({ project: withMusic, beats: { kind: "none", hits: [100] } });
    fireEvent.change(screen.getByLabelText("Zoom pulse"), { target: { value: "hit" } });
    expect(props.change).toHaveBeenLastCalledWith("c2", { punchOn: "hit" });
  });
  it("cannot whip into the first clip", () => {
    panel({ clip: project.sequence[0] as Clip });
    expect((screen.getByLabelText("Whip-pan into this clip") as HTMLInputElement).disabled).toBe(true);
  });
  it("offers hits but not beats for a track with no steady beat, and asks again when the track changed", () => {
    const withMusic = setClipFx({ ...project, music: { assetId: "m", gainDb: -12, duck: { on: true, amountDb: 9 } } }, "c2", { flash: "hit" });
    const props = panel({ project: withMusic, beats: { kind: "none", hits: [100] }, missing: true });
    const options = [...(screen.getByLabelText("Shake") as HTMLSelectElement).options].map((o) => [o.value, o.disabled]);
    expect(options).toEqual([["", false], ["beat", true], ["hit", false]]);
    fireEvent.click(screen.getByText("Use this track's beats and hits"));
    expect(props.useTrackTimes).toHaveBeenCalled();
  });
});

describe("keywords panel", () => {
  it("lists the rule's suggestions, marks only the ticked ones, and switches the two looks", () => {
    const mark = vi.fn();
    const style = vi.fn();
    render(<KeywordsPanel project={project} disabled={false} style={style} mark={mark} />);
    fireEvent.click(screen.getByLabelText("Pop on stress (as the word is spoken)"));
    expect(style).toHaveBeenLastCalledWith({ templateId: "subtitle", popStress: true });
    fireEvent.click(screen.getByText("Suggest words"));
    fireEvent.click(screen.getByLabelText(/“Amina”/));
    fireEvent.click(screen.getByText("Mark 1 word"));
    expect(mark).toHaveBeenCalledWith(["t3"], true);
  });
  it("counts and clears marks", () => {
    const mark = vi.fn();
    render(<KeywordsPanel project={setEmphasis(project, ["t3"], true)} disabled={false} style={vi.fn()} mark={mark} />);
    expect(screen.getByTestId("marked-count").textContent).toContain("1 word marked");
    fireEvent.click(screen.getByText("Clear all marks"));
    expect(mark).toHaveBeenCalledWith(["t3"], false);
  });
});
