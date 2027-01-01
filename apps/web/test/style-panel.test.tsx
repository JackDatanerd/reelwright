// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveTemplate, type CaptionStyleSetting } from "@reelwright/templates";
import { StylePanel } from "../app/project/style-panel";

vi.mock("../lib/fonts", () => ({ ensureTemplateFont: async () => true }));
afterEach(cleanup);

function show(style: Record<string, unknown> = { templateId: "subtitle" }) {
  const choose = vi.fn<(next: CaptionStyleSetting) => void>();
  render(<StylePanel style={style} shown={resolveTemplate(style)} disabled={false} choose={choose} />);
  return { choose, custom: () => choose.mock.lastCall![0].custom };
}

describe("the caption style panel", () => {
  it("saves only what was changed", () => {
    const { custom } = show();
    fireEvent.change(screen.getByLabelText("Font"), { target: { value: "bangers" } });
    expect(custom()).toEqual({ font: "bangers" });
    fireEvent.change(screen.getByLabelText(/^Size/), { target: { value: "110" } });
    expect(custom()).toEqual({ size: 110 });
    fireEvent.click(screen.getByRole("button", { name: "Italic" }));
    expect(custom()).toEqual({ italic: true });
    fireEvent.change(screen.getByLabelText("Outline"), { target: { value: "#ff0000" } });
    expect(custom()).toEqual({ strokeColor: "#ff0000" });
    fireEvent.change(screen.getByLabelText("How a caption appears"), { target: { value: "slide" } });
    expect(custom()).toEqual({ animation: "slide" });
  });
  it("Bold goes to the family's heaviest weight and back", () => {
    const { custom } = show({ custom: { font: "roboto", weight: 400 } });
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    expect(custom()).toMatchObject({ weight: 900 });
  });
  it("resets only when something was changed", () => {
    show();
    expect(screen.getByRole("button", { name: "Reset to the template" }).hasAttribute("disabled")).toBe(true);
    cleanup();
    const { choose } = show({ custom: { size: 100 } });
    fireEvent.click(screen.getByRole("button", { name: "Reset to the template" }));
    expect(choose.mock.lastCall![0]).toEqual({ templateId: "subtitle" });
  });
});
