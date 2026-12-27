import {
  readBoundedCacheEntry,
  setBoundedCacheEntry,
} from "@/lib/utils/bounded-map-cache";

export const WEB_CACHE_TTL_MS = 10 * 60 * 1000;
export const WEB_CACHE_MAX_ENTRIES = 150;

type WebCacheEntry<T> = { value: T; expiresAt: number };

const webResponseCache = new Map<string, WebCacheEntry<unknown>>();
const inflightResponses = new Map<string, Promise<unknown>>();

export function readWebCacheEntry<T>(key: string): T | null {
  const entry = readBoundedCacheEntry(webResponseCache, key);
  return entry ? (entry.value as T) : null;
}

export function writeWebCacheEntry<T>(
  key: string,
  value: T,
  ttlMs = WEB_CACHE_TTL_MS,
): void {
  setBoundedCacheEntry(
    webResponseCache,
    key,
    { value, expiresAt: Date.now() + ttlMs },
    WEB_CACHE_MAX_ENTRIES,
  );
}

function isEmptyOrZeroFallback(value: unknown): boolean {
  if (value === null || value === undefined || value === 0) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    const obj = value as { data?: unknown; total?: unknown; products?: unknown };
    if (Array.isArray(obj.data) && obj.data.length === 0) return true;
    if (Array.isArray(obj.products) && obj.products.length === 0) return true;
    if (obj.total === 0) return true;
  }
  return false;
}

export async function cachedWebResponse<T>(
  key: string,
  loader: () => Promise<T>,
  options?: { ttlMs?: number; shouldCache?: (value: T) => boolean },
): Promise<T> {
  const cached = readWebCacheEntry<T>(key);
  if (cached !== null) return cached;

  const pending = inflightResponses.get(key);
  if (pending) return pending as Promise<T>;

  const promise = Promise.resolve()
    .then(loader)
    .then((value) => {
      const shouldCache = options?.shouldCache
        ? options.shouldCache(value)
        : !isEmptyOrZeroFallback(value);
      if (shouldCache) {
        writeWebCacheEntry(key, value, options?.ttlMs);
      }
      return value;
    })
    .finally(() => {
      inflightResponses.delete(key);
    });
  inflightResponses.set(key, promise);
  return promise;
}

export function clearWebResponseCacheForTests(): void {
  webResponseCache.clear();
  inflightResponses.clear();
}
