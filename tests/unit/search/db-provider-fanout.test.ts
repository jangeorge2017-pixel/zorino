import { afterEach, describe, expect, it, vi } from "vitest";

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

function fakeSupabase(options: {
  primaryEmpty?: boolean;
  primaryError?: { code: string; message: string };
} = {}) {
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
      };
    }),
  );
  rows.push({
    ...rows[0]!,
    id: "invalid-image",
    product_id: "invalid-image",
    image_url: "http://images.example.com/product.jpg",
  });
  const selections: string[] = [];
  const filters: string[] = [];
  const ilikeFilters: Array<{ column: string; pattern: string }> = [];
  const imageFilters: string[] = [];
  const limits: number[] = [];
  let queryCount = 0;
  const client = {
    from(table: string) {
      if (table === "products") {
        return {
          select(columns: string) {
            selections.push(columns);
            return {
              in(_column: string, ids: string[]) {
                return Promise.resolve({
                  data: ids.map((id) => ({ id, category_slug: "home" })),
                  error: null,
                });
              },
            };
          },
        };
      }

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
        ilike(column: string, pattern: string) {
          ilikeFilters.push({ column, pattern });
          return builder;
        },
        in() {
          return builder;
        },
        not(column: string) {
          if (column === "image_url") imageFilters.push("not");
          return builder;
        },
        neq(column: string) {
          if (column === "image_url") imageFilters.push("neq");
          return builder;
        },
        like(column: string) {
          if (column === "image_url") imageFilters.push("like");
          return builder;
        },
        abortSignal(_signal: AbortSignal) {
          return builder;
        },
        order() {
          return builder;
        },
        limit(value: number) {
          const currentQuery = queryCount++;
          limits.push(value);
          if (currentQuery === 0 && options.primaryError) {
            return Promise.resolve({ data: null, error: options.primaryError });
          }
          return Promise.resolve({
            data: currentQuery === 0 && options.primaryEmpty ? [] : rows,
            error: null,
          });
        },
      };
      return builder;
    },
  };
  type FakeQuery = {
    select(columns: string): FakeQuery;
    or(value: string): FakeQuery;
    ilike(column: string, pattern: string): FakeQuery;
    in(...args: unknown[]): FakeQuery;
    not(column: string, ...args: unknown[]): FakeQuery;
    neq(column: string, ...args: unknown[]): FakeQuery;
    like(column: string, pattern: string): FakeQuery;
    abortSignal(signal: AbortSignal): FakeQuery;
    order(...args: unknown[]): FakeQuery;
    limit(value: number): Promise<{
      data: typeof rows | null;
      error: { code: string; message: string } | null;
    }>;
  };
  return {
    client,
    filters,
    ilikeFilters,
    imageFilters,
    limits,
    queryCount: () => queryCount,
    selections,
  };
}

afterEach(() => {
  setSupabaseAnonClientForTests(null);
  resetSearchResultCacheForTests();
  vi.restoreAllMocks();
});

describe("bilingual database search", () => {
  it("uses a simple bilingual OR, validates images in memory, and round-robins stores", async () => {
    const fake = fakeSupabase();
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase(
      `غساله ${Date.now()}`,
      24,
      { lightweight: true },
    );

    expect(fake.queryCount()).toBe(1);
    expect(fake.limits).toEqual([80]);
    expect(fake.selections).toHaveLength(2);
    expect(fake.selections[0]).toContain("product_name");
    expect(fake.selections[0]).toContain("image_url");
    expect(fake.selections[0]).not.toContain("products(category_slug)");
    expect(fake.selections[1]).toBe("id, category_slug");
    expect(fake.filters).toHaveLength(1);
    expect(fake.filters[0]).toContain("%غساله%");
    expect(fake.filters[0]).toContain("%washing%");
    expect(fake.filters[0]).not.toMatch(/\b(?:and|or)\(/i);
    expect(fake.imageFilters).toEqual([]);
    expect(fake.ilikeFilters).toEqual([]);

    const firstRound = results.slice(0, STORES.length).map((item) => item.store);
    expect(new Set(firstRound)).toEqual(new Set(STORES.map((store) => store.name)));
    expect(results).toHaveLength(STORES.length * 2);
    expect(results.every((item) => item.imageSrc.startsWith("https://"))).toBe(true);
    expect(results.every((item) => item.category === "home")).toBe(true);
  });

  it("falls back to a broad English single-token lookup when the bilingual query is empty", async () => {
    const fake = fakeSupabase({ primaryEmpty: true });
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase("غساله", 24, {
      lightweight: true,
    });

    expect(fake.queryCount()).toBe(2);
    expect(fake.limits).toEqual([80, 80]);
    expect(fake.filters).toHaveLength(1);
    expect(fake.ilikeFilters).toEqual([
      { column: "product_name", pattern: "%washing%" },
    ]);
    expect(results.length).toBeGreaterThan(0);
  });

  it("logs a primary query error and attempts the broad fallback", async () => {
    const fake = fakeSupabase({
      primaryError: { code: "PGRST100", message: "Invalid filter syntax" },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    setSupabaseAnonClientForTests(() => fake.client as never);

    const results = await getSearchResultsFromDatabase("غساله", 24, {
      lightweight: true,
    });

    expect(errorSpy).toHaveBeenCalledWith(
      "[db] lightweight search query error:",
      "PGRST100",
    );
    expect(fake.queryCount()).toBe(2);
    expect(results.length).toBeGreaterThan(0);
  });
});
