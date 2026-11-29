import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SearchResultItem } from "@/lib/data/homepage";
import * as dbCatalog from "@/lib/integration/database-catalog";
import * as providerConfig from "@/lib/integration/provider-config";
import * as providerHealth from "@/lib/integration/provider-health";
import {
  buildCombinedSearchOrFilter,
  buildIndexedSearchOrFilter,
} from "@/lib/integration/word-match-filter";
import * as adapterRegistry from "@/lib/providers/adapter-registry";
import type { ProviderAdapter } from "@/lib/providers/adapter";
import * as engine from "@/lib/search/engine";
import type { RawProviderListing } from "@/lib/search/types";
import {
  buildAndCacheSearchResult,
  clearSearchMemoryCacheForTests,
  getCachedSearchResult,
} from "@/lib/search/persistent-cache";
import * as cacheStore from "@/lib/search/persistent-cache-store";

function cacheItem(storeSlug: string): SearchResultItem {
  return { id: storeSlug, storeSlug, store: storeSlug } as SearchResultItem;
}

function dbItem(storeSlug: string): SearchResultItem {
  return {
    id: `db-${storeSlug}`,
    name: "Wireless Earbuds Bluetooth 5.3",
    imageSrc: "https://img.alicdn.com/imgextra/fixture-db-01.jpg",
    emoji: "🎧",
    price: 39.99,
    originalPrice: 59.99,
    discount: 33,
    store: storeSlug,
    storeSlug,
    category: "electronics",
    rating: 4.5,
    reviewCount: 120,
    inStock: true,
    affiliateUrl: `https://example.com/${storeSlug}/earbuds`,
    productUrl: `https://example.com/${storeSlug}/earbuds`,
    currency: "USD",
    countryCode: "US",
  } as SearchResultItem;
}

function liveListing(id: "aliexpress" | "ebay"): RawProviderListing {
  return {
    providerId: id,
    externalId: `live-${id}`,
    title: "Wireless Earbuds Bluetooth 5.3",
    imageUrl: "https://img.alicdn.com/imgextra/fixture-live.jpg",
    price: 29.99,
    originalPrice: 39.99,
    discount: 25,
    currency: "USD",
    storeName: id === "ebay" ? "eBay" : "AliExpress",
    category: "electronics",
    rating: 4.5,
    reviewCount: 120,
    inStock: true,
    productUrl: `https://example.com/${id}/earbuds`,
    affiliateUrl: `https://example.com/${id}/earbuds`,
    countryCode: "US",
  };
}

function liveAdapter(
  id: "aliexpress" | "ebay",
  listing: RawProviderListing,
): ProviderAdapter {
  return {
    id,
    name: id === "ebay" ? "eBay" : "AliExpress",
    async isAvailable() {
      return true;
    },
    normalize(value: RawProviderListing) {
      return value;
    },
    normalizeBatch(values: RawProviderListing[]) {
      return values;
    },
    async search() {
      return { providerId: id, listings: [listing], durationMs: 12 };
    },
  } as ProviderAdapter;
}

function hangingAdapter(): ProviderAdapter {
  return {
    id: "ebay",
    name: "eBay",
    async isAvailable() {
      return true;
    },
    normalize(listing: RawProviderListing) {
      return listing;
    },
    normalizeBatch(listings: RawProviderListing[]) {
      return listings;
    },
    search() {
      return new Promise(() => {});
    },
  } as unknown as ProviderAdapter;
}

beforeEach(() => {
  clearSearchMemoryCacheForTests();
  engine.setProviderFetchTimeoutForTests(100);
});

afterEach(() => {
  engine.setProviderFetchTimeoutForTests();
  vi.restoreAllMocks();
});

describe("in-memory search pool cache", () => {
  it("serves repeated reads without touching Supabase again", async () => {
    vi.spyOn(cacheStore, "isPersistentSearchCacheEnabled").mockReturnValue(true);
    const read = vi
      .spyOn(cacheStore, "readPersistentSearchCache")
      .mockResolvedValue(null);
    const write = vi
      .spyOn(cacheStore, "writePersistentSearchCache")
      .mockResolvedValue(undefined);
    const search = vi
      .spyOn(engine, "searchProducts")
      .mockResolvedValue([cacheItem("ebay"), cacheItem("noon")]);
    const query = `memory-cache-${Date.now()}`;

    await buildAndCacheSearchResult(query, 10);
    const cached = await getCachedSearchResult(query, 10);

    expect(cached?.map((item) => item.storeSlug)).toEqual(["ebay", "noon"]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps display-critical metadata in the slim memory projection", async () => {
    vi.spyOn(cacheStore, "isPersistentSearchCacheEnabled").mockReturnValue(false);
    vi.spyOn(engine, "searchProducts").mockResolvedValue([dbItem("ebay")]);
    const query = `slim-memory-${Date.now()}`;

    await buildAndCacheSearchResult(query, 10);
    const cached = await getCachedSearchResult(query, 10);

    expect(cached?.[0]).toMatchObject({
      id: "db-ebay",
      name: "Wireless Earbuds Bluetooth 5.3",
      imageSrc: "https://img.alicdn.com/imgextra/fixture-db-01.jpg",
      price: 39.99,
      originalPrice: 59.99,
      store: "ebay",
      storeSlug: "ebay",
      rating: 4.5,
      reviewCount: 120,
      currency: "USD",
      countryCode: "US",
      affiliateUrl: "https://example.com/ebay/earbuds",
    });
  });

  it("bounds the memory cache to 40 entries with least-recently-used eviction", async () => {
    vi.spyOn(cacheStore, "isPersistentSearchCacheEnabled").mockReturnValue(false);
    vi.spyOn(engine, "searchProducts").mockImplementation(async () => [cacheItem("ebay")]);

    for (let index = 0; index < 40; index += 1) {
      await buildAndCacheSearchResult(`lru-${index}`, 10);
    }
    expect(await getCachedSearchResult("lru-0", 10)).not.toBeNull();

    await buildAndCacheSearchResult("lru-40", 10);

    expect(await getCachedSearchResult("lru-0", 10)).not.toBeNull();
    expect(await getCachedSearchResult("lru-1", 10)).toBeNull();
  });

  it("stops serving an incomplete memory pool after the grace window", async () => {
    const enabled = vi
      .spyOn(cacheStore, "isPersistentSearchCacheEnabled")
      .mockReturnValue(true);
    const read = vi
      .spyOn(cacheStore, "readPersistentSearchCache")
      .mockResolvedValue(null);
    vi.spyOn(cacheStore, "writePersistentSearchCache").mockResolvedValue(undefined);
    vi.spyOn(engine, "searchProducts").mockResolvedValue([cacheItem("ebay")]);
    const query = `memory-grace-${Date.now()}`;

    await buildAndCacheSearchResult(query, 10);
    enabled.mockReturnValue(false);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60 * 1000);

    const cached = await getCachedSearchResult(query, 10);

    expect(cached).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("promotes a fresh Supabase entry into memory", async () => {
    vi.spyOn(cacheStore, "isPersistentSearchCacheEnabled").mockReturnValue(true);
    const read = vi
      .spyOn(cacheStore, "readPersistentSearchCache")
      .mockResolvedValue({
        items: [
          cacheItem("amazon-eg"),
          cacheItem("aliexpress"),
          cacheItem("jumia"),
          cacheItem("carrefour"),
        ],
        fetchedAt: new Date().toISOString(),
      });
    const query = `memory-rehydrate-${Date.now()}`;

    const first = await getCachedSearchResult(query, 10);
    const second = await getCachedSearchResult(query, 10);

    expect(first?.map((item) => item.storeSlug)).toEqual([
      "amazon-eg",
      "aliexpress",
      "jumia",
      "carrefour",
    ]);
    expect(second).toEqual(first);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("indexed DB search", () => {
  it("uses one trigram-compatible clause per canonical query token", () => {
    expect(buildIndexedSearchOrFilter("  Samsung Galaxy S24  ")).toBe(
      'product_name.ilike."%samsung%",product_name.ilike."%galaxy%",product_name.ilike."%s24%"',
    );
  });
});

describe("combined DB search filter", () => {
  it("quotes ILIKE values for PostgREST", () => {
    expect(buildCombinedSearchOrFilter("iphone")).toBe(
      'product_name.ilike."%iphone%",product_name.ilike."%iphones%"',
    );
  });

  it("expands Arabic appliance queries to English aliases", () => {
    expect(buildCombinedSearchOrFilter("ثلاجة")).toContain(
      'product_name.ilike."%refrigerator%"',
    );
    expect(buildCombinedSearchOrFilter("ميكرويف")).toContain(
      'product_name.ilike."%microwave%"',
    );
  });
});

describe("DB-first search", () => {
  beforeEach(() => {
    vi.spyOn(providerConfig, "getActiveProductionProviders").mockResolvedValue([
      "ebay",
    ]);
    vi.spyOn(dbCatalog, "getSearchResultsFromDatabase").mockResolvedValue([]);
    vi.spyOn(dbCatalog, "getSyncedStoreResultsFromDatabase").mockResolvedValue([]);
  });

  it("does not start the live fan-out until local DB lanes resolve", async () => {
    let releaseProviders!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseProviders = resolve;
    });
    vi.spyOn(providerConfig, "getActiveProductionProviders").mockImplementation(
      async () => {
        await gate;
        return ["ebay"];
      },
    );
    const adapters = vi
      .spyOn(adapterRegistry, "getActiveProviderAdapters")
      .mockResolvedValue([]);

    const pending = engine.searchProducts(`db-first-gate-${Date.now()}`, 20);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(adapters).not.toHaveBeenCalled();

    releaseProviders();
    await pending;
    expect(adapters).toHaveBeenCalled();
  });

  it("keeps DB-backed stores when live adapters return nothing", async () => {
    vi.spyOn(adapterRegistry, "getActiveProviderAdapters").mockResolvedValue([]);
    vi.spyOn(dbCatalog, "getSearchResultsFromDatabase").mockResolvedValue([
      dbItem("noon"),
    ]);

    const items = await engine.searchProducts(
      `db-backed-${Date.now()} wireless earbuds`,
      20,
    );

    expect(items.map((item) => item.storeSlug)).toContain("noon");
  });

  it("keeps fast live results when another adapter hangs", async () => {
    vi.spyOn(adapterRegistry, "getActiveProviderAdapters").mockResolvedValue([
      hangingAdapter(),
      liveAdapter("aliexpress", liveListing("aliexpress")),
    ]);

    const items = await engine.searchProducts(
      `wireless earbuds live-survives-${Date.now()}`,
      20,
    );

    expect(items.map((item) => item.storeSlug)).toContain("aliexpress");
  });

  it("does not penalize provider health for a timeout-only miss", async () => {
    const record = vi.spyOn(providerHealth, "recordProviderRun");
    vi.spyOn(adapterRegistry, "getActiveProviderAdapters").mockResolvedValue([
      hangingAdapter(),
    ]);

    const items = await engine.searchProducts(
      `timeout-health-${Date.now()}`,
      20,
    );

    expect(items).toEqual([]);
    expect(record).not.toHaveBeenCalled();
  });
});
