"use client";
import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { ApiError, api, explain } from "../lib/api";
import { ThemeSwitch } from "./theme-switch";
import { clearRecoveries } from "../lib/recovery";

interface Project { id: string; name: string; created_at: string }

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (!ready) return <main className="page"><p className="muted">Loading…</p></main>;
  return (
    <main className="page">
      <div className="row"><h1>Reelwright</h1><span style={{ flex: 1 }} /><ThemeSwitch /></div>
      {session ? <Projects email={session.user.email ?? ""} /> : <SignIn />}
    </main>
  );
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await supabase().auth.signInWithOtp({ email, options: { emailRedirectTo: window.location.origin } });
    setState(error ? "error" : "sent");
  }
  if (state === "sent") return <p>Check your email for a sign-in link.</p>;
  return (
    <form onSubmit={submit} className="row">
      <input type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
      <button disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Email me a sign-in link"}</button>
      {state === "error" && <span className="error">Could not send the link. Check the address and try again.</span>}
    </form>
  );
}

function Projects({ email }: { email: string }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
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
    const { error } = await supabase().from("projects").update({ name: next.slice(0, 120) }).eq("id", p.id);
    if (error) setErr("Could not rename the project."); else await load();
  }
  async function remove(p: Project) {
    if (!window.confirm(`Delete “${p.name}” with all its clips and exports? This cannot be undone.`)) return;
    const { error } = await supabase().from("projects").delete().eq("id", p.id);
    if (error) setErr("Could not delete the project."); else await load();
  }
  async function removeAccount() {
    if (!window.confirm("Delete your account with every project, clip and export? This cannot be undone.")) return;
    try {
      await api("/api/account", { method: "DELETE", body: { confirm: "delete" } });
      clearRecoveries();
      await supabase().auth.signOut({ scope: "local" });
    } catch (e) { setErr(explain(e instanceof ApiError ? e.code : "network")); }
  }
  return (
    <>
      <p className="muted">Signed in as {email} · <button className="secondary" onClick={() => { clearRecoveries(); void supabase().auth.signOut(); }}>Sign out</button></p>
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
      <p><button className="secondary" onClick={() => void removeAccount()}>Delete my account</button></p>
    </>
  );
}
