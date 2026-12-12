/**
 * Insert into a Map-backed cache while enforcing a maximum entry count.
 *
 * Eviction order: expired entries first (using their `expiresAt`), then the
 * oldest inserted entry, so the cache can never grow without bound. Shared by
 * the search, canonical-search and device-count caches so the bounding policy
 * lives in exactly one place.
 */
export function setBoundedCacheEntry<K, V extends { expiresAt: number }>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number,
): void {
  if (cache.size >= maxEntries) {
    const now = Date.now();
    for (const [existingKey, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(existingKey);
    }
    while (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

/**
 * Read a Map-backed cache entry, dropping it when expired and refreshing its
 * insertion recency on a hit. Refreshing recency makes the oldest-insertion
 * eviction in {@link setBoundedCacheEntry} behave as LRU (frequently read keys
 * survive) instead of FIFO, so bounded caches keep the entries that matter.
 */
export function readBoundedCacheEntry<K, V extends { expiresAt: number }>(
  cache: Map<K, V>,
  key: K,
  now: number = Date.now(),
): V | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}
