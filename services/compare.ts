import { mapProduct, mapStore } from "@/lib/database/mappers";
import type { ProductRow, StoreRow } from "@/lib/database/types";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import {
  collectComparableProductIds,
  computeCompareStats,
  mapWithBoundedConcurrency,
  mergeOffersDedupe,
} from "@/lib/compare/merge";
import { resolveProductDestination } from "@/lib/affiliate/product-url";
import {
  compareProductPrices,
  getCurrentPricesForProduct,
  getLowestPrice,
} from "@/services/prices";
import type { Price, Product, ServiceResult } from "@/lib/types/entities";
import {
  isSupportedCurrency,
  type CurrencyCode,
} from "@/lib/international/config";
import { convertAmount } from "@/lib/international/exchange-rates";

export type CompareOffer = Price & {
  provider?: string;
  isLowest?: boolean;
  isHighestDiscount?: boolean;
  discountPercent: number;
};

export type CompareProductResult = {
  product: Product;
  offers: CompareOffer[];
  lowestPrice: number;
  highestPrice: number;
  highestDiscount: number;
  savingsVsHighest: number;
  savingsPercent: number;
  providerCount: number;
  cheapestStoreName: string;
  highestDiscountStoreName: string;
  detailHref?: string | null;
};

type ExternalPriceRow = {
  provider: string;
  store_id: string;
  external_id: string;
  canonical_product_id: string | null;
  price: number;
  original_price: number | null;
  currency: string;
  country_code: string | null;
  in_stock: boolean;
  recorded_at: string;
  stores: StoreRow | null;
  external_products: {
    product_url: string | null;
    affiliate_url: string | null;
  } | null;
};

// Each product comparison issues three independent Supabase queries. Keep the
// Compare page below a small, predictable request budget instead of starting
// every candidate at once (up to 12 candidates / 36 queries).
const COMPARE_PRODUCT_CONCURRENCY = 3;

// The compare pool is seeded by scanning current price rows across all stores.
// This scan must never pull an unbounded result set into memory: cap it to a
// deterministic, indexed slice. Only the first N multi-store products are
// needed to fill the page, so a deep scan buys nothing but memory pressure.
const COMPARE_SOURCE_SCAN_LIMIT = 20_000;

function emptyCompareResult(product: Product): CompareProductResult {
  return {
    product,
    offers: [],
    lowestPrice: 0,
    highestPrice: 0,
    highestDiscount: 0,
    savingsVsHighest: 0,
    savingsPercent: 0,
    providerCount: 0,
    cheapestStoreName: "",
    highestDiscountStoreName: "",
  };
}

/**
 * Render-side currency normalisation for the comparison offers, mirroring the
 * search seam (`lib/search/display-currency.ts`): convert every offer's
 * price/originalPrice to the visitor's active currency and stamp `currency`, so
 * the number and the label always agree. Offers already in the target currency
 * or in an unsupported currency pass through untouched (a fabricated rate would
 * mislead more than the provider's own number). Pure; never mutates input.
 */
export function toDisplayCurrencyOffers<T extends CompareOffer>(
  offers: readonly T[],
  target?: CurrencyCode,
): T[] {
  if (!target || !isSupportedCurrency(target)) return [...offers];
  return offers.map((offer) => {
    if (!isSupportedCurrency(offer.currency)) return offer;
    if (offer.currency === target) return offer;
    const from = offer.currency as CurrencyCode;
    return {
      ...offer,
      price: convertAmount(offer.price, from, target),
      originalPrice:
        offer.originalPrice != null ? convertAmount(offer.originalPrice, from, target) : null,
      currency: target,
    };
  });
}

/** Compare prices across all imported sources for a single product. */
export async function compareImportedProductPrices(
  productId: string,
  options?: { countryCode?: string; currency?: string; displayCurrency?: CurrencyCode }
): Promise<ServiceResult<CompareProductResult | null>> {
  const [pricesResult, productResult, externalResult] = await Promise.all([
    compareProductPrices(productId, {
      countryCode: options?.countryCode,
      currency: options?.currency,
    }),
    getProductById(productId),
    getExternalPricesForProduct(productId, options),
  ]);

  if (pricesResult.error) return { data: null, error: pricesResult.error };
  if (externalResult.error) return { data: null, error: externalResult.error };
  if (!productResult.data) return { data: null, error: productResult.error ?? "Product not found" };

  const providerByStore = new Map(
    (externalResult.data ?? []).map((row) => [row.store_id, row.provider])
  );

  // Internal offers: per-store current price rows from the `prices` table.
  const internalOffers: CompareOffer[] = pricesResult.data.flatMap((price) => {
    const externalUrl = resolveProductDestination(price.externalUrl);
    // A price without a provable merchant product destination is not a
    // shoppable offer and must not hide a valid external_prices offer for the
    // same store during source deduplication.
    if (!externalUrl) return [];
    const original = price.originalPrice ?? price.price;
    const discountPercent =
      original > price.price
        ? Math.round(((original - price.price) / original) * 10000) / 100
        : 0;
    return {
      ...price,
      externalUrl,
      provider: price.storeId ? providerByStore.get(price.storeId) : price.store?.integrationType,
      discountPercent,
    };
  });

  // External offers: REAL provider price snapshots from `external_prices`,
  // keyed to the canonical product via canonical_product_id. These were fetched
  // but never merged into the final CompareOffer[] — include them now so Compare
  // Prices shows every valid real store/offer, not just internal price rows.
  const externalOffers: CompareOffer[] = (externalResult.data ?? [])
    .filter((row) => row.price > 0 && Boolean(row.store_id))
    .map((row): CompareOffer | null => {
      const original =
        row.original_price != null && row.original_price > row.price
          ? row.original_price
          : row.price;
      const discountPercent =
        original > row.price
          ? Math.round(((original - row.price) / original) * 10000) / 100
          : 0;
      const store = row.stores ? mapStore(row.stores) : undefined;
      const externalUrl = resolveProductDestination(
        row.external_products?.affiliate_url,
        row.external_products?.product_url,
      );
      if (!externalUrl) return null;
      return {
        id: `ext-${row.provider}-${row.store_id}-${row.external_id}`,
        productId,
        storeId: row.store_id,
        price: row.price,
        originalPrice: original || null,
        currency: row.currency,
        countryCode: row.country_code,
        externalUrl,
        externalProductId: row.external_id,
        inStock: row.in_stock,
        isCurrent: true,
        recordedAt: row.recorded_at,
        store,
        provider: row.provider,
        discountPercent,
      };
    })
    .filter((offer): offer is CompareOffer => offer !== null);

  // Merge both real sources, one offer per store (internal rows win), then
  // normalize every offer to the visitor's active currency so the whole
  // comparison — individual offers AND the aggregate stats — speaks one honest
  // currency. Without `displayCurrency` the raw source currencies are kept.
  const merged = mergeOffersDedupe(
    internalOffers,
    externalOffers,
    (offer) => offer.storeId,
  );
  const offers = toDisplayCurrencyOffers(merged, options?.displayCurrency);

  if (offers.length === 0) {
    return { data: emptyCompareResult(productResult.data), error: null };
  }

  const sorted = [...offers].sort((a, b) => a.price - b.price);
  const stats = computeCompareStats(sorted);

  for (const offer of sorted) {
    offer.isLowest = false;
    offer.isHighestDiscount = false;
  }
  if (stats.cheapestIndex >= 0) sorted[stats.cheapestIndex]!.isLowest = true;
  for (const index of stats.highestDiscountIndexes) {
    sorted[index]!.isHighestDiscount = true;
  }

  const cheapest = sorted[stats.cheapestIndex >= 0 ? stats.cheapestIndex : 0]!;
  const highestDiscountOffer =
    stats.highestDiscountIndexes.length > 0
      ? sorted[stats.highestDiscountIndexes[0]!]!
      : sorted[0]!;

  return {
    data: {
      product: productResult.data,
      offers: sorted,
      lowestPrice: stats.lowestPrice,
      highestPrice: stats.highestPrice,
      highestDiscount: stats.highestDiscount,
      savingsVsHighest: stats.savingsVsHighest,
      savingsPercent: stats.savingsPercent,
      providerCount: new Set(sorted.map((o) => o.storeId)).size,
      cheapestStoreName: cheapest.store?.name ?? "Store",
      highestDiscountStoreName: highestDiscountOffer.store?.name ?? "Store",
    },
    error: null,
  };
}

/** Find products with multi-source price data suitable for the compare page. */
export async function getComparableProducts(
  options?: {
    limit?: number;
    countryCode?: string;
    currency?: string;
    displayCurrency?: CurrencyCode;
  }
): Promise<ServiceResult<CompareProductResult[]>> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return { data: [], error: "Supabase not configured" };
  const client = supabase;

  const hasScope = options?.countryCode !== undefined || options?.currency !== undefined;

  async function collect(scoped: boolean): Promise<{ ids: string[]; error?: string }> {
    let priceQuery = client
      .from("prices")
      .select("product_id, store_id")
      .eq("is_current", true)
      .order("product_id", { ascending: true })
      .limit(COMPARE_SOURCE_SCAN_LIMIT);

    let externalQuery = client
      .from("external_prices")
      .select("canonical_product_id, store_id")
      .eq("is_current", true)
      .order("canonical_product_id", { ascending: true })
      .limit(COMPARE_SOURCE_SCAN_LIMIT);

    if (scoped && options?.countryCode) {
      priceQuery = priceQuery.eq("country_code", options.countryCode);
      externalQuery = externalQuery.eq("country_code", options.countryCode);
    }
    if (scoped && options?.currency) {
      priceQuery = priceQuery.eq("currency", options.currency);
      externalQuery = externalQuery.eq("currency", options.currency);
    }

    const [priceResult, externalResult] = await Promise.all([priceQuery, externalQuery]);
    if (priceResult.error) return { ids: [], error: priceResult.error.message };
    if (externalResult.error) return { ids: [], error: externalResult.error.message };

    return {
      ids: collectComparableProductIds(
        ((priceResult.data ?? []) as Array<{ product_id: string; store_id: string }>).map((row) => ({
          productId: row.product_id,
          storeId: row.store_id,
        })),
        ((externalResult.data ?? []) as Array<{
          canonical_product_id: string | null;
          store_id: string;
        }>).map((row) => ({
          productId: row.canonical_product_id,
          storeId: row.store_id,
        })),
        options?.limit ?? 12,
      ),
    };
  }

  const scoped = await collect(hasScope);
  if (scoped.error) return { data: [], error: scoped.error };

  // Cross-border fallback: a visitor-region scope that matches NO local rows
  // must not empty the compare pool — retry unscoped so US-catalog offers
  // (AliExpress/Admitad) still seed the comparison page.
  const ids = scoped.ids.length > 0 || !hasScope ? scoped.ids : (await collect(false)).ids;

  const compared = await mapWithBoundedConcurrency(
    ids,
    COMPARE_PRODUCT_CONCURRENCY,
    async (productId) => {
      const { data } = await compareImportedProductPrices(productId, options);
      return data && data.offers.length >= 2 ? data : null;
    },
  );

  // `mapWithBoundedConcurrency` preserves candidate order. Filtering after
  // completion therefore keeps the same ranking/section order as the former
  // sequential loop while dropping only invalid, one-store, or failed entries.
  const results = compared.filter(
    (comparison): comparison is CompareProductResult => comparison != null,
  );

  return { data: results, error: null };
}

/** Compare multiple products by ID (backend for /compare page). */
export async function compareProductsByIds(
  productIds: string[],
  options?: { countryCode?: string; currency?: string; displayCurrency?: CurrencyCode }
): Promise<ServiceResult<CompareProductResult[]>> {
  const results: CompareProductResult[] = [];
  for (const id of productIds) {
    const { data, error } = await compareImportedProductPrices(id, options);
    if (error) return { data: [], error };
    if (data) results.push(data);
  }
  return { data: results, error: null };
}

async function getProductById(id: string): Promise<ServiceResult<Product | null>> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return { data: null, error: "Supabase not configured" };

  const { data, error } = await supabase
    .from("products")
    .select("id, name, name_ar, slug, description, description_ar, image_url, emoji, category_slug, brand, rating, review_count, currency, country_code, in_stock, specifications, tags, is_active, category_id, last_synced_at, sync_status, created_at, updated_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return { data: null, error: error.message };
  if (!data) return { data: null, error: null };
  return { data: mapProduct(data as ProductRow), error: null };
}

async function getExternalPricesForProduct(
  productId: string,
  options?: { countryCode?: string; currency?: string; displayCurrency?: CurrencyCode }
): Promise<ServiceResult<ExternalPriceRow[]>> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return { data: [], error: "Supabase not configured" };
  const client = supabase;

  const hasScope = options?.countryCode !== undefined || options?.currency !== undefined;

  async function load(scoped: boolean): Promise<{
    data: ExternalPriceRow[];
    error?: string;
  }> {
    let query = client
      .from("external_prices")
      .select(
        "provider, store_id, external_id, canonical_product_id, price, original_price, currency, country_code, in_stock, recorded_at, stores (id, name, name_ar, slug, logo_url, logo_initial, website, integration_type, affiliate_program, commission_rate, supported_regions, supported_currencies, external_store_id, is_active), external_products (product_url, affiliate_url)"
      )
      .eq("canonical_product_id", productId)
      .eq("is_current", true)
      .order("price", { ascending: true })
      .limit(100);

    if (scoped && options?.countryCode) query = query.eq("country_code", options.countryCode);
    if (scoped && options?.currency) query = query.eq("currency", options.currency);

    const { data, error } = await query;
    if (error) return { data: [], error: error.message };
    return { data: (data ?? []) as ExternalPriceRow[] };
  }

  const scoped = await load(hasScope);
  if (scoped.error) return { data: [], error: scoped.error };

  // Cross-border fallback: never hide real external offers because the
  // visitor's region/currency has no local snapshot — retry unscoped.
  if (scoped.data.length === 0 && hasScope) {
    const fallback = await load(false);
    if (fallback.error) return { data: [], error: fallback.error };
    return { data: fallback.data, error: null };
  }

  return { data: scoped.data, error: null };
}

/** Re-export core price helpers used by product detail. */
export { compareProductPrices, getCurrentPricesForProduct, getLowestPrice };
