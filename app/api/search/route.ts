import { NextRequest, NextResponse } from "next/server";
import { getSearchResultsPage } from "@/lib/data/homepage";
import type { CurrencyCode } from "@/lib/international/config";
import { isSupportedCountry, type CountryCode } from "@/lib/international/config";
import {
  detectCountryFromHeaders,
  resolveCurrencyForRequest,
} from "@/lib/international/detect";
import {
  interleaveByStoreRoundRobin,
  SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  SEARCH_ENGINE_DEFAULTS,
  storeRoundRobinKey,
  toProductCard,
} from "@/lib/search/types";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { translateSearchQuery } from "@/lib/search/query-translation";
import {
  filterProductsForCategory,
  getCategorySearchKeyword,
} from "@/lib/data/category-keywords";
import {
  countDistinctStores,
  fetchLiveMultiStoreFallback,
  LIVE_MULTI_STORE_MIN_STORES,
  mergeFallbackSearchItems,
} from "@/lib/search/live-store-fallback";
import { analyzeSearchQueryIntent } from "@/lib/search/query-intent";
import { hasAccessoryTerm, hasHandsetAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { isRepairOrPartsListing } from "@/lib/search/relevance";
import { cleanSearchableText, normalizeText } from "@/lib/search/text-normalization";

export const maxDuration = 60;

const MAX_QUERY_LENGTH = 120;

// Bounded in-memory LRU for repeated searches (typing back/forth, compare
// revisits). Read-only: nothing is written back to the database.
const SEARCH_API_CACHE_TTL_MS = 10 * 60_000;
const SEARCH_API_CACHE_MAX_ENTRIES = 30;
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

const EGYPT_LOCAL_STORES = new Set(["amazon-eg","noon","jumia","btech","b-tech","carrefour","raneen","eldokan","dubaiphone","2b","twob"]);
const EGYPT_SHIPPING_STORES = new Set(["amazon","aliexpress","ebay","shein","cj","cjdropshipping","admitad"]);
const MENA_STORES = new Set(["noon","amazon","amazon-eg","shein","aliexpress","ebay","jumia","namshi"]);
const GLOBAL_STORES = new Set(["amazon","ebay","aliexpress","shein","walmart","bestbuy","best-buy","cjdropshipping","admitad"]);

function normalizeStoreKey(value?: string | null) { return (value || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""); }
function getCountry(req: NextRequest, url: URL): CountryCode {
  const explicit = (url.searchParams.get("country") || url.searchParams.get("region") || req.headers.get("x-country") || "").toUpperCase();
  if (explicit === "UK") return "GB";
  if (isSupportedCountry(explicit)) return explicit;
  const headerCountry = (req.headers.get("x-vercel-ip-country") || req.headers.get("cf-ipcountry") || req.headers.get("x-country-code") || req.headers.get("cloudfront-viewer-country") || "").toUpperCase();
  if (headerCountry && isSupportedCountry(headerCountry)) return headerCountry;
  if (headerCountry === "UK") return "GB";
  const detected = detectCountryFromHeaders(req);
  // Default to EG for unspecified/ambiguous visitors (Zorino primary market), unless locale/header gave a specific supported country.
  const hasGeoSignal = Boolean(headerCountry) || /\/(en|ar)(\/|$)/.test(url.pathname) === false;
  return detected === "US" && !headerCountry ? "EG" : detected;
}
function storeTier(slug: string, country: CountryCode): 0 | 1 {
  const s = normalizeStoreKey(slug);
  if (country === "EG") return (EGYPT_LOCAL_STORES.has(s) || s.includes("noon-eg") || s.includes("amazon-eg")) ? 0 : (EGYPT_SHIPPING_STORES.has(s) ? 1 : 1);
  const mena = new Set(["SA","AE","KW","QA","BH","OM","JO","LB","MA","DZ","TN","EG"]);
  if (mena.has(country)) return MENA_STORES.has(s) ? 0 : 1;
  return GLOBAL_STORES.has(s) ? 0 : 1;
}
function interleaveByGeoTier<T>(items: T[], keyFn: (item: T) => string, country: CountryCode, limit: number, maxPerStore: number): T[] {
  const tier0: T[] = []; const tier1: T[] = [];
  for (const item of items) (storeTier(keyFn(item), country) === 0 ? tier0 : tier1).push(item);
  const out0 = interleaveByStoreRoundRobin(tier0, keyFn, limit, maxPerStore);
  if (out0.length >= limit) return out0.slice(0, limit);
  const out1 = interleaveByStoreRoundRobin(tier1, keyFn, limit - out0.length, maxPerStore);
  return [...out0, ...out1];
}

const GENERIC_QUERY_WORDS = new Set([
  "case","cover","phone","mobile","mobiles","laptop","tv","television","washing","machine","washer","dryer","appliance","tablet","watch","camera","console","headphones","earbuds","speaker","monitor","printer","refrigerator","fridge","freezer","microwave","oven","cooker","stove","air","conditioner","fan","heater","vacuum","blender","kettle","toaster","gaming","smart","original","new","buy","price","best","for","with","and","the","a","an","mini","portable","small",
  "جراب","كفر","غلاف","حافظة","موبايل","هاتف","جوال","تليفون","محمول","تليفونات","هواتف","غساله","غسالة","تلفزيون","تلفاز","لابتوب","لاب","تابلت","ساعة","كاميرا","سماعة","سماعات","شاحن","شاشة","مكيف","بوتجاز","بوتاجاز","فرن","ثلاجه","ثلاجة","مكنسه","مكنسة","صغيرة","محمولة","مصغرة",
]);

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

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const category = (url.searchParams.get("category") ?? "").trim().toLowerCase();
  const categoryQuery = category ? getCategorySearchKeyword(category) : "";
  const q = (url.searchParams.get("q") ?? categoryQuery).slice(0, MAX_QUERY_LENGTH);
  const requestedLimit = Number(
    url.searchParams.get("limit") ?? String(SEARCH_ENGINE_DEFAULTS.PAGE_SIZE),
  );
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(1, Math.floor(requestedLimit)), SEARCH_ENGINE_DEFAULTS.PAGE_SIZE)
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;

  if (!q.trim()) {
    return searchJson({ products: [], total: 0, storeCounts: {} });
  }

  const trimmed = q.trim();
  const { translatedQuery, wasTranslated } = await translateSearchQuery(trimmed);
  const searchQuery = translatedQuery || trimmed;

  const country = getCountry(req, url);
  const currencyCode = resolveCurrencyForRequest(req, country) as CurrencyCode;

  const cacheKey = [trimmed.toLowerCase(), category, limit, country, currencyCode, "geo-v1"].join("|");
  const cachedBody = readSearchApiCache(cacheKey);
  if (cachedBody) return searchJson(cachedBody);

  const candidateLimit = Math.min(
    SEARCH_ENGINE_DEFAULTS.MAX_DISPLAY_LIMIT,
    Math.max(limit * 8, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE),
  );
  const page = await getSearchResultsPage(
    searchQuery,
    0,
    candidateLimit,
    "relevance",
    currencyCode,
    trimmed,
  );

  const categoryItems = category
    ? filterProductsForCategory(page.items, category)
    : page.items;

  let mergedItems = categoryItems;
  let addedFallbackItems = 0;
  if (countDistinctStores(mergedItems) < LIVE_MULTI_STORE_MIN_STORES) {
    const fallback = await fetchLiveMultiStoreFallback(searchQuery, {
      originalQuery: searchQuery,
    });
    if (fallback.items.length > 0) {
      mergedItems = mergeFallbackSearchItems(mergedItems, fallback.items);
      addedFallbackItems = Math.max(0, mergedItems.length - categoryItems.length);
      console.log(
        `[api/search] live multi-store fallback providers=[${fallback.providers.join(",")}] items=${fallback.items.length} query="${searchQuery}"`,
      );
    }
  }

  const strictTokens = strictQueryTokens(searchQuery || trimmed);
  const cards = mergedItems
    .map((item) => ({ item, card: item.productCard ?? toProductCard(item) }))
    .filter(
      (row): row is { item: (typeof page.items)[number]; card: NonNullable<ReturnType<typeof toProductCard>> } =>
        row.card !== null &&
        isUsableRemoteProductImageUrl(row.card.image_url) &&
        !shouldExcludeAccessory(String(row.card.title ?? row.item.name ?? ""), searchQuery) &&
        titleMatchesStrictTokens(String(row.card.title ?? row.item.name ?? ""), strictTokens),
    );
  const balanced = interleaveByGeoTier(
    cards,
    (row) =>
      storeRoundRobinKey({
        storeSlug: row.item.storeSlug,
        store: row.item.store,
        store_name: row.card.store_name,
        provider: row.card.provider,
      }),
    country,
    limit,
    SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  );
  const products = balanced.map(({ item, card }) => ({
    ...card,
    name: card.title,
    title: card.title,
    imageSrc: card.image_url,
    original_price: item.originalPrice,
    originalPrice: item.originalPrice,
    discount: item.discount,
    currency: card.currency || currencyCode,
    country_code: item.countryCode,
    store: card.store_name,
    store_slug: item.storeSlug || card.provider,
    storeSlug: item.storeSlug || card.provider,
    category: item.category,
    rating: item.rating,
    review_count: item.reviewCount,
    in_stock: item.inStock,
    affiliate_url: card.product_url,
    condition: item.condition,
  }));

  const storeCounts: Record<string, number> = {};
  for (const product of products) {
    const key = storeRoundRobinKey({
      storeSlug: product.store_slug,
      store: product.store,
      provider: product.provider,
    });
    storeCounts[key] = (storeCounts[key] ?? 0) + 1;
  }

  const body = {
    products,
    total: category
      ? products.length
      : Math.max(page.total, categoryItems.length) + addedFallbackItems,
    translated: wasTranslated ? searchQuery : null,
    storeCounts,
    hasMore: category ? false : page.hasMore,
    offset: 0,
    limit,
  };
  writeSearchApiCache(cacheKey, body);
  return searchJson(body);
}
