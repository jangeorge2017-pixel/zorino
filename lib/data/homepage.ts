import { cachedWebResponse } from "@/lib/utils/web-response-cache";
import { getCategories } from "@/services/categories";
import {
  getTopCoupons as fetchTopCoupons,
  getAllCoupons,
  getActiveCouponCount,
} from "@/services/coupons";
import { getStores } from "@/services/stores";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import { isUsableRemoteProductImageUrl, normalizeProductImageUrl } from "@/lib/images/product-image";
import { hasOfficialStoreLogo, resolveStoreLogoSrc } from "@/lib/assets";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import {
  getIntegratedDeals,
  getIntegratedSectionProducts,
  getIntegratedTrendingDeals,
} from "@/lib/integration/catalog-service";
import { ZH_POPULAR_SEARCHES } from "@/lib/zorino-home/content";
import {
  couponToFeaturedBrand,
  type FeaturedCouponBrand,
} from "@/lib/zorino-home/featured-coupon-brands";
import { withFallbackCategories } from "@/lib/zorino-home/presentation";
import { isSupportedCurrency, type CurrencyCode } from "@/lib/international/config";
import { formatCurrency as formatCurrencyValue } from "@/lib/international/format";
/* Live storefront fallback disabled in web runtime to prevent OOM/scraping. */
import type { ListingCondition, ProductCard } from "@/lib/search/types";
import type {
  FloatingProductCard,
  FooterStatItem,
  HeroStatItem,
  HomepageCategoryItem,
  TopCouponCard,
  TrendingDealCard,
} from "@/lib/types/entities";

const HERO_ORBIT_POSITIONS = [
  "orbit-top",
  "orbit-upper-left",
  "orbit-upper-right",
  "orbit-lower-right",
] as const;

const CATEGORY_ACCENTS: Record<string, string | null> = {
  phones: "blue",
  laptops: "cyan",
  gaming: "purple",
  tvs: "orange",
  home: "green",
  wearables: "pink",
  fashion: "indigo",
  electronics: "yellow",
  audio: "cyan",
  beauty: "pink",
  sports: "orange",
};

function formatStatCount(count: number): string {
  if (count >= 1_000_000) return `${Math.floor(count / 1_000_000)}M+`;
  if (count >= 1_000) return `${Math.floor(count / 1_000)}K+`;
  return String(count);
}

function formatExactCount(count: number): string {
  return count.toLocaleString("en-US");
}

function formatCurrency(amount: number, currencyCode: string): string {
  if (!isSupportedCurrency(currencyCode)) return `${amount.toFixed(2)} ${currencyCode}`;
  return formatCurrencyValue(amount, currencyCode);
}


type DbFallbackDeal = TrendingDealCard & { providerKey: string; storeSlug: string; category?: string };

function mapProductRowToDeal(row: any): DbFallbackDeal | null {
  const image = normalizeProductImageUrl(row.image_url);
  if (!isUsableRemoteProductImageUrl(image) || image.startsWith("data:")) return null;
  const price = Number(row.lowest_price ?? 0);
  if (!Number.isFinite(price) || price <= 0) return null;
  const rawOriginal = Number(row.original_price ?? 0);
  const originalPrice = Number.isFinite(rawOriginal) && rawOriginal > price ? rawOriginal : price;
  const discount = originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0;
  const name = String(row.product_name ?? "").trim();
  if (!name) return null;
  const destination = String(row.affiliate_url ?? row.external_url ?? "").trim();
  if (!destination.startsWith("http")) return null;
  const computedAt = Date.parse(String(row.computed_at ?? ""));
  const updatedMins = Number.isFinite(computedAt) ? Math.max(0, Math.round((Date.now() - computedAt) / 60000)) : 60;
  const providerKey = String(row.provider ?? row.store_name ?? "store").toLowerCase();
  const productId = String(row.product_id ?? row.id ?? name).trim();
  return {
    id: productId,
    productId,
    modelKey: typeof row.model_key === "string" ? row.model_key : null,
    name,
    imageSrc: image,
    emoji: "dY>?�,?",
    price,
    originalPrice,
    discount,
    currency: String(row.currency ?? "USD").toUpperCase(),
    store: String(row.store_name ?? row.provider ?? "Store"),
    storeSlug: providerKey,
    storeLogoSrc: "",
    storeInitial: String(row.store_name ?? row.provider ?? "S").slice(0, 2).toUpperCase(),
    rating: 0,
    reviews: 0,
    category: String(row.model_key ?? "general"),
    updatedMins,
    priceHistory: [originalPrice, price],
    affiliateUrl: destination,
    providerKey,
  };
}

const loadDbFallbackDealPool = () =>
  cachedWebResponse("homepage:db-fallback-deal-pool", async (): Promise<DbFallbackDeal[]> => {
    try {
      const supabase = createSupabaseAnonClient();
      if (!supabase) return [];

      const selectCols =
        "id, product_id, product_name, image_url, lowest_price, original_price, store_name, provider, affiliate_url, external_url, country_code, currency, model_key, computed_at, discount_percent";
      const rowLimit = 40;

      const runQuery = (orderBy: "discount_percent" | "id") =>
        supabase
          .from("lowest_prices_today")
          .select(selectCols)
          .gt("lowest_price", 0)
          .not("image_url", "is", null)
          .neq("image_url", "")
          .order(orderBy, { ascending: false, nullsFirst: false })
          .limit(rowLimit);

      const attempts: Array<"discount_percent" | "id"> = ["discount_percent", "id"];
      const seen = new Set<string>();
      const out: DbFallbackDeal[] = [];
      for (const orderBy of attempts) {
        const { data, error } = await runQuery(orderBy);
        if (error || !data) continue;
        for (const row of data as any[]) {
          const deal = mapProductRowToDeal(row);
          if (!deal) continue;
          const key = String(deal.productId ?? deal.id).toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(deal);
        }
        if (out.length >= rowLimit) break;
      }
      return out;
    } catch {
      return [];
    }
  });

async function getDbFallbackDeals(limit = 24): Promise<TrendingDealCard[]> {
  return distributeByStore(await loadDbFallbackDealPool(), limit);
}

function distributeByStore(items: DbFallbackDeal[], limit: number): TrendingDealCard[] {
  const preferred = ["amazon", "noon", "jumia", "b-tech", "btech", "carrefour", "raneen", "aliexpress", "ebay"];
  const groups = new Map<string, DbFallbackDeal[]>();
  for (const item of items) {
    const k = String(item.providerKey || item.storeSlug || "other").toLowerCase();
    const arr = groups.get(k) ?? [];
    arr.push(item);
    groups.set(k, arr);
  }
  const orderedKeys = [
    ...preferred.filter((k) => groups.has(k)),
    ...[...groups.keys()].filter((k) => !preferred.includes(k)),
  ];
  const out: TrendingDealCard[] = [];
  while (out.length < limit && orderedKeys.some((k) => (groups.get(k)?.length ?? 0) > 0)) {
    for (const k of orderedKeys) {
      const arr = groups.get(k);
      if (!arr || arr.length === 0) continue;
      out.push(arr.shift()!);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function fillDealSection(existing: TrendingDealCard[], fallback: TrendingDealCard[], minCount: number, prefix: string): TrendingDealCard[] {
  const out = [...existing];
  const seen = new Set(out.map((d) => String(d.productId ?? d.id ?? d.name).toLowerCase()));
  for (const item of fallback) {
    if (out.length >= minCount) break;
    const key = String(item.productId ?? item.id ?? item.name).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, id: `${prefix}-fill-${out.length}-${item.id}` });
  }
  return out;
}
function couponToCard(coupon: Awaited<ReturnType<typeof fetchTopCoupons>>["data"][number]): TopCouponCard {
  const store = coupon.store;
  const localLogoSrc = hasOfficialStoreLogo(store?.slug)
    ? resolveStoreLogoSrc(store?.slug)
    : null;
  return {
    id: coupon.id,
    store: store?.name ?? "Store",
    storeSlug: store?.slug,
    storeLogoSrc:
      localLogoSrc ?? store?.logoUrl ?? resolveStoreLogoSrc(store?.slug ?? "default"),
    storeInitial: store?.logoInitial ?? store?.name.slice(0, 2) ?? "?",
    offer: coupon.offer,
    minSpend: coupon.minSpend ?? "No minimum",
    code: coupon.code,
    discount: coupon.discount,
    discountType: coupon.discountType,
    currency: coupon.currency,
    usedTimes: coupon.usedTimes,
    verified: coupon.verified,
    url: coupon.affiliateUrl ?? undefined,
  };
}

export type HomepageSectionProducts = {
  flash: TrendingDealCard[];
  priceDrops: TrendingDealCard[];
  newArrivals: TrendingDealCard[];
  topRated: TrendingDealCard[];
  editorsPicks: TrendingDealCard[];
};

/** Product grids below Trending Deals / Top Coupons ? live multi-marketplace search. */
export async function getHomepageSectionProducts(): Promise<HomepageSectionProducts> {
  let sections: HomepageSectionProducts = { flash: [], priceDrops: [], newArrivals: [], topRated: [], editorsPicks: [] };
  try {
    sections = await getIntegratedSectionProducts();
  } catch {
    sections = { flash: [], priceDrops: [], newArrivals: [], topRated: [], editorsPicks: [] };
  }

  const fallback = await getDbFallbackDeals(60);
  const byDiscount = [...fallback].sort((a, b) => b.discount - a.discount || a.price - b.price);
  const byNewest = [...fallback].sort((a, b) => a.updatedMins - b.updatedMins || b.discount - a.discount);
  const byPrice = [...fallback].sort((a, b) => a.price - b.price);

  const flash = fillDealSection(sections.flash ?? [], byDiscount, 8, "flash");
  const used = new Set(flash.map((d) => String(d.productId ?? d.id ?? d.name).toLowerCase()));
  const dropPool = (byDiscount.length ? byDiscount : byPrice).filter((d) => !used.has(String(d.productId ?? d.id ?? d.name).toLowerCase()));
  const priceDrops = fillDealSection(sections.priceDrops ?? [], dropPool, 8, "drop");
  for (const d of priceDrops) used.add(String(d.productId ?? d.id ?? d.name).toLowerCase());
  const newPool = (byNewest.length ? byNewest : byPrice).filter((d) => !used.has(String(d.productId ?? d.id ?? d.name).toLowerCase()));
  const newArrivals = fillDealSection(sections.newArrivals ?? [], newPool, 8, "new");
  for (const d of newArrivals) used.add(String(d.productId ?? d.id ?? d.name).toLowerCase());
  const restPool = fallback.filter((d) => !used.has(String(d.productId ?? d.id ?? d.name).toLowerCase()));

  return {
    flash,
    priceDrops,
    newArrivals,
    topRated: fillDealSection(sections.topRated ?? [], restPool.length ? restPool : byDiscount, 8, "rated"),
    editorsPicks: fillDealSection(sections.editorsPicks ?? [], [...restPool].reverse().length ? [...restPool].reverse() : byDiscount, 8, "pick"),
  };
}

/** Homepage trending deals ? live multi-marketplace search. */
export async function getTrendingDeals(limit = 4): Promise<TrendingDealCard[]> {
  try {
    const deals = await getIntegratedTrendingDeals(limit);
    if (deals.length >= Math.min(limit, 4)) return deals.slice(0, limit);
    const fallback = await getDbFallbackDeals(Math.max(limit, 8));
    return fillDealSection(deals, fallback.sort((a, b) => b.discount - a.discount || a.price - b.price), limit, "trend").slice(0, limit);
  } catch {
    const fallback = await getDbFallbackDeals(Math.max(limit, 8));
    return fallback.slice(0, limit);
  }
}

/** Top coupons for homepage. */
export async function getTopCouponsForHomepage(limit = 4): Promise<TopCouponCard[]> {
  try {
    const { data, error } = await fetchTopCoupons(limit);
    if (error || !Array.isArray(data)) return [];
    return data.map(couponToCard);
  } catch (error) {
    console.error("[homepage] top coupons failed:", error);
    return [];
  }
}

/**
 * Featured coupon brands for the homepage carousel — real DB coupons only.
 * The static brand list contributes visual styling (colors/logos), never
 * offers or codes. Returns an empty array when no live coupons exist.
 */
export async function getFeaturedCouponBrandsForHomepage(
  limit = 8,
): Promise<FeaturedCouponBrand[]> {
  const coupons = await getTopCouponsForHomepage(limit);
  return coupons.map(couponToFeaturedBrand);
}
/** All active coupons (coupons listing page). */
export async function getCouponsForPage() {
  const { data, error } = await getAllCoupons();
  if (error) return [];
  return data.map(couponToCard);
}

/** Hero orbit ? live marketplace products (never broken placeholders). */
export async function getHeroFloatingProducts(): Promise<FloatingProductCard[]> {
  const isUsableHeroDeal = (deal: TrendingDealCard) => {
    const image = normalizeProductImageUrl(deal.imageSrc);
    return (
      deal.price > 0 &&
      isUsableRemoteProductImageUrl(image) &&
      !image.startsWith("data:")
    );
  };

  let pool: TrendingDealCard[] = [];
  try {
    const [dbPool, trending] = await Promise.all([
      getDbFallbackDeals(30),
      getTrendingDeals(12).catch(() => [] as TrendingDealCard[]),
    ]);
    const merged = [...dbPool, ...trending];
    const seen = new Set<string>();
    pool = merged.filter((d) => {
      const key = String(d.productId ?? d.id ?? d.name ?? "").toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return isUsableHeroDeal(d);
    });
  } catch {
    pool = [];
  }

  if (pool.length < 4) {
    try {
      const sections = await getHomepageSectionProducts();
      const extra = [...sections.flash, ...sections.priceDrops, ...sections.newArrivals, ...sections.topRated, ...sections.editorsPicks];
      const seen = new Set(pool.map((d) => String(d.productId ?? d.id ?? d.name ?? "").toLowerCase()));
      for (const d of extra) {
        const key = String(d.productId ?? d.id ?? d.name ?? "").toLowerCase();
        if (!key || seen.has(key) || !isUsableHeroDeal(d)) continue;
        seen.add(key);
        pool.push(d);
      }
    } catch {
      // keep pool
    }
  }

  const usable = pool.slice(0, 30);
  const selected = usable.slice(0, 4);
  return selected.map((deal, index) => {
    const position = HERO_ORBIT_POSITIONS[index];
    const dealWithUrls = deal as TrendingDealCard & {
      productUrl?: string | null;
      product_url?: string | null;
      affiliate_url?: string | null;
      url?: string | null;
    };
    const destinationUrl =
      dealWithUrls.productUrl?.trim() ||
      dealWithUrls.product_url?.trim() ||
      deal.affiliateUrl?.trim() ||
      dealWithUrls.affiliate_url?.trim() ||
      dealWithUrls.url?.trim();
    const external = Boolean(destinationUrl && isValidProductDestinationUrl(destinationUrl));
    const href = external
      ? destinationUrl || ""
      : `/search?q=${encodeURIComponent(deal.name)}`;
    const fallbacks = usable
      .filter((d, i) => i !== index)
      .map((d) => normalizeProductImageUrl(d.imageSrc))
      .filter((src, i, arr) => isUsableRemoteProductImageUrl(src) && arr.indexOf(src) === i)
      .slice(0, 12);
    return {
      imageSrc: normalizeProductImageUrl(deal.imageSrc),
      imageFallbacks: fallbacks,
      discount: deal.discount > 0 ? `-${Math.round(deal.discount)}%` : "",
      price: formatCurrency(deal.price, deal.currency),
      original: deal.originalPrice > deal.price ? formatCurrency(deal.originalPrice, deal.currency) : "",
      position,
      href,
      external,
      label: `View ${deal.name} from ${deal.store}`,
    };
  });
}

/** Category grid from Supabase. */
export async function getHomepageCategories(): Promise<HomepageCategoryItem[]> {
  let data: Awaited<ReturnType<typeof getCategories>>["data"] = [];
  try {
    const result = await getCategories();
    if (result.error || !Array.isArray(result.data)) {
      return withFallbackCategories([]);
    }
    data = result.data;
  } catch (error) {
    console.error("[homepage] categories failed:", error);
    return withFallbackCategories([]);
  }
  if (data.length === 0) return withFallbackCategories([]);

  return withFallbackCategories(
    data.map((category, index) => ({
      slug: category.slug,
      label: category.name,
      active: index === 2,
      accent: CATEGORY_ACCENTS[category.slug] ?? null,
    })),
  );
}
/** Popular searches — static chips on the critical path; live terms stream in. */
export function getPopularSearchesStatic(): string[] {
  return ZH_POPULAR_SEARCHES;
}

/** Popular searches — short keyword chips for the search dropdown. */
export async function getPopularSearchesLive(): Promise<string[]> {
  // Prefer curated short chips so the dropdown never overflows with product titles.
  // Marketplace enablement is unrelated to chip text — search engine still fans out dynamically.
  return ZH_POPULAR_SEARCHES;
}

/** @deprecated Use getPopularSearchesStatic + getPopularSearchesLive */
export async function getPopularSearches(): Promise<string[]> {
  return getPopularSearchesLive();
}
/**
 * Live catalog stats for hero + footer.
 * Reads the Supabase catalog directly, independent of which affiliate
 * credentials this deployment currently holds.
 * Stores = active Supabase store rows.
 * Products = maintained/exact real catalog size.
 * Coupons = active Supabase coupon rows.
 */
function countActiveSupabaseRows(
  table: "stores" | "coupons",
): Promise<number | null> {
  return cachedWebResponse(
    `homepage:count:${table}`,
    async () => {
      const supabase = createSupabaseAnonClient();
      if (!supabase) return null;
      const { count, error } = await supabase
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("is_active", true);
      return error ? null : (count ?? 0);
    },
    { shouldCache: (count) => typeof count === "number" && count > 0 },
  );
}

type HomepageStats = {
  hero: HeroStatItem[];
  footer: FooterStatItem[];
};

const DEGRADED_HOMEPAGE_STATS: HomepageStats = {
  hero: [
    { key: "stores", value: "0", label: "Stores", tone: "purple" },
    { key: "products", value: "0", label: "Products", tone: "blue" },
    { key: "coupons", value: "0", label: "Coupons", tone: "green" },
    { key: "tracking", value: "Real-time", label: "Price Tracking", tone: "violet" },
  ],
  footer: [
    { key: "stores", value: "0", label: "Stores" },
    { key: "products", value: "0", label: "Products" },
    { key: "coupons", value: "0", label: "Coupons" },
    { key: "users", value: "0", label: "Happy Users" },
  ],
};

async function loadHomepageStats(): Promise<HomepageStats | null> {
  const [storeCountResult, couponCountResult, productCountResult] = await Promise.all([
    countActiveSupabaseRows("stores").catch(() => null),
    countActiveSupabaseRows("coupons").catch(() => null),
    import("@/lib/integration/database-catalog")
      .then(({ getRealCatalogProductCount }) => getRealCatalogProductCount())
      .catch(() => 0),
  ]);

  let storeCount = storeCountResult ?? 0;
  if (storeCountResult === null) {
    try {
      const { data, error } = await getStores({ includeAllActive: true });
      if (error) return null;
      storeCount = data?.length ?? 0;
    } catch {
      return null;
    }
  }

  let couponCount = couponCountResult ?? 0;
  if (couponCountResult === null) {
    try {
      couponCount = await getActiveCouponCount();
    } catch {
      return null;
    }
  }

  if (storeCount <= 0 || couponCount <= 0 || productCountResult <= 0) return null;

  return {
    hero: [
      { key: "stores", value: formatExactCount(storeCount), label: "Stores", tone: "purple" },
      { key: "products", value: formatExactCount(productCountResult), label: "Products", tone: "blue" },
      { key: "coupons", value: formatExactCount(couponCount), label: "Coupons", tone: "green" },
      { key: "tracking", value: "Real-time", label: "Price Tracking", tone: "violet" },
    ],
    footer: [
      { key: "stores", value: formatExactCount(storeCount), label: "Stores" },
      { key: "products", value: formatExactCount(productCountResult), label: "Products" },
      { key: "coupons", value: formatExactCount(couponCount), label: "Coupons" },
      { key: "users", value: "0", label: "Happy Users" },
    ],
  };
}

/** Homepage stats — cached with the catalog so the exact product/store counts
 *  aren't recomputed (and the DB isn't hit) on every homepage render. */
export function getHomepageStats(): Promise<HomepageStats> {
  return cachedWebResponse("homepage:stats", async () => (await loadHomepageStats()) ?? DEGRADED_HOMEPAGE_STATS, {
    shouldCache: (stats) => stats.hero[0].value !== "0" && stats.hero[2].value !== "0",
  });
}

/** Active stores for /stores page. */
export async function getStoresForPage() {
  const { data, error } = await getStores();
  if (error) return [];
  return data;
}

/** Active categories for /categories page. */
export async function getCategoriesForPage() {
  const { data, error } = await getCategories();
  if (error) return [];
  return data;
}

/** Active deals for /deals page — live multi-marketplace search. */
export async function getDealsForPage() {
  return getIntegratedDeals(48);
}

export type SearchResultItem = {
  id: string;
  name: string;
  imageSrc: string;
  emoji: string;
  price: number;
  originalPrice: number;
  discount: number;
  store: string;
  storeSlug: string;
  rating: number;
  reviewCount: number;
  /** Sales / order volume when provided by the marketplace API. */
  salesCount?: number;
  /** Shipping / delivery summary when provided by the marketplace API. */
  shipping?: string;
  inStock: boolean;
  category: string;
  /** Real currency code for this listing (provider source). Defaults are never assumed here. */
  currency?: string;
  /** Real country code for this listing (provider source). */
  countryCode?: string;
  /** Outbound affiliate or product URL (live marketplace results). */
  affiliateUrl?: string;
  /**
   * Listing condition class ("new" | "refurbished" | "used") — used by the
   * condition-diversity guardrail and New/Refurbished grouping. Absent rows
   * (e.g. DB-imported) are classified from the title by the guardrail.
   */
  condition?: ListingCondition;
  productCard?: ProductCard;
};

/**
 * Product search for /search page — ZORINO Global Search Engine.
 * Fans out to configured providers (AliExpress, eBay, …), ranks, dedupes, compares.
 */
export async function getSearchResults(
  query: string,
  sort?: "relevance" | "price",
  activeCurrency?: CurrencyCode,
  originalQuery?: string,
): Promise<SearchResultItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  // Detect and translate Arabic/Franco-Arab queries to English for searching
  const { translateSearchQuery } = await import("@/lib/search/query-translation");
  const {
    translatedQuery,
    searchQuery: cleanSearchQuery,
    wasTranslated,
    originalQuery: translatedOriginal,
  } = await translateSearchQuery(trimmed);
  const searchQuery = cleanSearchQuery || translatedQuery || trimmed;

  const { searchProductsSurface } = await import("@/lib/canonical/consumption/search");
  return searchProductsSurface(
    searchQuery,
    undefined,
    sort,
    activeCurrency,
    wasTranslated,
    originalQuery || translatedOriginal || trimmed,
  );
}

/** Paged search results for the /search page "Load more" flow. */
export async function getSearchResultsPage(
  query: string,
  offset: number,
  limit: number,
  sort?: "relevance" | "price",
  activeCurrency?: CurrencyCode,
  originalQuery?: string,
) {
  // Detect and translate Arabic/Franco-Arab queries to English for searching
  const { translateSearchQuery } = await import("@/lib/search/query-translation");
  const {
    translatedQuery,
    searchQuery: cleanSearchQuery,
    wasTranslated,
    originalQuery: translatedOriginal,
  } = await translateSearchQuery(query.trim());
  const searchQuery = cleanSearchQuery || translatedQuery || query.trim();

  const { searchResultsPagedSurface } = await import("@/lib/canonical/consumption/search");
  const page = await searchResultsPagedSurface(
    searchQuery,
    offset,
    limit,
    sort,
    activeCurrency,
    wasTranslated,
    originalQuery || translatedOriginal || query.trim(),
  );

  return page;
}

/** Filter options for search page — derived from live search results across all active providers. */
export async function getSearchFilters(results: SearchResultItem[] = []) {
  const { filtersFromSearchResults } = await import("@/services/aliexpress/search");
  if (results.length > 0) return filtersFromSearchResults(results);
  // Empty fallback — no hardcoded provider list. Filters are always derived from live results.
  return { categories: [] as { value: string; label: string }[], stores: [] as { value: string; label: string }[] };
}

// Back-compat alias used by CouponSectionContainer
export { getTopCouponsForHomepage as getTopCoupons };
