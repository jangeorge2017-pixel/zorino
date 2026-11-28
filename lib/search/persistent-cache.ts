import { after } from "next/server";
import type { SearchResultItem } from "@/lib/data/homepage";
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
const MEMORY_SEARCH_TTL_MS = 15 * 60 * 1000;
const MEMORY_SEARCH_MAX_ENTRIES = 300;

const memorySearchCache = new Map<
  string,
  { items: SearchResultItem[]; expiresAt: number }
>();
const inflightBuilds = new Map<string, Promise<SearchResultItem[]>>();
const inflightRefreshes = new Set<string>();

function touchMemorySearchEntry(key: string): void {
  const entry = memorySearchCache.get(key);
  if (!entry) return;
  memorySearchCache.delete(key);
  memorySearchCache.set(key, entry);
}

function rememberSearchPool(key: string, items: SearchResultItem[]): void {
  if (items.length === 0) return;
  memorySearchCache.delete(key);
  setBoundedCacheEntry(
    memorySearchCache,
    key,
    { items, expiresAt: Date.now() + MEMORY_SEARCH_TTL_MS },
    MEMORY_SEARCH_MAX_ENTRIES,
  );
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
    const memoryAge = Date.now() - (memory.expiresAt - MEMORY_SEARCH_TTL_MS);
    const incomplete = isIncompletePersistentSearchPool(memory.items);
    if (!incomplete || memoryAge <= PERSISTENT_SEARCH_INCOMPLETE_TTL_MS) {
      return memory.items.slice(0, sliceLimit);
    }
    memorySearchCache.delete(key);
    if (getMissingCriticalSearchProviders(memory.items).length > 0) {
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

  rememberSearchPool(key, entry.items);
  return entry.items.slice(0, sliceLimit);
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
  let build = inflightBuilds.get(key);
  if (!build) {
    build = (async () => {
      const items = await buildLiveSearchPool(query, options);
      if (items.length > 0) {
        rememberSearchPool(key, items);
      }
      return items;
    })().finally(() => {
      inflightBuilds.delete(key);
    });
    inflightBuilds.set(key, build);
  }

  const items = await build;
  return items.slice(0, Math.min(limit, PERSISTENT_SEARCH_MAX_ITEMS));
}

/** Schedule a stale-while-revalidate refresh after the current response. */
export function scheduleSearchCacheRefresh(
  query: string,
  options: PersistentSearchOptions = {},
): void {
  if (!isPersistentSearchCacheEnabled()) return;
  const key = buildPersistentSearchKey(query, options);
  if (inflightRefreshes.has(key)) return;
  inflightRefreshes.add(key);

  const run = async () => {
    try {
      const items = await buildLiveSearchPool(query, options);
      if (items.length > 0) {
        rememberSearchPool(key, items);
      }
    } catch {
      // Keep the previously cached pool when a refresh fails.
    } finally {
      inflightRefreshes.delete(key);
    }
  };

  try {
    after(() => {
      void run();
    });
  } catch {
    void run();
  }
}
