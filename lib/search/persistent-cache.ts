import { after } from "next/server";
import type { SearchResultItem } from "@/lib/data/homepage";
import { resolveProviderId } from "@/lib/providers/registry";
import { enqueueBackgroundTask } from "@/lib/utils/background-tasks";
import { setBoundedCacheEntry } from "@/lib/utils/bounded-map-cache";
import { searchProducts } from "@/lib/search/engine";
import {
  PERSISTENT_SEARCH_INCOMPLETE_TTL_MS,
  PERSISTENT_SEARCH_MAX_ITEMS,
  buildPersistentSearchKey,
  getMissingCriticalSearchProviders,
  isIncompletePersistentSearchPool,
  isPersistentSearchCacheEnabled,
  isPersistentSearchEntryStale,
  readPersistentSearchCache,
  type PersistentSearchOptions,
} from "@/lib/search/persistent-cache-store";

/** Low-RAM live fetch budget for the background/stale search refresh. */
const LOW_RAM_PROVIDER_TIMEOUT_MS = 4_000;
const LOW_RAM_PROVIDER_CONCURRENCY = 4;
const LOW_RAM_MAX_LISTINGS_PER_PROVIDER = 32;
const MEMORY_SEARCH_TTL_MS = 10 * 60 * 1000;
const MEMORY_SEARCH_MAX_ENTRIES = 150;

type SlimSearchItem = {
  id: string;
  title: string;
  price: number;
  original_price: number;
  store: string;
  image_url: string;
  product_url: string;
  category: string;
  rating: number;
  review_count: number;
  currency?: string;
  country_code?: string;
  in_stock?: boolean;
  condition?: SearchResultItem["condition"];
  sales_count?: number;
};

type SearchResultItemWithProductUrl = SearchResultItem & { productUrl?: string };

const memorySearchCache = new Map<
  string,
  { items: SlimSearchItem[]; expiresAt: number }
>();
const inflightBuilds = new Map<string, Promise<SearchResultItem[]>>();

/** Strict budget for the DB-first pool served before any live refresh. */
const FAST_DB_POOL_TIMEOUT_MS = 1_500;

function projectSearchItem(item: SearchResultItem): SlimSearchItem {
  const source = item as SearchResultItemWithProductUrl;
  const price = Number.isFinite(source.price) ? source.price : 0;
  const originalPrice = Number.isFinite(source.originalPrice)
    ? source.originalPrice
    : price;
  const slim: SlimSearchItem = {
    id: source.id,
    title: source.name ?? "",
    price,
    original_price: originalPrice,
    store: source.store ?? source.storeSlug ?? "",
    image_url: source.imageSrc ?? "",
    product_url: source.affiliateUrl ?? source.productUrl ?? "",
    category: source.category ?? "",
    rating: source.rating ?? 0,
    review_count: source.reviewCount ?? 0,
  };
  if (source.currency) slim.currency = source.currency;
  if (source.countryCode) slim.country_code = source.countryCode;
  if (source.inStock !== undefined) slim.in_stock = source.inStock;
  if (source.condition) slim.condition = source.condition;
  if (source.salesCount !== undefined) slim.sales_count = source.salesCount;
  return slim;
}

function expandSlimSearchItem(item: SlimSearchItem): SearchResultItem {
  const price = Number.isFinite(item.price) ? item.price : 0;
  const originalPrice = Number.isFinite(item.original_price)
    ? item.original_price
    : price;
  const discount =
    originalPrice > price
      ? Math.round(((originalPrice - price) / originalPrice) * 100)
      : 0;
  const expanded: SearchResultItem = {
    id: item.id,
    name: item.title,
    imageSrc: item.image_url,
    emoji: "🛍️",
    price,
    originalPrice,
    discount,
    store: item.store,
    storeSlug: resolveProviderId(item.store),
    rating: item.rating,
    reviewCount: item.review_count,
    inStock: item.in_stock ?? true,
    category: item.category,
    affiliateUrl: item.product_url,
  };
  if (item.currency) expanded.currency = item.currency;
  if (item.country_code) expanded.countryCode = item.country_code;
  if (item.condition) expanded.condition = item.condition;
  if (item.sales_count !== undefined) expanded.salesCount = item.sales_count;
  return expanded;
}

function readSlimSearchItems(
  items: readonly SlimSearchItem[],
  limit: number,
): SearchResultItem[] {
  return items.slice(0, limit).map(expandSlimSearchItem);
}

function touchMemorySearchEntry(key: string): void {
  const entry = memorySearchCache.get(key);
  if (!entry) return;
  memorySearchCache.delete(key);
  memorySearchCache.set(key, entry);
}

function rememberSearchPool(
  key: string,
  items: SearchResultItem[],
): SlimSearchItem[] | null {
  if (items.length === 0) return null;
  const projected = items.map(projectSearchItem);
  memorySearchCache.delete(key);
  setBoundedCacheEntry(
    memorySearchCache,
    key,
    { items: projected, expiresAt: Date.now() + MEMORY_SEARCH_TTL_MS },
    MEMORY_SEARCH_MAX_ENTRIES,
  );
  return projected;
}

export function clearSearchMemoryCacheForTests(): void {
  memorySearchCache.clear();
}

function lowRamSearchOptions(options: PersistentSearchOptions) {
  return {
    optimizeForDeviceIntent: true as const,
    sortBy: options.sortBy,
    ...(options.activeCurrency ? { activeCurrency: options.activeCurrency } : {}),
    ...(options.useFuzzyMatch ? { useFuzzyMatch: true } : {}),
    ...(options.originalQuery ? { originalQuery: options.originalQuery } : {}),
    lowRam: true as const,
    providerTimeoutMs: LOW_RAM_PROVIDER_TIMEOUT_MS,
    providerConcurrency: LOW_RAM_PROVIDER_CONCURRENCY,
    maxListingsPerProvider: LOW_RAM_MAX_LISTINGS_PER_PROVIDER,
  };
}

/**
 * Build the full balanced pool (always the 60-item cache cap) so page 1 and
 * "load more" share ONE persisted universe. Callers slice to their own limit.
 */
async function buildLiveSearchPool(
  query: string,
  options: PersistentSearchOptions,
): Promise<SearchResultItem[]> {
  return searchProducts(
    query,
    PERSISTENT_SEARCH_MAX_ITEMS,
    lowRamSearchOptions(options),
  );
}

/**
 * DB-first pool for cold cache misses: reads the real Supabase catalog on a
 * strict budget so the page paints immediately, and leaves the slower balanced
 * live build to the background refresh. Returns an empty array when the DB has
 * no genuine match (callers then fall back to the live build).
 */
export async function getDatabaseFirstSearchPool(
  query: string,
  limit: number,
  options: PersistentSearchOptions = {},
): Promise<SearchResultItem[]> {
  const key = buildPersistentSearchKey(query, options);
  const sliceLimit = Math.min(limit, PERSISTENT_SEARCH_MAX_ITEMS);

  const memory = memorySearchCache.get(key);
  if (memory && memory.expiresAt > Date.now()) {
    touchMemorySearchEntry(key);
    return readSlimSearchItems(memory.items, sliceLimit);
  }

  try {
    const { getSearchResultsFromDatabase } = await import(
      "@/lib/integration/database-catalog"
    );
    const items = await getSearchResultsFromDatabase(
      query,
      PERSISTENT_SEARCH_MAX_ITEMS,
      {
        timeoutMs: FAST_DB_POOL_TIMEOUT_MS,
        ...(options.useFuzzyMatch ? { useFuzzyMatch: true } : {}),
        ...(options.originalQuery ? { originalQuery: options.originalQuery } : {}),
      },
    );
    if (items.length === 0) return [];
    const projected = rememberSearchPool(key, items);
    return projected
      ? readSlimSearchItems(projected, sliceLimit)
      : items.slice(0, sliceLimit);
  } catch {
    return [];
  }
}

/**
 * Cache-first read. Returns the persisted balanced pool immediately; a stale
 * entry is served as-is while a low-RAM refresh runs after the response.
 */
export async function getCachedSearchResult(
  query: string,
  limit: number,
  options: PersistentSearchOptions = {},
): Promise<SearchResultItem[] | null> {
  const key = buildPersistentSearchKey(query, options);
  const sliceLimit = Math.min(limit, PERSISTENT_SEARCH_MAX_ITEMS);
  const memory = memorySearchCache.get(key);
  if (memory && memory.expiresAt > Date.now()) {
    touchMemorySearchEntry(key);
    const memoryItems = memory.items.map(expandSlimSearchItem);
    const memoryAge = Date.now() - (memory.expiresAt - MEMORY_SEARCH_TTL_MS);
    const incomplete = isIncompletePersistentSearchPool(memoryItems);
    if (!incomplete || memoryAge <= PERSISTENT_SEARCH_INCOMPLETE_TTL_MS) {
      return memoryItems.slice(0, sliceLimit);
    }
    memorySearchCache.delete(key);
    if (getMissingCriticalSearchProviders(memoryItems).length > 0) {
      scheduleSearchCacheRefresh(query, options);
    }
  }
  if (!isPersistentSearchCacheEnabled()) return null;

  const entry = await readPersistentSearchCache(key);
  if (!entry) return null;

  const incomplete = isIncompletePersistentSearchPool(entry.items);
  const missing = getMissingCriticalSearchProviders(entry.items);
  if (missing.length > 0) {
    scheduleSearchCacheRefresh(query, options);
  }
  if (incomplete) {
    const fetchedAt = Date.parse(entry.fetchedAt);
    const age = Number.isFinite(fetchedAt)
      ? Date.now() - fetchedAt
      : Number.POSITIVE_INFINITY;
    if (age > PERSISTENT_SEARCH_INCOMPLETE_TTL_MS) {
      console.warn(
        `[search-cache] bypass incomplete pool for "${query}" (items=${entry.items.length}, missing: ${
          missing.join(", ") || "none"
        })`,
      );
      return null;
    }
  } else if (isPersistentSearchEntryStale(entry.fetchedAt)) {
    scheduleSearchCacheRefresh(query, options);
  }

  const projected = rememberSearchPool(key, entry.items);
  return projected
    ? readSlimSearchItems(projected, sliceLimit)
    : entry.items.slice(0, sliceLimit);
}

/**
 * Cache miss: build the pool once (deduping concurrent identical misses),
 * cache it in memory, and return it. Subsequent reads are served by the cache.
 */
export async function buildAndCacheSearchResult(
  query: string,
  limit: number,
  options: PersistentSearchOptions = {},
): Promise<SearchResultItem[]> {
  const key = buildPersistentSearchKey(query, options);
  const sliceLimit = Math.min(limit, PERSISTENT_SEARCH_MAX_ITEMS);
  let build = inflightBuilds.get(key);
  if (!build) {
    build = (async () => {
      const items = await buildLiveSearchPool(query, options);
      rememberSearchPool(key, items);
      return items;
    })().finally(() => {
      inflightBuilds.delete(key);
    });
    inflightBuilds.set(key, build);
  }

  const items = await build;
  const projected = memorySearchCache.get(key)?.items;
  return projected
    ? readSlimSearchItems(projected, sliceLimit)
    : items.slice(0, sliceLimit);
}

/** Schedule a stale-while-revalidate refresh after the current response. */
export function scheduleSearchCacheRefresh(
  query: string,
  options: PersistentSearchOptions = {},
): void {
  if (!isPersistentSearchCacheEnabled()) return;
  const key = buildPersistentSearchKey(query, options);
  const taskKey = `search-refresh:${key}`;

  const run = async () => {
    try {
      const items = await buildLiveSearchPool(query, options);
      if (items.length > 0) {
        rememberSearchPool(key, items);
      }
    } catch {
      // Keep the previously cached pool when a refresh fails.
    }
  };

  const enqueue = () => {
    enqueueBackgroundTask(taskKey, run);
  };

  try {
    after(enqueue);
  } catch {
    enqueue();
  }
}
