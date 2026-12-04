import { afterEach, describe, expect, it } from "vitest";

import {
  getRealMerchantNames,
  getSearchResultsFromDatabase,
  resetMerchantNamesCacheForTests,
  resetSearchResultCacheForTests,
  setSupabaseAnonClientForTests,
} from "@/lib/integration/database-catalog";

const STORES = [
  { name: "Amazon Egypt", provider: "amazon-eg", url: "https://www.amazon.eg/dp/B000000001" },
  { name: "Noon", provider: "noon", url: "https://www.noon.com/egypt-en/washing-machine/p/123" },
  { name: "Jumia", provider: "jumia", url: "https://www.jumia.com.eg/product-123.html" },
  { name: "Carrefour Egypt", provider: "carrefour", url: "https://www.carrefouregypt.com/product/123" },
  { name: "B.TECH", provider: "btech", url: "https://btech.com/en/product/123" },
  { name: "Raneen", provider: "raneen", url: "https://www.raneen.com/en/product/123" },
  { name: "AliExpress", provider: "aliexpress", url: "https://www.aliexpress.com/item/100000000123.html" },
  { name: "eBay", provider: "ebay", url: "https://www.ebay.com/itm/123456789" },
] as const;

function fakeSupabase() {
  const queriedStores = new Set<string>();
  const filters: string[] = [];
  const limits: number[] = [];
  const client = {
    rpc: async () => ({ data: STORES.map((store) => store.name), error: null }),
    from(table: string) {
      let selected = "";
      let storeName = "";
      let filter = "";
      const chain = {
        select(columns: string) {
          selected = columns;
          return chain;
        },
        or(value: string) {
          filter = value;
          return chain;
        },
        eq(column: string, value: string) {
          if (column === "store_name") storeName = value;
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
        limit(value: number) {
          if (table === "products") return Promise.resolve({ data: [], error: null });
          queriedStores.add(storeName);
          filters.push(filter);
          limits.push(value);
          const store = STORES.find((entry) => entry.name === storeName);
          if (!store) return Promise.resolve({ data: [], error: null });
          const englishTitle = store.provider !== "raneen" && store.provider !== "noon";
          return Promise.resolve({
            data: [{
              id: `row-${store.provider}`,
              product_id: `washing-machine-${store.provider}`,
              product_name: englishTitle
                ? "Fresh Washing Machine 8kg"
                : "غسالة فريش 8 كجم",
              product_slug: `washing-machine-${store.provider}`,
              image_url: `https://img.alicdn.com/imgextra/${store.provider}.jpg`,
              emoji: null,
              lowest_price: 800,
              original_price: 900,
              discount_percent: 11,
              store_name: store.name,
              provider: store.provider,
              affiliate_url: store.url,
              external_url: null,
              country_code: "US",
              currency: "USD",
            }],
            error: null,
          });
        },
      };
      return chain;
    },
  };
  return { client, queriedStores, filters, limits };
}

afterEach(() => {
  setSupabaseAnonClientForTests(null);
  resetMerchantNamesCacheForTests();
  resetSearchResultCacheForTests();
});

describe("store-scoped bilingual database search", () => {
  it("queries each store with normalized Arabic and English terms and round-robins results", async () => {
    resetMerchantNamesCacheForTests();
    const fake = fakeSupabase();
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase(
      `غساله ${Date.now()}`,
      24,
    );

    expect(await getRealMerchantNames(fake.client as never)).toEqual(
      STORES.map((store) => store.name),
    );
    expect(fake.queriedStores).toEqual(new Set(STORES.map((store) => store.name)));
    expect(fake.limits.every((limit) => limit === 6)).toBe(true);
    expect(fake.filters.every((filter) =>
      filter.includes("%غساله%") && filter.includes("%washing%"),
    )).toBe(true);
    expect(results).toHaveLength(STORES.length);
    expect(new Set(results.map((item) => item.store))).toEqual(
      new Set(STORES.map((store) => store.name)),
    );
  });
});
