"use client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "./config";
import { signedIn } from "./recovery";

let client: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(config.supabaseUrl || "http://localhost", config.supabaseAnonKey || "anon", { auth: { persistSession: true, autoRefreshToken: true } });
    // Also heard when the sign-in happened in another tab: from then on this person's edits are kept again.
    client.auth.onAuthStateChange((_event, session) => { if (session) signedIn(session.user.id); });
  }
  return client;
}
