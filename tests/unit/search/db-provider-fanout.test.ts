import { afterEach, describe, expect, it } from "vitest";

import {
  getSearchResultsFromDatabase,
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
  const rows = STORES.flatMap((store) =>
    [0, 1].map((index) => {
      const englishTitle = store.provider !== "raneen" && store.provider !== "noon";
      return {
        id: `row-${store.provider}-${index}`,
        product_id: `washing-machine-${store.provider}-${index}`,
        product_name: englishTitle
          ? `Fresh Washing Machine 8kg ${index}`
          : `غسالة فريش 8 كجم ${index}`,
        product_slug: `washing-machine-${store.provider}-${index}`,
        image_url: `https://img.alicdn.com/imgextra/${store.provider}-${index}.jpg`,
        emoji: null,
        lowest_price: 800 + index,
        original_price: 900,
        discount_percent: 11,
        store_name: store.name,
        provider: store.provider,
        affiliate_url: store.url,
        external_url: null,
        country_code: "US",
        currency: "USD",
        products: { category_slug: "home" },
      };
    }),
  );
  const selections: string[] = [];
  const filters: string[] = [];
  const limits: number[] = [];
  let queryCount = 0;
  type FakeQuery = {
    select(columns: string): FakeQuery;
    or(value: string): FakeQuery;
    in(...args: unknown[]): FakeQuery;
    not(...args: unknown[]): FakeQuery;
    neq(...args: unknown[]): FakeQuery;
    like(column: string, pattern: string): FakeQuery;
    abortSignal(signal: AbortSignal): FakeQuery;
    order(...args: unknown[]): FakeQuery;
    limit(value: number): Promise<{ data: typeof rows; error: null }>;
  };
  const client = {
    from(table: string) {
      expect(table).toBe("lowest_prices_today");
      const builder: FakeQuery = {
        select(columns: string) {
          selections.push(columns);
          return builder;
        },
        or(value: string) {
          filters.push(value);
          return builder;
        },
        in() {
          return builder;
        },
        not() {
          return builder;
        },
        neq() {
          return builder;
        },
        like(_column: string, _pattern: string) {
          return builder;
        },
        abortSignal(_signal: AbortSignal) {
          return builder;
        },
        order() {
          return builder;
        },
        limit(value: number) {
          queryCount += 1;
          limits.push(value);
          return Promise.resolve({ data: rows, error: null });
        },
      };
      return builder;
    },
  };
  return { client, filters, limits, queryCount: () => queryCount, selections };
}

afterEach(() => {
  setSupabaseAnonClientForTests(null);
  resetSearchResultCacheForTests();
});

describe("single-query bilingual database search", () => {
  it("queries once with Arabic and English terms and round-robins the store buckets", async () => {
    const fake = fakeSupabase();
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase(
      `غساله ${Date.now()}`,
      24,
      { lightweight: true },
    );

    expect(fake.queryCount()).toBe(1);
    expect(fake.limits).toEqual([80]);
    expect(fake.selections).toHaveLength(1);
    expect(fake.selections[0]).toContain("product_name");
    expect(fake.selections[0]).toContain("image_url");
    expect(fake.selections[0]).toContain("products(category_slug)");
    expect(fake.filters).toHaveLength(1);
    expect(fake.filters[0]).toContain("%غساله%");
    expect(fake.filters[0]).toContain("%washing%");

    const firstRound = results.slice(0, STORES.length).map((item) => item.store);
    expect(new Set(firstRound)).toEqual(new Set(STORES.map((store) => store.name)));
    expect(results).toHaveLength(STORES.length * 2);
    expect(results.every((item) => item.category === "home")).toBe(true);
  });
});
