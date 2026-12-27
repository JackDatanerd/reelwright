// @vitest-environment jsdom
// Session 28: the phone-only parts, and when the phone layout applies. How it looks and fits is in e2e/phone.spec.ts.
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LineActions, PhoneMenu, PhoneTabs, WordBar } from "../app/project/phone";
import { PHONE_QUERY, usePhone } from "../lib/use-phone";
import { readFileSync } from "node:fs";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("when the phone layout applies", () => {
  it("is off where the browser cannot say", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(renderHook(() => usePhone()).result.current).toBe(false);
  });
  it("follows the media query, also while the page is open", () => {
    let matches = true, listener = () => {};
    vi.stubGlobal("matchMedia", (q: string) => ({ get matches() { return q === PHONE_QUERY && matches; }, addEventListener: (_: string, f: () => void) => { listener = f; }, removeEventListener: () => {} }));
    const { result } = renderHook(() => usePhone());
    expect(result.current).toBe(true);
    act(() => { matches = false; listener(); });
    expect(result.current).toBe(false);
  });
  it("uses the same width in the stylesheet", () => {
    expect(readFileSync("app/globals.css", "utf8")).toContain(`@media ${PHONE_QUERY} {`);
  });
});

describe("the parts", () => {
  it("leaves out Media when there is none", () => {
    render(<PhoneTabs tab="script" media={false} onChange={() => {}} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Script", "Captions", "Sound", "Effects"]);
  });
  it("closes the menu once something in it is chosen", () => {
    const redo = vi.fn();
    render(<PhoneMenu><button onClick={redo}>Redo</button></PhoneMenu>);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(redo).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "More" }).getAttribute("aria-expanded")).toBe("false");
  });
  it("offers no caption or spelling change for a cut word", () => {
    const f = () => {};
    render(<WordBar count={1} canCaption={false} canSpell={false} extending={false} disabled={false} markLabel="Keyword" cut={f} split={f} merge={f} spell={f} mark={f} add={f} hide={f} hideLabel="Hide from captions" extend={f} close={f} />);
    for (const name of ["Start caption", "Join captions", "Fix spelling"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled, name).toBe(true);
    expect((screen.getByRole("button", { name: "Cut" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("moves the edge it says, and cannot remove the only line", () => {
    const step = vi.fn(), f = () => {};
    render(<LineActions line={1} trimming disabled={false} canRemove={false} trim={f} swap={f} retime={f} step={step} split={f} remove={f} again={f} join={f} canJoin={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Make the start longer" }));
    fireEvent.click(screen.getByRole("button", { name: "Make the end shorter" }));
    expect(step.mock.calls).toEqual([["start", "longer"], ["end", "shorter"]]);
    expect((screen.getByRole("button", { name: "Remove this line" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Join with the next line" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("uses a line again and joins it with the next", () => {
    const again = vi.fn(), join = vi.fn(), f = () => {};
    render(<LineActions line={1} trimming disabled={false} canRemove trim={f} swap={f} retime={f} step={f} split={f} remove={f} again={again} join={join} canJoin />);
    fireEvent.click(screen.getByRole("button", { name: "Use this line again" }));
    fireEvent.click(screen.getByRole("button", { name: "Join with the next line" }));
    expect([again.mock.calls.length, join.mock.calls.length]).toEqual([1, 1]);
  });
});
