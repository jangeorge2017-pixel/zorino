import type { NormalizedCatalogItem, ProviderOffer } from "@/lib/integration/catalog-types";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { buildModelKey } from "@/lib/search/model-key";
import { buildProviderGlobalSku } from "@/lib/sync/import/global-catalog";
import type { StoreIntegrationType } from "@/lib/types/entities";

type CatalogTargetStore = {
  slug: string;
  name: string;
  nameAr?: string;
  website: string;
  integrationType: StoreIntegrationType;
  logoUrl?: string;
  logoInitial?: string;
  supportedRegions: string[];
  supportedCurrencies: string[];
};

export type CatalogSaveOptions = {
  providerId: string;
  store: CatalogTargetStore;
  batchSize?: number;
};

async function withDbRetry<T extends { error: { message: string } | null }>(
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  let lastResult: T | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const result = await fn();
      if (!result.error) return result;
      lastResult = result;
      lastError = new Error(result.error.message);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 3) {
      const waitMs = 500 * 2 ** attempt;
      console.warn(`[catalog-saver] ${label} failed; retrying in ${waitMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  if (lastResult) return lastResult;
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function resolveStoreId(
  db: { from: (table: string) => unknown },
  store: CatalogTargetStore,
): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = db as any;
  const { data: existingStore } = await client
    .from("stores")
    .select("id")
    .eq("slug", store.slug)
    .single();

  if (existingStore) return existingStore.id;

  const { data: newStore } = await client
    .from("stores")
    .insert({
      name: store.name,
      name_ar: store.nameAr,
      slug: store.slug,
      website: store.website,
      integration_type: store.integrationType,
      logo_url: store.logoUrl,
      logo_initial: store.logoInitial,
      supported_regions: store.supportedRegions,
      supported_currencies: store.supportedCurrencies,
      is_active: true,
    })
    .select("id")
    .single();

  return newStore?.id ?? null;
}

type SaveEntry = {
  item: NormalizedCatalogItem;
  offer: ProviderOffer;
  globalSku: string;
};

type ExistingProductRow = {
  id: string;
  global_sku: string | null;
  title: string | null;
  main_image: string | null;
};

type ExistingLowestRow = {
  product_id: string;
  country_code: string | null;
  currency: string | null;
  product_name: string | null;
  product_slug: string | null;
  image_url: string | null;
  emoji: string | null;
  lowest_price: number | string | null;
  original_price: number | string | null;
  discount_percent: number | string | null;
  savings_amount: number | string | null;
  store_id: string | null;
  store_name: string | null;
  provider: string | null;
  affiliate_url: string | null;
  external_url: string | null;
  model_key: string | null;
};

function numericMatches(value: unknown, expected: number): boolean {
  const parsed = Number(value);
  return Number.isFinite(parsed) && Math.abs(parsed - expected) < 0.005;
}

function textMatches(value: unknown, expected: string | null | undefined): boolean {
  return (value ?? null) === (expected ?? null);
}

function lowestRowUnchanged(
  row: ExistingLowestRow,
  item: NormalizedCatalogItem,
  offer: ProviderOffer,
  opts: CatalogSaveOptions,
  storeId: string,
  countryCode: string,
  currency: string,
  originalPrice: number,
): boolean {
  return (
    numericMatches(row.lowest_price, offer.price) &&
    numericMatches(row.original_price, originalPrice) &&
    numericMatches(row.discount_percent, item.discount) &&
    numericMatches(row.savings_amount, Math.max(0, originalPrice - offer.price)) &&
    textMatches(row.product_name, item.title) &&
    textMatches(row.product_slug, item.slug) &&
    textMatches(row.image_url, item.imageUrl) &&
    textMatches(row.emoji, item.emoji) &&
    textMatches(row.store_id, storeId) &&
    textMatches(row.store_name, offer.storeName || opts.store.name) &&
    textMatches(row.provider, opts.providerId) &&
    textMatches(row.affiliate_url, offer.affiliateUrl || offer.productUrl) &&
    textMatches(row.external_url, offer.productUrl) &&
    textMatches(row.country_code, countryCode) &&
    textMatches(row.currency, currency) &&
    textMatches(row.model_key, buildModelKey(item.title) ?? "")
  );
}

export async function saveCatalogItemsAs(
  items: NormalizedCatalogItem[],
  opts: CatalogSaveOptions,
): Promise<number> {
  const { createSupabaseServiceClient } = await import("@/lib/supabase/server");
  const supabase = createSupabaseServiceClient();
  if (!supabase) {
    console.warn("[catalog-saver] Supabase not configured, skipping DB save");
    return 0;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabase as any;

  const storeId = await resolveStoreId(db, opts.store);
  if (!storeId) {
    console.error(`[catalog-saver] failed to resolve/create "${opts.store.slug}" store`);
    return 0;
  }

  let saved = 0;
  let rejectedImages = 0;
  const BATCH = Math.max(1, Math.min(500, Math.floor(opts.batchSize ?? 250)));

  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const now = new Date().toISOString();
    const deduped = new Map<string, SaveEntry>();

    for (const item of batch) {
      if (!isUsableRemoteProductImageUrl(item.imageUrl)) {
        rejectedImages += 1;
        continue;
      }

      const offer =
        item.offers.find((entry) => entry.providerId === opts.providerId) ?? item.offers[0];
      if (!offer) continue;

      const globalSku = buildProviderGlobalSku(opts.providerId, {
        externalId: offer.externalId || item.id,
      });
      if (!globalSku || deduped.has(globalSku)) continue;
      deduped.set(globalSku, { item, offer, globalSku });
    }

    const entries = [...deduped.values()];
    if (entries.length === 0) continue;

    const productMap = new Map<string, ExistingProductRow>();
    try {
      const { data, error } = await db
        .from("products")
        .select("id, global_sku, title, main_image")
        .in(
          "global_sku",
          entries.map((entry) => entry.globalSku),
        );
      if (!error && Array.isArray(data)) {
        for (const row of data as ExistingProductRow[]) {
          if (row.global_sku) productMap.set(row.global_sku, row);
        }
      }
    } catch {
      productMap.clear();
    }

    const existingProductIds = [
      ...new Set([...productMap.values()].map((row) => row.id).filter(Boolean)),
    ];
    const lowestMap = new Map<string, ExistingLowestRow>();
    if (existingProductIds.length > 0) {
      try {
        const { data, error } = await db
          .from("lowest_prices_today")
          .select(
            "product_id, country_code, currency, product_name, product_slug, image_url, emoji, lowest_price, original_price, discount_percent, savings_amount, store_id, store_name, provider, affiliate_url, external_url, model_key",
          )
          .in("product_id", existingProductIds);
        if (!error && Array.isArray(data)) {
          for (const row of data as ExistingLowestRow[]) {
            const key = `${row.product_id}|${row.country_code}|${row.currency}`;
            if (!lowestMap.has(key)) lowestMap.set(key, row);
          }
        }
      } catch {
        lowestMap.clear();
      }
    }

    const productRows = entries
      .filter(({ item, globalSku }) => {
        const existing = productMap.get(globalSku);
        return !existing || existing.title !== item.title || existing.main_image !== item.imageUrl;
      })
      .map(({ item, globalSku }) => ({
        global_sku: globalSku,
        title: item.title,
        description: null,
        brand: null,
        main_image: item.imageUrl || null,
        category_path: item.categorySlug || null,
        barcode: null,
        updated_at: now,
      }));

    const productIdBySku = new Map<string, string>();
    for (const [globalSku, row] of productMap) {
      if (row.id) productIdBySku.set(globalSku, row.id);
    }

    if (productRows.length > 0) {
      const { data: upsertedProducts, error: prodErr } = await withDbRetry(
        `product upsert (batch ${i})`,
        () =>
          Promise.resolve(
            db
              .from("products")
              .upsert(productRows, { onConflict: "global_sku", ignoreDuplicates: false })
              .select("id, global_sku"),
          ),
      );

      if (prodErr) {
        console.error(`[catalog-saver] product upsert error (batch ${i}): ${prodErr.message}`);
        continue;
      }
      if (!upsertedProducts?.length) continue;
      for (const row of upsertedProducts) {
        if (row.global_sku && row.id) productIdBySku.set(row.global_sku, row.id);
      }
    }

    const priceRows: unknown[] = [];
    const lowestRows: unknown[] = [];

    for (const { item, offer, globalSku } of entries) {
      const productId = productIdBySku.get(globalSku);
      if (!productId) continue;

      const countryCode = (offer.countryCode || item.countryCode || "US").slice(0, 2).toUpperCase();
      const currency = (offer.currency || item.currency || "USD").slice(0, 3).toUpperCase();
      const originalPrice =
        Number.isFinite(offer.originalPrice) && offer.originalPrice > offer.price
          ? offer.originalPrice
          : offer.price;

      const existingLowest = lowestMap.get(`${productId}|${countryCode}|${currency}`);
      if (
        existingLowest &&
        lowestRowUnchanged(
          existingLowest,
          item,
          offer,
          opts,
          storeId,
          countryCode,
          currency,
          originalPrice,
        )
      ) {
        continue;
      }

      priceRows.push({
        product_id: productId,
        store_id: storeId,
        price: offer.price,
        original_price: originalPrice,
        currency,
        country_code: countryCode,
        external_url: offer.affiliateUrl || offer.productUrl,
        external_product_id: offer.externalId,
        in_stock: offer.inStock,
        is_current: true,
      });

      lowestRows.push({
        product_id: productId,
        country_code: countryCode,
        currency,
        product_name: item.title,
        product_slug: item.slug,
        image_url: item.imageUrl,
        emoji: item.emoji,
        model_key: buildModelKey(item.title) ?? "",
        lowest_price: offer.price,
        original_price: originalPrice,
        discount_percent: item.discount,
        savings_amount: Math.max(0, originalPrice - offer.price),
        store_id: storeId,
        store_name: offer.storeName || opts.store.name,
        provider: opts.providerId,
        affiliate_url: offer.affiliateUrl || offer.productUrl,
        external_url: offer.productUrl,
        is_new_low: false,
        price_recorded_at: now,
        computed_at: now,
      });
    }

    if (priceRows.length > 0) {
      const { error: priceErr } = await withDbRetry(
        `price upsert (batch ${i})`,
        () =>
          Promise.resolve(
            db
              .from("prices")
              .upsert(priceRows, {
                onConflict: "product_id,store_id,country_code,currency",
                ignoreDuplicates: false,
              }),
          ),
      );
      if (priceErr) console.error(`[catalog-saver] price upsert error: ${priceErr.message}`);
    }

    if (lowestRows.length === 0) continue;

    const { error: lowestErr } = await withDbRetry(
      `lowest_prices_today upsert (batch ${i})`,
      () =>
        Promise.resolve(
          db
            .from("lowest_prices_today")
            .upsert(lowestRows, {
              onConflict: "product_id,country_code,currency",
              ignoreDuplicates: false,
            }),
        ),
    );
    if (lowestErr) {
      console.error(`[catalog-saver] lowest_prices_today upsert error: ${lowestErr.message}`);
      continue;
    }

    saved += lowestRows.length;
  }

  if (rejectedImages > 0) {
    console.warn(
      `[catalog-saver] rejected ${rejectedImages} ${opts.providerId} product(s) without a valid https image`,
    );
  }

  return saved;
}
