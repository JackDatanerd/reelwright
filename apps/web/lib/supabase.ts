"use client";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "./config";

let client: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (!client) client = createClient(config.supabaseUrl || "http://localhost", config.supabaseAnonKey || "anon", { auth: { persistSession: true, autoRefreshToken: true } });
  return client;
}
