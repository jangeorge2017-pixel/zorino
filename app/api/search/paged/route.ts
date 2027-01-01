import { NextRequest, NextResponse } from "next/server";
import { getSearchResultsPage } from "@/lib/data/homepage";
import { SEARCH_ENGINE_DEFAULTS } from "@/lib/search/types";
import { type CurrencyCode } from "@/lib/international/config";
import { resolveCurrencyForRequest, detectCountryFromHeaders } from "@/lib/international/detect";
import { cachedWebResponse } from "@/lib/utils/web-response-cache";
import { getSearchCacheVersion } from "@/lib/search/cache-version";

export const maxDuration = 60;

const MAX_QUERY_LENGTH = 120;
const MAX_OFFSET = 10_000;

function searchJson(body: unknown): NextResponse {
  const response = NextResponse.json(body);
  response.headers.set("Cache-Control", "public, s-maxage=30, stale-while-revalidate=300");
  response.headers.set(
    "Vary",
    "Cookie, x-vercel-ip-country, cf-ipcountry, x-country-code, cloudfront-viewer-country, accept-language",
  );
  return response;
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").slice(0, MAX_QUERY_LENGTH);
  const offset = Number(url.searchParams.get("offset") ?? "0");
  const limit = Number(
    url.searchParams.get("limit") ?? SEARCH_ENGINE_DEFAULTS.PAGE_SIZE
  );
  const sortRaw = url.searchParams.get("sort") ?? "relevance";
  const sort = sortRaw === "price" || sortRaw === "price_low" ? "price" : "relevance";
  // Visitor's ACTIVE currency: cookie > geo-detected country default. Mirrors
  // the /search page so the strict device floor and the display seam speak the
  // same currency the rendered page uses.
  const country = detectCountryFromHeaders(req);
  const currencyCode = resolveCurrencyForRequest(req, country) as CurrencyCode;
  const safeOffset = Number.isFinite(offset)
    ? Math.min(Math.max(0, Math.floor(offset)), MAX_OFFSET)
    : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.min(Math.max(1, limit), SEARCH_ENGINE_DEFAULTS.PAGE_SIZE)
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;
  const cacheKey = `api-search-paged:${getSearchCacheVersion()}|${q.toLowerCase()}|${safeOffset}|${safeLimit}|${sort}|${currencyCode}`;
  const page = await cachedWebResponse(cacheKey, () =>
    getSearchResultsPage(q, safeOffset, safeLimit, sort, currencyCode),
  );
  return searchJson(page);
}