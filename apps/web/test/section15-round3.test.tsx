// @vitest-environment jsdom
// Section 15, round 3. The auth client is the real one, with the network replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createSaver, emptyProject } from "../lib/editor";
import { ApiError, explain } from "../lib/api";
import { commandError } from "../lib/command";
import { facesError } from "../lib/reframe";
import { explainExport } from "../lib/exports";
import { setBigStore } from "../lib/recovery";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("signing out", () => {
  const user = { id: "u1", email: "a@b.test", aud: "authenticated" };
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });

  /** The Projects page, signed in, with an unsaved copy and an unfinished upload on this device. Presses "Sign out". */
  const signOut = async (logout: () => Promise<Response>, o: { expired?: boolean; before?: (auth: any) => void } = {}) => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.test");
    vi.stubGlobal("fetch", async (u: string) => {
      if (String(u).includes("/auth/v1/logout")) return logout();
      if (String(u).includes("/auth/v1/token")) throw new TypeError("offline");
      return Response.json(String(u).includes("/rest/v1/") ? [] : {});
    });
    const key = "sb-x-auth-token";
    const session = (expiresIn: number) => localStorage.setItem(key, JSON.stringify({
      access_token: "a.b.c", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + expiresIn, user }));
    session(3600);
    const sb = await import("../lib/supabase");
    const recovery = await import("../lib/recovery");
    recovery.setBigStore(null);
    const Home = (await import("../app/page")).default;
    render(<Home />);
    const button = await screen.findByText("Sign out");
    if (o.expired) session(-10);
    await recovery.keepRecovery("P", "s", emptyProject(), 1);
    localStorage.setItem("rw-upload:P:1:2:a.mp4", "A");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    o.before?.(sb.supabase().auth);
    fireEvent.click(button);
    return { recovery, key };
  };

  const offline = async (): Promise<Response> => { throw new TypeError("offline"); };
  const broken = async () => new Response("{}", { status: 503 });
  it.each([["offline", offline, false], ["a server error", broken, false], ["offline with an expired sign-in", offline, true]] as const)(
    "signs this device out when the server cannot be reached (%s)", async (_name, logout, expired) => {
      const { recovery, key } = await signOut(logout, { expired });
      await waitFor(() => expect(localStorage.getItem("rw-upload:P:1:2:a.mp4")).toBeNull(), { timeout: 40_000 });
      expect(localStorage.getItem(key)).toBeNull();
      expect(await recovery.hasRecoveries()).toBe(false);
      expect(recovery.hasLeft("u1")).toBe(true); // so a tab still open writes nothing back
    }, 60_000);

  it("deletes nothing if it could not sign out", async () => {
    const { recovery } = await signOut(offline, { before: (auth) => vi.spyOn(auth, "signOut").mockResolvedValue({ error: new Error("no") }) });
    await screen.findByText(/Could not sign out/);
    expect(await recovery.hasRecoveries()).toBe(true);
    expect(localStorage.getItem("rw-upload:P:1:2:a.mp4")).toBe("A");
  });
});

describe("words for refusals", () => {
  it.each(["rate_limited", "newer_app"])("every screen can say %s", (code) => {
    const e = new ApiError(429, code);
    for (const said of [explain(code), commandError(e), facesError(code), explainExport(code)]) expect(said).not.toMatch(/Something went wrong/);
  });
});

describe("results that could not be loaded", () => {
  beforeEach(() => setBigStore(null));
  const show = async (status: number, body: unknown) => {
    const sb = await import("../lib/supabase");
    vi.spyOn(sb, "supabase").mockReturnValue({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } }, error: null }) } } as never);
    vi.stubGlobal("fetch", async () => Response.json(body as object, { status }));
    const { ResultsPanel: Panel } = await import("../app/project/results-panel");
    render(<Panel projectId="P" project={emptyProject()} platform="tiktok" newExport="" />);
    return (await screen.findByRole("alert")).textContent!;
  };
  it.each([[429, "rate_limited", /Too many requests/], [502, "bad_response", /could not be read/]] as const)("says what %i %s is", async (status, error, said) => {
    expect(await show(status, { error })).toMatch(said);
  });
  it.each([[500, "internal"], [404, "not_found"]])("gives the update advice for %i %s", async (status, error) => {
    expect(await show(status, { error })).toMatch(/run the new migration/);
  });
});

describe("a refused save", () => {
  it("is not sent again until something changes", async () => {
    let puts = 0, fail = true;
    const states: string[] = [];
    const saver = createSaver(1, async () => { puts++; if (fail) throw new ApiError(413, "document_too_large"); }, (s) => states.push(s), 0);
    const p = { ...emptyProject(), version: 2 };
    saver.schedule(p);
    await saver.flush();
    await saver.flush();
    saver.schedule(p);
    await saver.flush();
    expect([puts, states.at(-1), saver.dirty()]).toEqual([1, "rejected", true]);
    fail = false;
    saver.schedule({ ...p, version: 3 });
    await saver.flush();
    saver.dispose();
    expect([puts, states.at(-1)]).toEqual([2, "saved"]);
  });
});
