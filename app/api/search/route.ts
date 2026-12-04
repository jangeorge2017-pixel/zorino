import { NextRequest, NextResponse } from "next/server";
import { getSearchResultsPage } from "@/lib/data/homepage";
import type { CurrencyCode } from "@/lib/international/config";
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
import { isWebSupabaseOnly } from "@/lib/sync/config";
import {
  countDistinctStores,
  fetchLiveMultiStoreFallback,
  getMissingLiveFallbackProviders,
  LIVE_MULTI_STORE_MIN_STORES,
  mergeFallbackSearchItems,
} from "@/lib/search/live-store-fallback";

export const maxDuration = 60;

const MAX_QUERY_LENGTH = 120;

// Bounded in-memory LRU for repeated searches (typing back/forth, compare
// revisits). Read-only: nothing is written back to the database.
const SEARCH_API_CACHE_TTL_MS = 3 * 60_000;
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
  let translatedQuery: string;
  let wasTranslated: boolean;
  try {
    ({ translatedQuery, wasTranslated } = await translateSearchQuery(trimmed));
  } catch (error) {
    console.error("[api/search] Query translation failed:", error);
    return searchJson({
      products: [],
      total: 0,
      translated: null,
      storeCounts: {},
      hasMore: false,
      offset: 0,
      limit,
    });
  }
  const searchQuery = translatedQuery || trimmed;

  const country = detectCountryFromHeaders(req);
  const currencyCode = resolveCurrencyForRequest(req, country) as CurrencyCode;

  const cacheKey = [trimmed.toLowerCase(), category, limit, country, currencyCode].join("|");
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
  if (
    !isWebSupabaseOnly() &&
    category &&
    countDistinctStores(mergedItems) < LIVE_MULTI_STORE_MIN_STORES
  ) {
    const fallback = await fetchLiveMultiStoreFallback(searchQuery, {
      originalQuery: trimmed,
      providerIds: getMissingLiveFallbackProviders(mergedItems),
    });
    const fallbackItems = filterProductsForCategory(fallback.items, category);
    if (fallbackItems.length > 0) {
      mergedItems = mergeFallbackSearchItems(mergedItems, fallbackItems);
      addedFallbackItems = Math.max(0, mergedItems.length - categoryItems.length);
      console.log(
        `[api/search] live multi-store fallback providers=[${fallback.providers.join(",")}] items=${fallback.items.length} query="${searchQuery}"`,
      );
    }
  }

  const cards = mergedItems
    .map((item) => ({ item, card: item.productCard ?? toProductCard(item) }))
    .filter(
      (row): row is { item: (typeof page.items)[number]; card: NonNullable<ReturnType<typeof toProductCard>> } =>
        row.card !== null && isUsableRemoteProductImageUrl(row.card.image_url),
    );
  const balanced = interleaveByStoreRoundRobin(
    cards,
    (row) =>
      storeRoundRobinKey({
        storeSlug: row.item.storeSlug,
        store: row.item.store,
        store_name: row.card.store_name,
        provider: row.card.provider,
      }),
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
