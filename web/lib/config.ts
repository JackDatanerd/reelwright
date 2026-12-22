// NEXT_PUBLIC_* values are inlined at build time (the deploy workflow sets them). They are public by design:
// the anon key is protected by row-level security, and the API URL is just an address.
export const config = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  apiUrl: (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, ""),
};
