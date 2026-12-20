import {
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
} from "@/lib/memory-guard";

interface SearchCacheOptions {
  ttl?: number; // TTL in milliseconds
  maxEntries?: number;
}

interface SearchCacheStats {
  size: number;
  maxEntries: number;
  hitRate: number;
  hits: number;
  misses: number;
}

interface CacheStats {
  hits: number;
  misses: number;
}

class SearchCache {
  private cache: Map<string, unknown>;
  private defaultTTL: number;
  private maxEntries: number;
  private stats: CacheStats;

  constructor(options: SearchCacheOptions = {}) {
    this.cache = new Map();
    this.defaultTTL = options.ttl || MEMORY_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries || MEMORY_CACHE_MAX_ENTRIES;
    this.stats = { hits: 0, misses: 0 };
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if ((entry as { expiresAt: number }).expiresAt < now) {
        this.cache.delete(key);
      }
    }

    // If still over max entries, remove oldest entries
    if (this.cache.size >= this.maxEntries) {
      const entriesToDelete = this.cache.size - this.maxEntries + 1;
      const keysToDelete = Array.from(this.cache.keys()).slice(0, entriesToDelete);
      keysToDelete.forEach(key => this.cache.delete(key));
    }
  }

  private generateKey(query: string, options: Record<string, unknown> = {}): string {
    const optionsStr = JSON.stringify(options);
    return `${query.toLowerCase().trim()}:${optionsStr}`;
  }

  set(key: string, data: unknown, ttl?: number): void {
    this.cleanup();
    this.cache.set(key, {
      data,
      expiresAt: Date.now() + (ttl || MEMORY_CACHE_TTL_MS),
      query: key,
    });
  }

  get(key: string): unknown | null {
    const entry = this.cache.get(key);
    if (!entry) {
      this.stats.misses++;
      return null;
    }

    if (Date.now() > (entry as { expiresAt: number }).expiresAt) {
      this.cache.delete(key);
      this.stats.misses++;
      return null;
    }

    this.stats.hits++;
    return (entry as { data: unknown }).data;
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(): void {
    this.cache.clear();
    this.stats = { hits: 0, misses: 0 };
  }

  getStats(): SearchCacheStats {
    const total = this.stats.hits + this.stats.misses;
    return {
      size: this.cache.size,
      maxEntries: this.maxEntries,
      hitRate: total > 0 ? this.stats.hits / total : 0,
      hits: this.stats.hits,
      misses: this.stats.misses,
    };
  }

  // Search-specific cache methods
  async getOrFetch(
    query: string,
    fetcher: () => Promise<unknown>,
    options: {
      ttl?: number;
      language?: string;
      sort?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<unknown> {
    // Try cache first
    const cached = this.get(query);
    if (cached) {
      return cached;
    }

    // Fetch fresh data
    try {
      const data = await fetcher();
      this.set(query, data, options.ttl || MEMORY_CACHE_TTL_MS);
      return data;
    } catch (error) {
      console.error('[SearchCache] Fetch failed:', error);
      throw error;
    }
  }

  // Clear all cache entries
  clearAll(): void {
    this.cache.clear();
    this.stats = { hits: 0, misses: 0 };
  }
}

// Export singleton instance
export const searchCache = new SearchCache({
  ttl: MEMORY_CACHE_TTL_MS,
  maxEntries: MEMORY_CACHE_MAX_ENTRIES,
});

export type { SearchCacheOptions, SearchCacheStats };