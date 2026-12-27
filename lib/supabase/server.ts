import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  isSupabaseConfigured,
  supabaseAnonKey,
  supabaseUrl,
  type SupabaseDb,
} from "@/lib/supabase/config";
import { isWebReadOnly } from "@/lib/sync/config";

/** Server Component / Route Handler client (cookie-aware). */
export async function createSupabaseServerClient(): Promise<SupabaseDb | null> {
  if (!isSupabaseConfigured()) return null;

  const cookieStore = await cookies();

  return createServerClient(supabaseUrl!, supabaseAnonKey!, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          /* setAll from Server Component — safe to ignore */
        }
      },
    },
  });
}

function createServiceRoleClient(): SupabaseDb | null {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return null;
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Service-role client for scripts / trusted server jobs only (disabled on web). */
export function createSupabaseServiceClient(): SupabaseDb | null {
  if (isWebReadOnly()) return null;
  return createServiceRoleClient();
}

/**
 * Read-only server client. Prefers the service-role key so large catalog
 * queries bypass RLS row checks and stay within the Render free-tier timeout;
 * never exposes write capability because callers only issue SELECTs.
 */
export function createSupabaseAnonClient(): SupabaseDb | null {
  const service = createServiceRoleClient();
  if (service) return service;
  if (!isSupabaseConfigured()) return null;
  return createClient(supabaseUrl!, supabaseAnonKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
