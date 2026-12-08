import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServiceClient } from "@/lib/supabase/server";
import { detectCountryFromHeaders } from "@/lib/international/detect";
import { normalizeText } from "@/lib/search/text-normalization";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { query?: string; email?: string; locale?: string; country?: string };
    const query = String(body.query ?? "").trim().slice(0, 160);
    const email = String(body.email ?? "").trim().toLowerCase().slice(0, 254);
    const locale = String(body.locale ?? "").trim().slice(0, 10) || "en";
    if (!query || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ ok: false, error: "invalid_input" }, { status: 400 });
    }
    const normalizedQuery = normalizeText(query).replace(/\s+/g, " ").trim().slice(0, 160);
    if (!normalizedQuery) {
      return NextResponse.json({ ok: false, error: "invalid_query" }, { status: 400 });
    }

    const country = String(body.country ?? "").trim().toUpperCase() || detectCountryFromHeaders(req) || "EG";
    const supabase = createSupabaseServiceClient();
    if (!supabase) return NextResponse.json({ ok: false, error: "storage_unavailable" }, { status: 503 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = supabase as any;

    const { data: existing } = await db
      .from("product_alerts")
      .select("id")
      .eq("normalized_query", normalizedQuery)
      .eq("email", email)
      .eq("notified", false)
      .limit(1)
      .maybeSingle();

    if (existing?.id) return NextResponse.json({ ok: true, duplicate: true });

    const { error } = await db.from("product_alerts").insert({
      query,
      normalized_query: normalizedQuery,
      email,
      country,
      locale,
      notified: false,
    });

    if (error) {
      console.error("[product-alerts] insert failed", error.message);
      return NextResponse.json({ ok: false, error: "save_failed" }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[product-alerts] unexpected error", error);
    return NextResponse.json({ ok: false, error: "server_error" }, { status: 500 });
  }
}
