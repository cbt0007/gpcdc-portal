import { createClient, SupabaseClient } from '@supabase/supabase-js';
import WebSocket from 'ws';

// The database library will not start on Node 20 (what Azure runs the API on) unless it is handed a WebSocket to use.
// The portal never opens a live connection; this only lets the library start.
const realtime = { transport: WebSocket as any };

let client: SupabaseClient | undefined;

/** The one database connection. It uses the service key, which only the API holds. */
export function db(): SupabaseClient {
  if (!client) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in the API settings.');
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, realtime });
  }
  return client;
}

/**
 * A throwaway connection for checking one person's password or refreshing their sign-in.
 * Never use db() for that: signing a person in on the shared connection would make every
 * later database call run as that person.
 */
export function signInClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in the API settings.');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, realtime });
}
