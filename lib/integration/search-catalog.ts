import type { SearchResultItem } from "@/lib/data/homepage";
import type { NormalizedCatalogItem } from "@/lib/integration/catalog-types";
import type { ProductionProviderId } from "@/lib/integration/constants";
import { getSyncStoreMeta, searchProviderToProductionId } from "@/lib/integration/provider-context";
import { isUsableRemoteProductImageUrl, normalizeProductImageUrl } from "@/lib/images/product-image";
import { resolveMarketplaceId } from "@/lib/search/resolve-marketplace-id";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";

/** Curated queries that feed homepage widgets from the same search engine as /search. */
export const HOMEPAGE_SEARCH_QUERIES = [
  "iphone",
  "samsung",
  "laptop",
  "monitor",
  "earbuds",
  "keyboard",
  "smartwatch",
  "camera",
] as const;

function providerFromStoreSlug(storeSlug: string): ProductionProviderId {
  const resolved = resolveMarketplaceId(storeSlug);
  const mapped = searchProviderToProductionId(resolved);
  if (mapped) return mapped;
  // Live connectors emit ids that match production providers 1:1.
  return resolved as ProductionProviderId;
}

/** Map a search-engine card into the homepage catalog schema (keeps affiliate URL). */
export function searchResultToCatalogItem(item: SearchResultItem): NormalizedCatalogItem {
  const providerId = providerFromStoreSlug(item.storeSlug || item.store);
  const meta = getSyncStoreMeta(providerId) ?? {
    storeSlug: providerId,
    name: item.store || providerId,
  };
  const externalId = item.id.replace(new RegExp(`^${providerId}-`), "");
  const productUrl = item.affiliateUrl || "";

  return {
    id: item.id,
    slug: externalId || item.id,
    title: item.name,
    imageUrl: normalizeProductImageUrl(item.imageSrc),
    emoji: item.emoji || "🛍️",
    categorySlug: (item.category || "electronics").toLowerCase().replace(/\s+/g, "-"),
    rating: item.rating,
    reviewCount: item.reviewCount,
    countryCode: item.countryCode ?? "US",
    currency: item.currency ?? "",
    price: item.price,
    originalPrice: item.originalPrice,
    discount: item.discount,
    discountType: "percentage",
    offers: [
      {
        providerId,
        storeSlug: meta.storeSlug,
        storeName: "name" in meta ? meta.name : providerId,
        externalId: externalId || item.id,
        price: item.price,
        originalPrice: item.originalPrice,
        currency: item.currency ?? "",
        countryCode: item.countryCode ?? "US",
        productUrl,
        affiliateUrl: item.affiliateUrl,
        inStock: item.inStock,
      },
    ],
    providerIds: [providerId],
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Homepage / deals catalog sourced from the production search engine
 * (same connectors + marketplace-agnostic balancer as /search).
 */
export async function fetchCatalogFromSearchEngine(): Promise<NormalizedCatalogItem[]> {
  const { searchProducts } = await import("@/lib/search/engine");
  const { balanceFlatMarketplaceList } = await import("@/lib/search/marketplace-balance");
  const perQuery = 16;

  const batches = await Promise.all(
    HOMEPAGE_SEARCH_QUERIES.map(async (query) => {
      try {
        return await searchProducts(query, perQuery);
      } catch (error) {
        console.error(
          "[search-catalog]",
          query,
          error instanceof Error ? error.message : "search failed",
        );
        return [] as SearchResultItem[];
      }
    }),
  );

  const seen = new Set<string>();
  const items: NormalizedCatalogItem[] = [];

  for (const batch of batches) {
    for (const row of batch) {
      if (!row?.id || seen.has(row.id)) continue;
      // Data-quality gate: only real, complete cards enter the homepage pool.
      // Drop placeholder-image items, non-positive prices, and cards with no
      // merchant/affiliate destination — mirroring the DB catalog rules.
      if (!isUsableRemoteProductImageUrl(row.imageSrc)) continue;
      if (!row.price || row.price <= 0) continue;
      if (!isValidProductDestinationUrl(row.affiliateUrl)) continue;
      seen.add(row.id);
      items.push(searchResultToCatalogItem(row));
    }
  }

  // Final pass: ensure the homepage pool itself is marketplace-balanced.
  return balanceFlatMarketplaceList(
    items,
    (item) => item.providerIds[0] ?? item.offers[0]?.providerId ?? "unknown",
    items.length,
  );
}
