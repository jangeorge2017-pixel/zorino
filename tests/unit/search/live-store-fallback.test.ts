import { describe, expect, it } from "vitest";

import type { SearchResultItem } from "@/lib/data/homepage";
import {
  countDistinctStores,
  getMissingLiveFallbackProviders,
  mergeFallbackSearchItems,
  qualifyFallbackItems,
} from "@/lib/search/live-store-fallback";

function item(
  storeSlug: string,
  store: string,
  name: string,
  url: string,
  price = 100,
): SearchResultItem {
  return {
    id: `${storeSlug}-${name}`,
    name,
    imageSrc: "https://images.example.com/product.jpg",
    emoji: "🛍️",
    price,
    originalPrice: price,
    discount: 0,
    store,
    storeSlug,
    rating: 0,
    reviewCount: 0,
    inStock: true,
    category: "appliances",
    currency: "EGP",
    countryCode: "EG",
    affiliateUrl: url,
  };
}

describe("live multi-store fallback helpers", () => {
  it("counts distinct real stores, not repeated rows from one store", () => {
    expect(
      countDistinctStores([
        item("raneen", "Raneen", "Washing Machine 9kg", "https://www.raneen.com/en/a"),
        item("raneen", "Raneen", "Washing Machine 8kg", "https://www.raneen.com/en/b"),
        item("btech", "B.TECH", "Washing Machine 9kg", "https://btech.com/en/p/a"),
      ]),
    ).toBe(2);
  });

  it("only requests live providers not already represented by DB stores", () => {
    const missing = getMissingLiveFallbackProviders([
      item("raneen", "Raneen", "Washing Machine", "https://www.raneen.com/en/a"),
      item("btech", "B.TECH", "Washing Machine", "https://btech.com/en/p/a"),
    ]);

    expect(missing).not.toContain("raneen");
    expect(missing).not.toContain("btech");
    expect(missing).toContain("ebay");
  });

  it("qualifies only genuine product matches and drops accessories", () => {
    const qualified = qualifyFallbackItems("washing machine", [
      item(
        "btech",
        "B.TECH",
        "White Point Top Load Washing Machine 9kg",
        "https://btech.com/en/p/white-point-washing-machine-9kg",
      ),
      item(
        "noon",
        "Noon",
        "Washing Machine Cover",
        "https://www.noon.com/egypt-en/washing-machine-cover/p/123",
        10,
      ),
    ]);

    expect(qualified).toHaveLength(1);
    expect(qualified[0].storeSlug).toBe("btech");
  });

  it("round-robins fallback results one listing per distinct store", () => {
    const merged = mergeFallbackSearchItems(
      [
        item("raneen", "Raneen", "Washing Machine A", "https://www.raneen.com/en/a"),
        item("raneen", "Raneen", "Washing Machine B", "https://www.raneen.com/en/b"),
      ],
      [
        item("btech", "B.TECH", "Washing Machine C", "https://btech.com/en/p/c"),
        item("noon", "Noon", "Washing Machine D", "https://www.noon.com/egypt-en/d/p/1"),
        item("jumia", "Jumia", "Washing Machine E", "https://www.jumia.com.eg/e.html"),
      ],
    );

    expect(merged.slice(0, 4).map((row) => row.storeSlug)).toEqual([
      "raneen",
      "btech",
      "noon",
      "jumia",
    ]);
  });
});
