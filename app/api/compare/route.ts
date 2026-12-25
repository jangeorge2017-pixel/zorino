import { after, NextRequest, NextResponse } from "next/server";
import {
  logMemoryUsage,
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
  shouldSkipLiveFetch,
} from "@/lib/memory-guard";
import { compareProductsForQuery } from "@/lib/data/multi-store-comparison";
import { enqueueBackgroundTask } from "@/lib/utils/background-tasks";
import type { CompareOffer, CompareProductResult } from "@/services/compare";

export const maxDuration = 60;

const MAX_QUERY_LENGTH = 120;
const MAX_COMPARE_GROUPS = 4;
const DEFAULT_COMPARE_GROUPS = 3;
const COMPARE_API_CACHE_TTL_MS = MEMORY_CACHE_TTL_MS;
const COMPARE_API_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;

type SlimOffer = {
  id: string;
  storeId: string;
  store: string;
  provider: string | null;
  price: number;
  originalPrice: number | null;
  currency: string;
  productUrl: string | null;
  inStock: boolean;
  isLowest: boolean;
  discountPercent: number;
};

type SlimCompareProduct = {
  id: string;
  name: string;
  imageUrl: string;
  brand: string | null;
  categorySlug: string | null;
  currency: string;
  rating: number | null;
  reviewCount: number;
  offers: SlimOffer[];
  lowestPrice: number;
  highestPrice: number;
  providerCount: number;
  savingsPercent: number;
  cheapestStoreName: string;
  detailHref: string | null;
};

type CompareResponse = {
  query: string;
  total: number;
  products: SlimCompareProduct[];
};

type CompareCacheEntry = { body: CompareResponse; expiresAt: number };
const compareApiCache = new Map<string, CompareCacheEntry>();

function readCompareApiCache(key: string): CompareResponse | null {
  const cached = compareApiCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    compareApiCache.delete(key);
    return null;
  }
  compareApiCache.delete(key);
  compareApiCache.set(key, cached);
  return cached.body;
}

function writeCompareApiCache(key: string, body: CompareResponse): void {
  if (body.total <= 0 || body.products.length === 0) return;
  compareApiCache.delete(key);
  compareApiCache.set(key, {
    body,
    expiresAt: Date.now() + COMPARE_API_CACHE_TTL_MS,
  });
  while (compareApiCache.size > COMPARE_API_CACHE_MAX_ENTRIES) {
    const oldest = compareApiCache.keys().next().value;
    if (oldest === undefined) break;
    compareApiCache.delete(oldest);
  }
}

function compareJson(body: CompareResponse): NextResponse {
  const response = NextResponse.json(body);
  response.headers.set(
    "Cache-Control",
    "public, s-maxage=300, stale-while-revalidate=600",
  );
  response.headers.set(
    "Vary",
    "Cookie, x-vercel-ip-country, cf-ipcountry, x-country-code, cloudfront-viewer-country, accept-language",
  );
  return response;
}

function slimOffer(offer: CompareOffer): SlimOffer {
  return {
    id: offer.id,
    storeId: offer.storeId,
    store: offer.store?.name ?? offer.provider ?? "Store",
    provider: offer.provider ?? null,
    price: offer.price,
    originalPrice: offer.originalPrice ?? null,
    currency: offer.currency,
    productUrl: offer.externalUrl ?? null,
    inStock: offer.inStock,
    isLowest: offer.isLowest === true,
    discountPercent: offer.discountPercent,
  };
}

function slimCompareProduct(result: CompareProductResult): SlimCompareProduct {
  const product = result.product;
  return {
    id: product.id,
    name: product.name,
    imageUrl: product.imageUrl,
    brand: product.brand ?? null,
    categorySlug: product.categorySlug ?? null,
    currency: product.currency,
    rating: product.rating ?? null,
    reviewCount: product.reviewCount,
    offers: result.offers.map(slimOffer),
    lowestPrice: result.lowestPrice,
    highestPrice: result.highestPrice,
    providerCount: result.providerCount,
    savingsPercent: result.savingsPercent,
    cheapestStoreName: result.cheapestStoreName,
    detailHref: result.detailHref ?? null,
  };
}

export async function GET(req: NextRequest) {
  logMemoryUsage("api-compare:start");
  const url = new URL(req.url);
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, MAX_QUERY_LENGTH);
  const productId = (url.searchParams.get("productId") ?? "").trim();
  if (!query && !productId) return compareJson({ query: "", total: 0, products: [] });

  const requestedLimit = Number(url.searchParams.get("limit") ?? DEFAULT_COMPARE_GROUPS);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(1, Math.floor(requestedLimit)), MAX_COMPARE_GROUPS)
    : DEFAULT_COMPARE_GROUPS;

  const cacheKey = `${query.toLowerCase()}|${productId.toLowerCase()}|${limit}`;
  const cached = readCompareApiCache(cacheKey);
  if (cached) return compareJson(cached);

  try {
    // Fast first paint: strict-timeout DB-only comparison. The full store
    // fan-out (per-store slices + live top-up) runs after the response and
    // replaces the cached body once it has more genuine offers.
    const results = await compareProductsForQuery(query || productId, limit, { fast: true, productId: productId || undefined });
    const body: CompareResponse = {
      query,
      total: results.length,
      products: results.map(slimCompareProduct),
    };
    writeCompareApiCache(cacheKey, body);

    try {
      if (!shouldSkipLiveFetch()) {
        after(() => {
          enqueueBackgroundTask(`compare-warm:${cacheKey}`, async () => {
          const full = await compareProductsForQuery(query || productId, limit, { productId: productId || undefined });
          if (full.length < body.total) return;
          writeCompareApiCache(cacheKey, {
            query,
            total: full.length,
            products: full.map(slimCompareProduct),
          });
          });
        });
      }
    } catch {
      // No request scope — skip the warm-up.
    }

    return compareJson(body);
  } catch (error) {
    console.error("[api/compare] Comparison failed:", error);
    return compareJson({ query, total: 0, products: [] });
  }
}
