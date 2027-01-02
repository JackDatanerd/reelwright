// @vitest-environment jsdom
// The titles panel, the picked-words panel and the titles' own style controls.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, type Project } from "@reelwright/core";
import { resolveTitle } from "@reelwright/templates";
import { TitlesPanel } from "../app/project/titles-panel";
import { WordLookPanel } from "../app/project/word-look-panel";

afterEach(cleanup);
const words = Array.from({ length: 6 }, (_, i) => ({ text: `w${i}`, startMs: i * 1000, endMs: i * 1000 + 800 }));
const base = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words, durationMs: 6000 })).project;
const ids = base.tokens.filter((t) => t.kind === "word").map((t) => t.id);
let now: Project;

function Titles() {
  const [p, setP] = useState(base);
  now = p;
  return <TitlesPanel project={p} disabled={false} durationMs={6000} playheadMs={() => 2500} suggestion="The one thing" apply={setP} seek={() => {}} />;
}
function Words({ picked }: { picked: string[] }) {
  const [p, setP] = useState(base);
  now = p;
  return <WordLookPanel project={p} tokenIds={picked} disabled={false} apply={setP} />;
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("titles on screen", () => {
  it("adds a hook title from the suggestion, edits words, time, place and look, and removes it", () => {
    render(<Titles />);
    click("Add hook title");
    expect(now.titles).toMatchObject([{ text: "The one thing", start: 0, duration: 3000 }]);
    fireEvent.change(screen.getByLabelText("Words"), { target: { value: "Two\nlines" } });
    const stays = screen.getByLabelText("Stays for (s)");
    fireEvent.change(stays, { target: { value: "4.5" } });
    fireEvent.blur(stays);
    fireEvent.change(screen.getByLabelText(/Top to bottom/), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText(/^Size/), { target: { value: "120" } });
    expect(now.titles![0]).toMatchObject({ text: "Two\nlines", duration: 4500 });
    const t = resolveTitle(now.titles![0]!.style);
    expect([t.font.px, t.position.centerYRatio, t.activeWord.mode]).toEqual([120, 0.6, "none"]);
    expect(screen.queryByLabelText("The word being spoken")).toBeNull();
    click("Start at the playhead");
    expect(now.titles![0]!.start).toBe(2500);
    click("Remove title 1");
    expect(now.titles).toBeUndefined();
  });
  it("adds plain text where the playhead is", () => {
    render(<Titles />);
    click("Add text at the playhead");
    expect(now.titles![0]).toMatchObject({ start: 2500, text: "Your text" });
  });
});

describe("picked words", () => {
  it("does nothing until words are picked", () => {
    render(<Words picked={[]} />);
    expect((screen.getByRole("button", { name: "Bold" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("colours, enlarges and clears the picked words only", () => {
    render(<Words picked={ids.slice(0, 2)} />);
    click("Bold");
    fireEvent.change(screen.getByLabelText("Word colour"), { target: { value: "#ff0000" } });
    fireEvent.change(screen.getByLabelText(/^Size/), { target: { value: "150" } });
    expect(now.tokens.filter((t) => t.look).map((t) => t.look)).toEqual([{ color: "#ff0000", scale: 1.5, bold: true }, { color: "#ff0000", scale: 1.5, bold: true }]);
    click("Back to the captions' look");
    expect(now.tokens.some((t) => t.look)).toBe(false);
  });
});
