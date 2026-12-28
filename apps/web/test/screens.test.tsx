// @vitest-environment jsdom
// Sign-in, the command bar's focus, the saved brand and the crash screen.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyProject } from "@reelwright/core";

const sent = vi.hoisted(() => [] as string[]);
vi.mock("../lib/supabase", () => ({
  supabase: () => ({
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signInWithOtp: async ({ email }: { email: string }) => { sent.push(email); return { error: null }; },
    },
  }),
}));
afterEach(() => { cleanup(); sent.length = 0; localStorage.clear(); window.history.replaceState(null, "", "/"); vi.unstubAllGlobals(); });

describe("sign in", () => {
  const open = async () => { const Home = (await import("../app/page")).default; return render(<Home />); };

  it("says when a sign-in link had expired, and tidies the address", async () => {
    window.history.replaceState(null, "", "/#error=access_denied&error_code=otp_expired&error_description=x");
    await open();
    await screen.findByText(/expired or was already used/);
    expect(window.location.hash).toBe("");
  });

  it("drops the old link's message once a new link is asked for", async () => {
    window.history.replaceState(null, "", "/#error=access_denied&error_code=otp_expired");
    await open();
    await screen.findByText(/expired or was already used/);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use another address" }));
    expect(screen.queryByText(/expired or was already used/)).toBeNull();
  });

  it("can send the link again or go back to another address", async () => {
    await open();
    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "a@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send it again" }));
    await screen.findByText("Sent again.");
    expect(sent).toEqual(["a@example.com", "a@example.com"]);
    fireEvent.click(screen.getByRole("button", { name: "Use another address" }));
    expect(screen.getByLabelText("Email")).toBeTruthy();
  });
});

describe("command bar", () => {
  it("shuts off what is behind it and gives focus back", async () => {
    const { CommandBar } = await import("../app/project/command-bar");
    const bar = (open: boolean) => (
      <div>
        <button>behind</button>
        <CommandBar open={open} projectId="p" project={emptyProject()} saved savedVersion={() => 1} onClose={() => {}} onPreview={() => {}} onApply={() => {}} />
      </div>
    );
    const { rerender } = render(bar(false));
    const behind = screen.getByRole("button", { name: "behind" });
    behind.focus();
    rerender(bar(true));
    expect(behind.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("What should change?"));
    rerender(bar(false));
    expect(behind.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(behind);
  });
});

describe("saved brand", () => {
  it("can be deleted from this browser", async () => {
    const { BrandPanel } = await import("../app/project/brand-panel");
    const { savedBrand, saveBrand } = await import("../lib/brand");
    saveBrand({ colors: { accent: "#ff0000" } });
    vi.stubGlobal("confirm", () => true);
    render(<BrandPanel project={emptyProject()} disabled={false} size={{ width: 108, height: 192 }} change={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Forget my brand" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Forget my brand" })).toBeNull());
    expect(savedBrand()).toBeNull();
  });
});

describe("crash screen", () => {
  it("offers a way out", async () => {
    const ErrorScreen = (await import("../app/error")).default;
    const reset = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<ErrorScreen error={new Error("boom")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reset).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
