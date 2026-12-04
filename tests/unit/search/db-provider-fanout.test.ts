import { afterEach, describe, expect, it } from "vitest";

import {
  getSearchResultsFromDatabase,
  resetSearchResultCacheForTests,
  setSupabaseAnonClientForTests,
} from "@/lib/integration/database-catalog";
import { LIVE_PROVIDER_IDS } from "@/lib/providers/registry";

const ROWS_BY_PROVIDER: Record<string, Record<string, unknown>> = {
  ebay: {
    id: "row-ebay",
    product_id: "iphone-ebay",
    product_name: "Apple iPhone 15 Pro 128GB Smartphone",
    product_slug: "iphone-ebay",
    image_url: "https://i.ebayimg.com/images/g/iphone-ebay.jpg",
    emoji: null,
    lowest_price: 800,
    original_price: 900,
    discount_percent: 11,
    store_name: "eBay",
    provider: "ebay",
    affiliate_url: "https://www.ebay.com/itm/123456789",
    external_url: null,
    country_code: "US",
    currency: "USD",
  },
  aliexpress: {
    id: "row-aliexpress",
    product_id: "iphone-aliexpress",
    product_name: "Apple iPhone 15 Pro 128GB Smartphone",
    product_slug: "iphone-aliexpress",
    image_url: "https://img.alicdn.com/imgextra/iphone-aliexpress.jpg",
    emoji: null,
    lowest_price: 750,
    original_price: 850,
    discount_percent: 12,
    store_name: "AliExpress",
    provider: "aliexpress",
    affiliate_url: "https://www.aliexpress.com/item/100000000123.html",
    external_url: null,
    country_code: "US",
    currency: "USD",
  },
};

function fakeSupabase() {
  const queriedProviders = new Set<string>();
  const client = {
    from(table: string) {
      let selected = "";
      let provider = "";
      const chain = {
        select(columns: string) {
          selected = columns;
          return chain;
        },
        or() {
          return chain;
        },
        eq(column: string, value: string) {
          if (column === "provider") provider = value;
          return chain;
        },
        in(column: string) {
          if (table === "products" && selected.includes("category_slug")) {
            return Promise.resolve({ data: [], error: null });
          }
          return chain;
        },
        not() {
          return chain;
        },
        neq() {
          return chain;
        },
        like() {
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          if (table === "products") return Promise.resolve({ data: [], error: null });
          queriedProviders.add(provider);
          const row = ROWS_BY_PROVIDER[provider];
          return Promise.resolve({ data: row ? [row] : [], error: null });
        },
      };
      return chain;
    },
  };
  return { client, queriedProviders };
}

afterEach(() => {
  setSupabaseAnonClientForTests(null);
  resetSearchResultCacheForTests();
});

describe("provider-scoped database search", () => {
  it("queries registered catalog providers independently and preserves cross-store rows", async () => {
    const fake = fakeSupabase();
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase(
      `iphone 15 pro ${Date.now()}`,
      24,
      { originalQuery: "iphone 15 pro" },
    );

    expect(fake.queriedProviders.has("ebay")).toBe(true);
    expect(fake.queriedProviders.has("aliexpress")).toBe(true);
    expect(fake.queriedProviders.size).toBeGreaterThanOrEqual(LIVE_PROVIDER_IDS.length);
    expect(new Set(results.map((item) => item.storeSlug))).toEqual(
      new Set(["ebay", "aliexpress"]),
    );
  });
});
