import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import type { CurrencyCode } from "@/lib/international/config";
import { isSupportedCountry, type CountryCode } from "@/lib/international/config";
import {
  detectCountryFromHeaders,
  resolveCurrencyForRequest,
} from "@/lib/international/detect";
import {
  SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  SEARCH_ENGINE_DEFAULTS,
  toProductCard,
} from "@/lib/search/types";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { translateSearchQuery } from "@/lib/search/query-translation";
import {
  filterProductsForCategory,
  getCategorySearchKeyword,
} from "@/lib/data/category-keywords";
import { analyzeSearchQueryIntent } from "@/lib/search/query-intent";
import { hasAccessoryTerm, hasHandsetAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { isRepairOrPartsListing } from "@/lib/search/relevance";
import { cleanSearchableText, normalizeText } from "@/lib/search/text-normalization";
import { combinedSearchTokens } from "@/lib/integration/word-match-filter";

export const maxDuration = 30;

const MAX_QUERY_LENGTH = 120;

const SEARCH_API_CACHE_TTL_MS = 5 * 60_000;
const SEARCH_API_CACHE_MAX_ENTRIES = 25;
type SearchApiCacheEntry = { body: unknown; expiresAt: number };
const searchApiCache = new Map<string, SearchApiCacheEntry>();

function readSearchApiCache(key: string): unknown | null {
  const cached = searchApiCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    searchApiCache.delete(key);
    return null;
  }
  searchApiCache.delete(key);
  searchApiCache.set(key, cached);
  return cached.body;
}

function writeSearchApiCache(key: string, body: unknown): void {
  const total = (body as { total?: number } | null)?.total ?? 0;
  const products = (body as { products?: unknown[] } | null)?.products;
  if (total <= 0 || !Array.isArray(products) || products.length === 0) return;
  searchApiCache.delete(key);
  searchApiCache.set(key, { body, expiresAt: Date.now() + SEARCH_API_CACHE_TTL_MS });
  while (searchApiCache.size > SEARCH_API_CACHE_MAX_ENTRIES) {
    const oldest = searchApiCache.keys().next().value;
    if (oldest === undefined) break;
    searchApiCache.delete(oldest);
  }
}

function searchJson(body: unknown): NextResponse {
  const response = NextResponse.json(body);
  response.headers.set("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
  response.headers.set(
    "Vary",
    "Cookie, x-vercel-ip-country, cf-ipcountry, x-country-code, cloudfront-viewer-country, accept-language",
  );
  return response;
}

const SEARCH_STORE_PRIORITY_EG = [
  "amazon-eg",
  "noon",
  "jumia",
  "btech",
  "carrefour",
  "raneen",
  "aliexpress",
  "ebay",
  "amazon",
  "shein",
  "admitad",
] as const;
const SEARCH_STORE_PRIORITY_GLOBAL = ["amazon", "ebay", "aliexpress", "shein", "admitad"] as const;

function normalizeStoreKey(value?: string | null) {
  return (value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function getCountry(req: NextRequest, url: URL): CountryCode {
  const explicit = (url.searchParams.get("country") || url.searchParams.get("region") || req.headers.get("x-country") || "").toUpperCase();
  if (explicit === "UK") return "GB";
  if (isSupportedCountry(explicit)) return explicit;
  const headerCountry = (req.headers.get("x-vercel-ip-country") || req.headers.get("cf-ipcountry") || req.headers.get("x-country-code") || req.headers.get("cloudfront-viewer-country") || "").toUpperCase();
  if (headerCountry && isSupportedCountry(headerCountry)) return headerCountry;
  if (headerCountry === "UK") return "GB";
  const detected = detectCountryFromHeaders(req);
  return detected === "US" && !headerCountry ? "EG" : detected;
}

function interleaveByStorePriority<T>(
  items: T[],
  keyFn: (item: T) => string,
  country: CountryCode,
  limit: number,
): T[] {
  const priority = country === "EG" ? SEARCH_STORE_PRIORITY_EG : SEARCH_STORE_PRIORITY_GLOBAL;
  const rank = new Map<string, number>();
  priority.forEach((key, index) => rank.set(normalizeStoreKey(key), index));

  const queues = new Map<string, T[]>();
  for (const item of items) {
    const key = normalizeStoreKey(keyFn(item)) || "unknown";
    const queue = queues.get(key);
    if (queue) queue.push(item);
    else queues.set(key, [item]);
  }
  const order = [...queues.keys()].sort(
    (a, b) => (rank.get(a) ?? 1_000) - (rank.get(b) ?? 1_000) || a.localeCompare(b),
  );
  const cursors = new Map<string, number>();
  const out: T[] = [];
  while (out.length < limit) {
    let picked = false;
    for (const key of order) {
      if (out.length >= limit) break;
      const queue = queues.get(key) ?? [];
      const cursor = cursors.get(key) ?? 0;
      if (cursor >= queue.length) continue;
      out.push(queue[cursor]!);
      cursors.set(key, cursor + 1);
      picked = true;
    }
    if (!picked) break;
  }
  return out;
}

const GENERIC_QUERY_WORDS = new Set([
  "case","cover","phone","mobile","mobiles","laptop","tv","television","washing","machine","washer","dryer","appliance","tablet","watch","camera","console","headphones","earbuds","speaker","monitor","printer","refrigerator","fridge","freezer","microwave","oven","cooker","stove","air","conditioner","fan","heater","vacuum","blender","kettle","toaster","gaming","smart","original","new","buy","price","best","for","with","and","the","a","an","mini","portable","small",
  "جراب","كفر","غلاف","حافظة","موبايل","هاتف","جوال","تليفون","محمول","تليفونات","هواتف","غساله","غسالة","تلفزيون","تلفاز","لابتوب","لاب","تابلت","ساعة","كاميرا","سماعة","سماعات","شاحن","شاشة","مكيف","بوتجاز","بوتاجاز","فرن","ثلاجه","ثلاجة","مكنسه","مكنسة","صغيرة","محمولة","مصغرة",
]);
type SearchRow = {
  id?: string | number;
  product_name?: string | null;
  lowest_price?: number | string | null;
  original_price?: number | string | null;
  store_name?: string | null;
  provider?: string | null;
  image_url?: string | null;
  affiliate_url?: string | null;
  external_url?: string | null;
  category?: string | null;
  currency?: string | null;
  country_code?: string | null;
};

function asPositiveNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function rowToSearchProduct(row: SearchRow, currencyCode: CurrencyCode) {
  const name = String(row.product_name ?? "").trim();
  const price = asPositiveNumber(row.lowest_price);
  const originalPrice = asPositiveNumber(row.original_price) ?? price ?? 0;
  const imageUrl = String(row.image_url ?? "").trim();
  const productUrl = String(row.affiliate_url ?? row.external_url ?? "").trim();
  const store = String(row.store_name ?? row.provider ?? "Store").trim() || "Store";
  const provider = String(row.provider ?? store).trim().toLowerCase();
  if (!name || !price || !imageUrl || !productUrl) return null;
  if (!isUsableRemoteProductImageUrl(imageUrl)) return null;
  if (!/^https?:\/\//i.test(productUrl)) return null;
  const discount = originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0;
  const card = toProductCard({
    providerId: provider as never,
    externalId: String(row.id ?? `${provider}-${name}`),
    title: name,
    imageUrl,
    price,
    currency: String(row.currency ?? currencyCode),
    productUrl,
    affiliateUrl: productUrl,
    storeName: store,
  });
  if (!card) return null;
  return {
    ...card,
    name: card.title,
    title: card.title,
    imageSrc: card.image_url,
    original_price: originalPrice,
    originalPrice,
    discount,
    currency: card.currency || currencyCode,
    country_code: row.country_code ? String(row.country_code).toUpperCase() : undefined,
    store,
    store_slug: provider,
    storeSlug: provider,
    category: String(row.category ?? "general"),
    rating: 0,
    review_count: 0,
    in_stock: true,
    affiliate_url: card.product_url,
  };
}

function strictQueryTokens(query: string): string[] {
  const tokens = cleanSearchableText(query)
    .split(/\s+/)
    .map((t) => normalizeText(t).trim())
    .filter((t) => t.length > 1 && !GENERIC_QUERY_WORDS.has(t));
  return [...new Set(tokens)];
}

function titleMatchesStrictTokens(title: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = ` ${normalizeText(title)} `;
  return tokens.every((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(hay);
  });
}

function shouldExcludeAccessory(title: string, query: string): boolean {
  const intent = analyzeSearchQueryIntent(query);
  if (intent.wantsAccessory) return false;
  if (isRepairOrPartsListing(title.toLowerCase())) return true;
  return intent.family === "phone" ? hasHandsetAccessoryTerm(title) : hasAccessoryTerm(title);
}

function escapeIlike(value: string): string {
  return value.replace(/[%_(),.]/g, " ").replace(/\s+/g, " ").trim();
}

async function querySearchRows(searchQuery: string, originalQuery: string): Promise<SearchRow[]> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return [];
  const tokens = [...new Set(combinedSearchTokens(searchQuery, originalQuery))].map(escapeIlike).filter((t) => t.length > 1).slice(0, 6);
  if (tokens.length === 0) return [];

  // One lightweight projected Supabase read (no live provider scraping).
  // Strict AND for brand/model tokens prevents cross-brand noise (e.g. Oppo query returning Samsung cases).
  let req = supabase
    .from("lowest_prices_today")
    .select("id,product_name,lowest_price,original_price,store_name,provider,image_url,affiliate_url,external_url,category,currency,country_code")
    .not("image_url", "is", null)
    .neq("image_url", "")
    .gt("lowest_price", 0)
    .limit(120);

  for (const token of tokens.slice(0, 4)) {
    req = req.ilike("product_name", `%${token}%`);
  }

  const { data, error } = await req;
  if (error || !Array.isArray(data)) return [];
  return data as SearchRow[];
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const category = (url.searchParams.get("category") ?? "").trim().toLowerCase();
  const categoryQuery = category ? getCategorySearchKeyword(category) : "";
  const q = (url.searchParams.get("q") ?? categoryQuery).slice(0, MAX_QUERY_LENGTH);
  const requestedLimit = Number(url.searchParams.get("limit") ?? String(SEARCH_ENGINE_DEFAULTS.PAGE_SIZE));
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(1, Math.floor(requestedLimit)), SEARCH_ENGINE_DEFAULTS.PAGE_SIZE)
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;

  if (!q.trim()) return searchJson({ products: [], total: 0, storeCounts: {} });

  const trimmed = q.trim();
  const { translatedQuery, wasTranslated } = await translateSearchQuery(trimmed);
  const searchQuery = translatedQuery || trimmed;
  const country = getCountry(req, url);
  const currencyCode = resolveCurrencyForRequest(req, country) as CurrencyCode;

  const cacheKey = [trimmed.toLowerCase(), category, limit, country, currencyCode, "db-v3"].join("|");
  const cachedBody = readSearchApiCache(cacheKey);
  if (cachedBody) return searchJson(cachedBody);

  const rows = await querySearchRows(searchQuery, trimmed);
  const strictTokens = strictQueryTokens(`${trimmed} ${searchQuery}`);
  const mapped = rows
    .map((row) => rowToSearchProduct(row, currencyCode))
    .filter((row): row is NonNullable<ReturnType<typeof rowToSearchProduct>> => {
      if (!row) return false;
      const title = String(row.title ?? row.name ?? "");
      if (!titleMatchesStrictTokens(title, strictTokens)) return false;
      if (shouldExcludeAccessory(title, searchQuery)) return false;
      return true;
    });

  const categoryItems = category ? filterProductsForCategory(mapped as never, category) as typeof mapped : mapped;
  const balanced = interleaveByStorePriority(
    categoryItems,
    (row) => String(row.store_slug ?? row.provider ?? row.store ?? ""),
    country,
    limit,
  );

  const storeCounts: Record<string, number> = {};
  for (const product of balanced) {
    const key = normalizeStoreKey(String(product.store_slug ?? product.store ?? product.provider ?? "unknown")) || "unknown";
    storeCounts[key] = (storeCounts[key] ?? 0) + 1;
  }

  const body = {
    products: balanced,
    total: balanced.length,
    translated: wasTranslated ? searchQuery : null,
    storeCounts,
    hasMore: false,
    offset: 0,
    limit,
  };
  writeSearchApiCache(cacheKey, body);
  return searchJson(body);
}
