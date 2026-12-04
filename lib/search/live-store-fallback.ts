import { after } from "next/server";
import type { SearchResultItem } from "@/lib/data/homepage";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import type { NormalizedCatalogItem, ProviderOffer } from "@/lib/integration/catalog-types";
import type { ProductionProviderId } from "@/lib/integration/constants";
import { saveCatalogItemsAs } from "@/lib/integration/catalog-saver";
import {
  getSyncStoreMeta,
  searchProviderToProductionId,
} from "@/lib/integration/provider-context";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { getSearchConnector } from "@/lib/search/connectors/registry";
import { getBilingualSearchQueries } from "@/lib/search/arabic-search-dictionary";
import { resolveMarketplaceId } from "@/lib/search/resolve-marketplace-id";
import { smartMatchScore } from "@/lib/search/model-matcher";
import {
  buildFingerprintQuery,
  extractProductFingerprint,
  matchProductFingerprint,
} from "@/lib/search/product-fingerprint";
import { normalizeText } from "@/lib/search/text-normalization";
import type { RawProviderListing, SearchProviderId } from "@/lib/search/types";
import {
  interleaveByStoreRoundRobin,
  SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  storeRoundRobinKey,
  toProductCard,
} from "@/lib/search/types";

export const LIVE_MULTI_STORE_MIN_STORES = 5;
export const LIVE_PROVIDER_TIMEOUT_MS = 6_000;

export const LIVE_FALLBACK_PROVIDER_IDS: readonly SearchProviderId[] = [
  "amazon-eg",
  "noon",
  "jumia",
  "btech",
  "carrefour",
  "raneen",
  "aliexpress",
  "ebay",
];

const FALLBACK_PER_PROVIDER_LIMIT = 12;
const FALLBACK_MAX_ITEMS = 48;

const STORE_WEBSITES: Partial<Record<ProductionProviderId, string>> = {
  "amazon-eg": "https://www.amazon.eg",
  aliexpress: "https://www.aliexpress.com",
  btech: "https://btech.com",
  carrefour: "https://www.carrefouregypt.com",
  ebay: "https://www.ebay.com",
  jumia: "https://www.jumia.com.eg",
  noon: "https://www.noon.com/egypt-en/",
  raneen: "https://www.raneen.com",
};

export type LiveFallbackResult = {
  items: SearchResultItem[];
  listings: RawProviderListing[];
  providers: SearchProviderId[];
};

type StoreKeyedItem = {
  storeSlug?: string | null;
  store?: string | null;
  provider?: string | null;
};

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function resolveStoreName(providerId: SearchProviderId): string {
  const productionId = searchProviderToProductionId(providerId);
  return productionId ? getSyncStoreMeta(productionId).name : providerId;
}

export function normalizeFallbackQuery(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return "";
  return buildFingerprintQuery(trimmed) || trimmed;
}

export function countDistinctStores(items: readonly StoreKeyedItem[]): number {
  const stores = new Set<string>();
  for (const item of items) {
    const key = storeRoundRobinKey(item).trim();
    if (key && key !== "unknown|unknown") stores.add(key);
  }
  return stores.size;
}

export function getMissingLiveFallbackProviders(
  items: readonly StoreKeyedItem[],
): SearchProviderId[] {
  const represented = new Set<string>();
  for (const item of items) {
    represented.add(resolveMarketplaceId(item.storeSlug));
    represented.add(resolveMarketplaceId(item.store));
  }
  return LIVE_FALLBACK_PROVIDER_IDS.filter((providerId) => !represented.has(providerId));
}

function dedupeKey(storeSlug: string, name: string, price: number): string {
  return `${storeSlug}|${normalizeText(name)}|${price.toFixed(2)}`;
}

export function mergeFallbackSearchItems(
  base: readonly SearchResultItem[],
  fallback: readonly SearchResultItem[],
): SearchResultItem[] {
  const seen = new Set<string>();
  const combined: SearchResultItem[] = [];
  for (const item of [...base, ...fallback]) {
    const key = dedupeKey(
      item.storeSlug || item.store || "",
      item.name,
      item.price,
    );
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
  }
  return interleaveByStoreRoundRobin(
    combined,
    (item) => storeRoundRobinKey(item),
    combined.length,
    SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  );
}

export function qualifyFallbackItems(
  query: string,
  items: readonly SearchResultItem[],
): SearchResultItem[] {
  const targetFingerprint = extractProductFingerprint(query);
  const hasFingerprintIdentity = Boolean(
    targetFingerprint.brand || targetFingerprint.model || targetFingerprint.coreType,
  );
  const seen = new Set<string>();
  const scored: { item: SearchResultItem; score: number }[] = [];

  for (const item of items) {
    if (!item.name || item.price <= 0 || !item.inStock) continue;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) continue;
    const key = dedupeKey(
      item.storeSlug || item.store || "",
      item.name,
      item.price,
    );
    if (seen.has(key)) continue;

    const legacyScore = smartMatchScore(query, item.name);
    let score = legacyScore;
    if (hasFingerprintIdentity) {
      const match = matchProductFingerprint(
        targetFingerprint,
        extractProductFingerprint(item.name),
      );
      if (match.tier === 0 && legacyScore <= 0) continue;
      score = (match.tier === 1 ? 1_000_000 : match.tier === 2 ? 500_000 : 0) + legacyScore;
    } else if (legacyScore <= 0) {
      continue;
    }

    seen.add(key);
    scored.push({ item, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.item.price - b.item.price)
    .map(({ item }) => item);
}

function sanitizeRawListings(raws: readonly RawProviderListing[]): {
  item: SearchResultItem;
  raw: RawProviderListing;
}[] {
  const seen = new Set<string>();
  const rows: { item: SearchResultItem; raw: RawProviderListing }[] = [];

  for (const raw of raws) {
    if (!raw || !raw.title?.trim() || !raw.externalId) continue;
    if (!Number.isFinite(raw.price) || raw.price <= 0) continue;
    if (raw.inStock === false) continue;
    if (!isUsableRemoteProductImageUrl(raw.imageUrl)) continue;

    const card = toProductCard(raw);
    if (!card || !card.product_url.startsWith("https://")) continue;
    if (!isValidProductDestinationUrl(card.product_url)) continue;

    const dedupe = `${raw.providerId}|${raw.externalId}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    const rawForPersistence: RawProviderListing = {
      ...raw,
      title: card.title,
      imageUrl: card.image_url,
      price: card.price,
      currency: card.currency || raw.currency,
      productUrl: card.product_url,
      affiliateUrl: card.product_url,
      storeName: raw.storeName || card.store_name,
    };
    const item: SearchResultItem = {
      id: `${raw.providerId}-${raw.externalId}`,
      name: card.title,
      imageSrc: card.image_url,
      emoji: "🛍️",
      price: card.price,
      originalPrice:
        Number.isFinite(raw.originalPrice) && raw.originalPrice > card.price
          ? raw.originalPrice
          : card.price,
      discount: Number.isFinite(raw.discount) ? raw.discount : 0,
      store: resolveStoreName(raw.providerId),
      storeSlug: raw.providerId,
      rating: Number.isFinite(raw.rating) ? raw.rating : 0,
      reviewCount: Number.isFinite(raw.reviewCount) ? raw.reviewCount : 0,
      salesCount: raw.salesCount,
      shipping: raw.shipping,
      inStock: true,
      category: raw.category || "general",
      currency: card.currency || raw.currency,
      countryCode: raw.countryCode,
      condition: raw.condition,
      affiliateUrl: card.product_url,
      productCard: card,
    };

    rows.push({ item, raw: rawForPersistence });
    if (rows.length >= FALLBACK_MAX_ITEMS) break;
  }

  return rows;
}

function rawToCatalogItem(raw: RawProviderListing): NormalizedCatalogItem | null {
  const providerId = searchProviderToProductionId(raw.providerId);
  if (!providerId) return null;

  const meta = getSyncStoreMeta(providerId);
  const price = raw.price;
  const originalPrice =
    Number.isFinite(raw.originalPrice) && raw.originalPrice > price
      ? raw.originalPrice
      : price;
  const discount =
    originalPrice > price
      ? Math.round(((originalPrice - price) / originalPrice) * 10000) / 100
      : 0;
  const currency = (raw.currency || "USD").slice(0, 3).toUpperCase();
  const countryCode = (raw.countryCode || (currency === "EGP" ? "EG" : "US"))
    .slice(0, 2)
    .toUpperCase();
  const externalId = raw.externalId;
  const offer: ProviderOffer = {
    providerId,
    storeSlug: meta.storeSlug,
    storeName: raw.storeName || meta.name,
    externalId,
    price,
    originalPrice,
    currency,
    countryCode,
    productUrl: raw.productUrl,
    affiliateUrl: raw.affiliateUrl || raw.productUrl,
    inStock: raw.inStock !== false,
  };

  return {
    id: `${raw.providerId}-${externalId}`,
    slug: `${raw.providerId}-${externalId}`,
    title: raw.title,
    imageUrl: raw.imageUrl,
    emoji: "",
    categorySlug: raw.category || "general",
    rating: raw.rating || 0,
    reviewCount: raw.reviewCount || 0,
    countryCode,
    currency,
    price,
    originalPrice,
    discount,
    discountType: "percentage",
    offers: [offer],
    providerIds: [providerId],
    fetchedAt: new Date().toISOString(),
  };
}

export function persistLiveFallbackListings(raws: readonly RawProviderListing[]): void {
  const groups = new Map<SearchProviderId, RawProviderListing[]>();
  for (const raw of raws) {
    if (!raw.productUrl.startsWith("https://")) continue;
    const group = groups.get(raw.providerId) ?? [];
    group.push(raw);
    groups.set(raw.providerId, group);
  }

  const saveTasks: Promise<void>[] = [];
  for (const [providerId, providerRawListings] of groups) {
    const productionId = searchProviderToProductionId(providerId);
    if (!productionId) continue;

    const seen = new Set<string>();
    const items: NormalizedCatalogItem[] = [];
    for (const raw of providerRawListings) {
      if (seen.has(raw.externalId)) continue;
      seen.add(raw.externalId);
      const item = rawToCatalogItem(raw);
      if (item) items.push(item);
    }
    if (items.length === 0) continue;

    const meta = getSyncStoreMeta(productionId);
    const countryCode = items[0].countryCode;
    const currency = items[0].currency;
    saveTasks.push(
      saveCatalogItemsAs(items, {
        providerId: productionId,
        store: {
          slug: meta.storeSlug,
          name: meta.name,
          website: STORE_WEBSITES[productionId] ?? "https://www.zorino.com",
          integrationType: meta.integrationType,
          supportedRegions: [countryCode],
          supportedCurrencies: [currency],
        },
      })
        .then((saved) => {
          if (saved > 0) {
            console.log(
              `[live-store-fallback] persisted ${saved} ${providerId} listing(s) for future searches`,
            );
          }
        })
        .catch((error) => {
          console.warn(
            `[live-store-fallback] ${providerId} background save failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }),
    );
  }

  if (saveTasks.length === 0) return;
  try {
    after(async () => {
      await Promise.all(saveTasks);
    });
  } catch {
    void Promise.all(saveTasks);
  }
}

export async function fetchLiveMultiStoreFallback(
  query: string,
  options?: {
    originalQuery?: string;
    maxItems?: number;
    providerIds?: readonly SearchProviderId[];
  },
): Promise<LiveFallbackResult> {
  const fallbackQuery = normalizeFallbackQuery(query);
  if (!fallbackQuery) return { items: [], listings: [], providers: [] };

  const originalFallbackQuery = options?.originalQuery
    ? normalizeFallbackQuery(options.originalQuery)
    : "";
  const queries = getBilingualSearchQueries(fallbackQuery, originalFallbackQuery);
  const providers = options?.providerIds ?? LIVE_FALLBACK_PROVIDER_IDS;
  const tasks = providers.flatMap((providerId) => {
    const connector = getSearchConnector(providerId);
    if (!connector) return [];
    return queries.map(async (searchQuery) => {
      try {
        return await withTimeout(
          connector.search(searchQuery, {
            pageSize: 24,
            maxPages: 1,
            minFetch: 0,
            targetFetch: FALLBACK_PER_PROVIDER_LIMIT,
          }),
          LIVE_PROVIDER_TIMEOUT_MS,
          [] as RawProviderListing[],
        );
      } catch {
        return [] as RawProviderListing[];
      }
    });
  });

  const settled = await Promise.allSettled(tasks);
  const raws = settled.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  const sanitized = sanitizeRawListings(raws);
  const qualifiedItems = qualifyFallbackItems(
    options?.originalQuery || query,
    sanitized.map(({ item }) => item),
  ).slice(0, options?.maxItems ?? FALLBACK_MAX_ITEMS);
  const qualifiedIds = new Set(qualifiedItems.map((item) => item.id));
  const qualifiedListings = sanitized
    .filter(({ item }) => qualifiedIds.has(item.id))
    .map(({ raw }) => raw);

  if (qualifiedListings.length > 0) {
    persistLiveFallbackListings(qualifiedListings);
  }

  return {
    items: qualifiedItems,
    listings: qualifiedListings,
    providers: [...new Set(qualifiedListings.map((raw) => raw.providerId))],
  };
}
