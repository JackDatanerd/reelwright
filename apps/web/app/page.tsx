"use client";
import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { ApiError, explain, signInState } from "../lib/api";
import { deleteAccount, settleDeletion } from "../lib/account";
import { ThemeSwitch } from "./theme-switch";
import { clearRecoveries, dropProjectRecoveries, hasRecoveries } from "../lib/recovery";
import { StorageUsed } from "./storage-used";

interface Project { id: string; name: string; created_at: string }

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [linkProblem, setLinkProblem] = useState("");
  // An expired sign-in that cannot be renewed without a connection is not the same as being signed out.
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    // Read before the client is made: it takes over the address.
    const failed = linkFailure();
    if (failed) setLinkProblem(failed);
    const sb = supabase();
    let live = true;
    const check = async () => {
      const s = await signInState().catch(() => ({ state: "unreachable" as const }));
      const session = await sb.auth.getSession().then((r) => r.data.session, () => null);
      if (!live) return;
      setSession(session); setUnreachable(s.state === "unreachable"); setReady(true);
      // Not while the sign-in merely cannot be reached: that says nothing about the account.
      if (s.state !== "unreachable") void settleDeletion(session?.user.id ?? null).catch(() => {});
    };
    void check();
    const again = () => void check();
    window.addEventListener("online", again);
    const { data } = sb.auth.onAuthStateChange((e, s) => { setSession(s); if (s || e === "SIGNED_OUT") setUnreachable(false); });
    return () => { live = false; window.removeEventListener("online", again); data.subscription.unsubscribe(); };
  }, []);
  if (!ready) return <main className="page"><p className="muted">Loading…</p></main>;
  return (
    <main className="page">
      <div className="row"><h1>Reelwright</h1><span style={{ flex: 1 }} /><ThemeSwitch /></div>
      {session ? <Projects userId={session.user.id} email={session.user.email ?? ""} />
        : unreachable ? <p className="error" role="alert">Sign-in cannot be reached. Check your connection; this page tries again when it returns.</p>
        : <SignIn linkProblem={linkProblem} answered={() => setLinkProblem("")} />}
    </main>
  );
}

/** A sign-in link that did not work comes back with the reason in the address. Returns what to say, and tidies the address. */
function linkFailure(): string {
  const { hash, search, pathname } = window.location;
  const found = [hash.slice(1), search.slice(1)].map((q) => new URLSearchParams(q)).find((q) => q.has("error") || q.has("error_code"));
  if (!found) return "";
  window.history.replaceState(null, "", pathname);
  return found.get("error_code") === "otp_expired"
    ? "That sign-in link has expired or was already used. Ask for a new one below."
    : "That sign-in link did not work. Ask for a new one below.";
}

function SignIn({ linkProblem, answered }: { linkProblem: string; answered: () => void }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [again, setAgain] = useState<"" | "sending" | "sent" | "error">("");
  async function send(): Promise<boolean> {
    try {
      const { error } = await supabase().auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } });
      return !error;
    } catch { return false; }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    answered(); // the old link's trouble is over once a new one is asked for
    setState("sending");
    setAgain("");
    setState((await send()) ? "sent" : "error");
  }
  async function resend() {
    setAgain("sending");
    setAgain((await send()) ? "sent" : "error");
  }
  if (state === "sent") return (
    <>
      <p>Check your email for a sign-in link. It was sent to <strong>{email}</strong>.</p>
      <div className="row">
        <button className="secondary" disabled={again === "sending"} onClick={() => void resend()}>{again === "sending" ? "Sending…" : "Send it again"}</button>
        <button className="secondary" onClick={() => setState("idle")}>Use another address</button>
      </div>
      {again === "sent" && <p className="muted" role="status">Sent again.</p>}
      {again === "error" && <p className="error" role="alert">Could not send it again. Wait a minute, then try.</p>}
    </>
  );
  return (
    <>
      {linkProblem && state === "idle" && <p className="error" role="alert">{linkProblem}</p>}
      <form onSubmit={submit} className="row">
        <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
        <button disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Email me a sign-in link"}</button>
        {state === "error" && <span className="error">Could not send the link. Check the address and try again.</span>}
      </form>
    </>
  );
}

function Projects({ userId, email }: { userId: string; email: string }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  // Offline, signing out can take half a minute while the sign-in is retried.
  const [leaving, setLeaving] = useState(false);
  const load = useCallback(async () => {
    const { data, error } = await supabase().from("projects").select("id,name,created_at").order("created_at", { ascending: false });
    if (error) setErr("Could not load projects."); else { setErr(""); setProjects(data as Project[]); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    const { error } = await supabase().from("projects").insert({ name: name.trim() });
    if (error) setErr(error.message.includes("too_many_projects") ? "You have 100 projects, the most allowed. Delete one first." : "Could not create the project."); else { setName(""); await load(); }
  }
  async function rename(p: Project) {
    const next = window.prompt("New name for the project", p.name)?.trim();
    if (!next || next === p.name) return;
    const { error } = await supabase().from("projects").update({ name: Array.from(next).slice(0, 120).join("") }).eq("id", p.id);
    if (error) setErr("Could not rename the project."); else await load();
  }
  async function remove(p: Project) {
    if (!window.confirm(`Delete “${p.name}” with all its clips and exports? This cannot be undone.`)) return;
    const { error } = await supabase().from("projects").delete().eq("id", p.id);
    if (error) setErr("Could not delete the project."); else { void dropProjectRecoveries(p.id); await load(); }
  }
  async function removeAccount() {
    if (!window.confirm("Delete your account with every project, clip and export? This cannot be undone.")) return;
    try {
      await deleteAccount(userId);
    } catch (e) { setErr(explain(e instanceof ApiError ? e.code : "network")); }
  }
  async function signOut() {
    if (await hasRecoveries(userId) && !window.confirm("This browser holds a copy of edits that may not have been saved. Signing out deletes it. Sign out anyway?")) return;
    setLeaving(true);
    const auth = supabase().auth;
    // Everywhere when the server answers. When it cannot be reached that keeps this device signed in, so then sign out
    // here only, which needs no connection.
    const { error } = await auth.signOut().catch((e: unknown) => ({ error: e }));
    if (error) await auth.signOut({ scope: "local" }).catch(() => null);
    const left = await auth.getSession().then((r) => !!r.data.session || !!r.error, () => true);
    // Nothing is deleted while the person is still signed in.
    if (left) { setLeaving(false); setErr("Could not sign out. Check your connection and try again."); return; }
    await clearRecoveries(userId);
  }
  return (
    <>
      <p className="muted">Signed in as {email} · <button className="secondary" disabled={leaving} onClick={() => void signOut()}>{leaving ? "Signing out…" : "Sign out"}</button></p>
      <h2>Projects</h2>
      <form onSubmit={create} className="row">
        <input required maxLength={120} placeholder="New project name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Project name" />
        <button disabled={!name.trim()}>Create</button>
      </form>
      {err && <p className="error">{err}</p>}
      <ul className="list">
        {projects?.map((p) => (<li key={p.id}><a href={`/project?id=${p.id}`}>{p.name}</a><span className="muted">{new Date(p.created_at).toLocaleDateString()}</span><button className="secondary" aria-label={`Rename ${p.name}`} onClick={() => void rename(p)}>Rename</button><button className="secondary" aria-label={`Delete ${p.name}`} onClick={() => void remove(p)}>Delete</button></li>))}
      </ul>
      {projects?.length === 0 && <p className="muted">No projects yet.</p>}
      <StorageUsed refresh={projects?.length ?? 0} projects={projects ?? []} />
      <p><button className="secondary" onClick={() => void removeAccount()}>Delete my account</button></p>
    </>
  );
}
