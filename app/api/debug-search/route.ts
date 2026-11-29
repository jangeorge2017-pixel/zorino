import { NextResponse } from "next/server";
import { translateSearchQuery } from "@/lib/search/query-translation";
import { authorizeCronRequest, cronUnauthorizedResponse } from "@/lib/security/cron-auth";

export async function GET(request: Request) {
  if (!authorizeCronRequest(request)) return cronUnauthorizedResponse();

  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") || "").slice(0, 120);

  if (!query.trim()) {
    return NextResponse.json({ status: "error", message: "Query is required" }, { status: 400 });
  }

  try {
    const result = await translateSearchQuery(query);
    return NextResponse.json({
      status: "success",
      input_received: query,
      translated_output: result.translatedQuery,
      was_translated: result.wasTranslated,
      is_arabic: result.isArabic,
      is_franco_arab: result.isFrancoArab,
      original_query: result.originalQuery,
    });
  } catch {
    return NextResponse.json({ status: "error", message: "Translation unavailable" }, { status: 502 });
  }
}