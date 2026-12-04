import type { CompareProductResult, CompareOffer } from "@/services/compare";
import type { SearchResultItem } from "@/lib/data/homepage";
import type { Product } from "@/lib/types/entities";
import { searchProducts } from "@/lib/search/engine";
import { buildStore } from "@/lib/data/marketplace-product-detail";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import {
  buildSmartModelQuery,
  smartMatchScore,
} from "@/lib/search/model-matcher";
import { clusterSignature } from "@/lib/search/cluster";
import { getBilingualSearchQueries } from "@/lib/search/arabic-search-dictionary";
import { normalizeText } from "@/lib/search/text-normalization";
import { storeRoundRobinKey } from "@/lib/search/types";
import { translateSearchQuery } from "@/lib/search/query-translation";
import {
  buildFingerprintQuery,
  extractProductFingerprint,
  fingerprintGroupKeyForTarget,
  matchProductFingerprint,
} from "@/lib/search/product-fingerprint";
import {
  countDistinctStores,
  fetchLiveMultiStoreFallback,
  getMissingLiveFallbackProviders,
  qualifyFallbackItems,
} from "@/lib/search/live-store-fallback";

/**
 * Multi-store comparison enrichment.
 *
 * When a product resolves to a single merchant offer (the common case for
 * live marketplace lookups), we query the unified live-product pipeline for
 * the same item on other stores and attach REAL matched listings as
 * additional comparison offers.
 *
 * Rules:
 * - Only real listings returned by active provider connectors are used.
 * - A listing qualifies only when its title strongly matches the base
 *   product title AND its price sits in a plausible band around the base
 *   price (guards against accessories/wrong-item matches).
 * - At most one offer per provider, capped total extras.
 * - Never fabricate offers, prices, or stores.
 */

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "for", "with", "of", "in", "on", "to",
  "new", "hot", "sale", "2023", "2024", "2025", "2026", "us", "eu", "plug",
  "free", "shipping", "fast", "delivery", "original", "genuine",
]);

// Terminal condition words mark the end of a listing's meaningful title (the
// "condition / seller tail"). When building the cross-store query we stop at
// these — everything after is seller/condition detail we don't need.
const TERMINAL_NOISE = new Set([
  "good", "excellent", "better", "best", "like", "never", "used",
  "poor", "fair", "acceptable", "unacceptable", "refurbished", "renewed",
  "sealed", "open", "boxed", "grade", "scratch", "scratches", "blemish",
  "blemished", "plain", "cracked", "broken", "battery", "condition",
]);

// Presentation / dimension / color words that should be *skipped* but must NOT
// truncate the query — a capacity or model token can legitimately follow them
// (e.g. "Fully Unlocked 6.1in - 128GB ..."). Dropping those next tokens is what
// made the generated query too broad to surface the genuine device.
const SKIP_NOISE = new Set([
  "fully", "factory", "international", "global", "official", "version",
  "warranty", "available", "stock", "ship", "ships", "ready", "all", "wide",
  "colors", "color", "colour", "esim", "sim", "inch", "inches", "1in", "only",
]);

// Cosine similarity over filtered token sets. 0.40 together with the
// sharedCoreTokens>=1 guard admits genuine model-variant twins whose titles
// differ in spelling/packaging ("Samsung Galaxy Watch 4 44mm" vs "Samsung
// Galaxy Watch4 SM-R870 Blk" score 0.5) while the token guard still rejects
// unrelated listings that happen to share a generic word.
const MIN_TITLE_SIMILARITY = 0.4;
const MIN_PRICE_RATIO = 0.33;
const MAX_PRICE_RATIO = 3;
const MAX_EXTRA_OFFERS = 4;
const MAX_QUERY_TOKENS = 6;
// Cap how long enrichment waits for the search fan-out. The engine already
// isolates per-provider failures (one provider 405/429 doesn't drop the ones
// that succeeded), but a stalled provider must never block the compare section.
const ENRICH_SEARCH_TIMEOUT_MS = 12_000;

/**
 * Run the unified search fan-out with a hard deadline. If a provider stalls and
 * the whole fan-out exceeds the budget, resolve with [] so enrichment fails
 * gracefully (returning the base result) instead of never settling.
 */
async function searchProductsWithinDeadline(
  query: string,
  limit: number,
): Promise<SearchResultItem[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      searchProducts(query, limit),
      new Promise<SearchResultItem[]>((resolve) => {
        timer = setTimeout(() => resolve([]), ENRICH_SEARCH_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function tokenizeTitle(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+.]+/gu, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[.+]+|[.+]+$/g, ""))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function setTitle(tokens: string[]): Set<string> {
  return new Set(tokens);
}

/** Cosine-style similarity over token sets. */
export function titleSimilarity(a: string, b: string): number {
  const sa = setTitle(tokenizeTitle(a));
  const sb = setTitle(tokenizeTitle(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  return inter / Math.sqrt(sa.size * sb.size);
}

/**
 * Count of meaningful title tokens shared between two product names.
 *
 * Works over the same stopword-filtered token sets as titleSimilarity, so a
 * shared token is a loaded identifier (brand/model/capacity word) — not "the",
 * "for", or a bare number. A genuinely comparable product must share at least
 * one such token with the base product; this hard guard is what lets the
 * similarity threshold be loosened without also admitting unrelated listings
 * that share only a generic word.
 */
export function sharedCoreTokens(a: string, b: string): number {
  const sa = setTitle(tokenizeTitle(a));
  const sb = setTitle(tokenizeTitle(b));
  let shared = 0;
  for (const t of sa) if (sb.has(t)) shared += 1;
  return shared;
}

/**
 * Build a focused cross-store search query from a seller title.
 *
 * The full seller title (e.g. "Apple iPhone 15 Fully Unlocked 6.1in - 128GB -
 * eSIM -Good") is a poor query: it mixes in condition, color and seller detail
 * that dilutes every provider connector's ranking, so the genuine same-product
 * listing on another store rarely makes the top-N cut. This derives a short
 * query of the meaningful core tokens (brand, model, capacity) while trimming
 * the condition/seller tail.
 *
 * The capacity/model tokens are deliberately kept — AliExpress relevance, for
 * example, returns the genuine device for queries like "iphone 15 128gb
 * unlocked" but not for the bare "apple iphone 15" (which surfaces only cases
 * and the wrong model). Only the terminal condition tail is dropped.
 */
export function buildCoreQuery(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  const kept: string[] = [];
  for (const word of words) {
    const alnum = word.replace(/[^\p{L}\p{N}]+/gu, "");
    if (alnum.length <= 1) continue;
    if (STOPWORDS.has(word)) continue;
    if (TERMINAL_NOISE.has(word)) {
      // A condition word marks the end of the meaningful title. Stop here once
      // we have already collected the core brand/model.
      if (kept.length > 0) break;
      continue;
    }
    if (SKIP_NOISE.has(word)) {
      // Presentation/dimension/color word: skip it but keep scanning — a useful
      // capacity or model token can follow ("Fully Unlocked 6.1in - 128GB").
      continue;
    }
    kept.push(alnum);
    if (kept.length >= MAX_QUERY_TOKENS) break;
  }

  if (kept.length === 0) return name;
  return kept.join(" ");
}

function offerFromSearchItem(item: SearchResultItem, baseProductId: string): CompareOffer {
  const store = buildStore(item.storeSlug || "partner", item.store);
  const merchantKey = normalizeText(item.store || item.storeSlug || "unknown");
  store.id = `${store.id}:${merchantKey}`;
  if (item.store) store.name = item.store;
  const originalPrice = item.originalPrice ?? item.price;
  const discountPercent =
    originalPrice > item.price
      ? Math.round(((originalPrice - item.price) / originalPrice) * 10000) / 100
      : (item.discount ?? 0);
  return {
    id: `price-${item.id}`,
    productId: baseProductId,
    storeId: store.id,
    price: item.price,
    originalPrice: item.originalPrice,
    currency: item.currency ?? (store.supportedCurrencies?.[0] ?? ""),
    countryCode: item.countryCode ?? null,
    inStock: item.inStock,
    isCurrent: true,
    recordedAt: new Date().toISOString(),
    store,
    provider: store.slug,
    discountPercent,
    externalUrl: item.affiliateUrl,
  };
}

export type ScoredCandidate = {
  item: SearchResultItem;
  score: number;
  ratio: number;
  storeSlug: string;
};

/**
 * Score a single search-engine candidate against a base product and decide
 * whether it is the SAME product available on another store.
 *
 * Strict real-data rules (nothing fabricated, ever):
 *  - Must not duplicate an already-attached offer.
 *  - Must come from a store not already represented in the base result.
 *  - Must carry a REAL, shoppable product-level destination URL. A merchant
 *    homepage, search/category page or opaque link never qualifies — such a
 *    listing is left unshoppable instead of being silently attached.
 *  - Must be in stock at a positive price inside the base price band
 *    (look-alike accessories that are much cheaper than the base product are
 *    rejected even when their titles overlap).
 *  - Must share at least one meaningful title token with the base product and
 *    clear MIN_TITLE_SIMILARITY cosine over the filtered token sets.
 *
 * Returns null when the candidate is a different product or cannot be shopped,
 * so enrichment never attaches a fabricated or unreachable offer.
 */
export function scoreCompareCandidate(
  baseName: string,
  basePrice: number,
  candidate: SearchResultItem,
  knownStores: ReadonlySet<string>,
  knownOfferIds: ReadonlySet<string>,
): ScoredCandidate | null {
  if (!candidate.name) return null;
  if (knownOfferIds.has(`${candidate.storeSlug}-${candidate.id}`)) return null;
  const storeSlug = candidate.storeSlug || "partner";
  if (knownStores.has(storeSlug)) return null;
  if (candidate.price <= 0 || !candidate.inStock) return null;
  if (!isValidProductDestinationUrl(candidate.affiliateUrl)) return null;

  const ratio = candidate.price / basePrice;
  if (ratio < MIN_PRICE_RATIO || ratio > MAX_PRICE_RATIO) return null;

  const fingerprint = matchProductFingerprint(
    extractProductFingerprint(baseName),
    extractProductFingerprint(candidate.name),
  );
  if (fingerprint.conflict) return null;

  const legacyScore = titleSimilarity(baseName, candidate.name);
  const legacyQualifies =
    sharedCoreTokens(baseName, candidate.name) >= 1 &&
    legacyScore >= MIN_TITLE_SIMILARITY;
  if (fingerprint.tier === 0 && !legacyQualifies) return null;

  const score =
    fingerprint.tier === 1
      ? Math.max(legacyScore, 0.95)
      : fingerprint.tier === 2
        ? Math.max(legacyScore, 0.8)
        : legacyScore;

  return { item: candidate, score, ratio, storeSlug };
}

/**
 * Pick the qualifying cross-store extras for a base product: the highest-scoring
 * match per store, capped at MAX_EXTRA_OFFERS, in score order. Pure and
 * synchronous so the cross-store matching rules can be regression-tested
 * without a network.
 */
export function selectCompareExtras(
  baseName: string,
  basePrice: number,
  candidates: readonly SearchResultItem[],
  knownStores: ReadonlySet<string>,
  knownOfferIds: ReadonlySet<string>,
  baseProductId: string,
): CompareOffer[] {
  const bestPerStore = new Map<string, ScoredCandidate>();
  for (const candidate of candidates) {
    const scored = scoreCompareCandidate(
      baseName,
      basePrice,
      candidate,
      knownStores,
      knownOfferIds,
    );
    if (!scored) continue;
    const existing = bestPerStore.get(scored.storeSlug);
    if (!existing || scored.score > existing.score) {
      bestPerStore.set(scored.storeSlug, scored);
    }
  }

  return [...bestPerStore.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_EXTRA_OFFERS)
    .map(({ item }) => offerFromSearchItem(item, baseProductId));
}

type EnrichedEntry = {
  result: CompareProductResult;
  expiresAt: number;
};

const ENRICH_TTL_MS = 10 * 60 * 1000;
const enrichCache = new Map<string, EnrichedEntry>();

function cacheKey(result: CompareProductResult): string {
  return `${result.product.name.trim().toLowerCase()}|${result.offers[0]?.storeId ?? ""}`;
}

/**
 * Attach real cross-store offers to a single-merchant comparison result.
 * Returns the original result untouched when no trustworthy matches exist.
 */
export async function enrichCompareResult(
  result: CompareProductResult,
): Promise<CompareProductResult> {
  const key = cacheKey(result);
  const cached = enrichCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  if (cached) enrichCache.delete(key);

  const enriched = await enrichCompareResultUncached(result);
  enrichCache.set(key, {
    result: enriched,
    expiresAt: Date.now() + ENRICH_TTL_MS,
  });
  return enriched;
}

async function enrichCompareResultUncached(
  result: CompareProductResult,
): Promise<CompareProductResult> {
  const baseOffer = result.offers[0];
  if (!baseOffer) return result;

  const baseName = result.product.name;
  const basePrice = baseOffer.price;
  if (!baseName || basePrice <= 0) return result;

  // Search the live pipeline with a focused core query rather than the full
  // seller title. A full title dilutes every provider's ranking so the genuine
  // same-product listing on another store rarely makes the top-N cut. The limit
  // is kept above the engine's default so a genuine cross-store twin is not
  // drowned out by the base store's own numerous listings.
  const coreQuery = buildCoreQuery(baseName);

  const knownStores = new Set(
    result.offers.map((o) => o.provider ?? o.store?.slug ?? o.storeId),
  );
  const knownIds = new Set(
    result.offers.map((o) => {
      const slug = o.provider ?? o.store?.slug ?? o.storeId;
      return `${slug}-${o.id.replace(/^price-/, "")}`;
    }),
  );

  let candidates: SearchResultItem[];
  try {
    candidates = await searchProductsWithinDeadline(coreQuery, 24);
  } catch {
    return result;
  }

  const extras = selectCompareExtras(
    baseName,
    basePrice,
    candidates,
    knownStores,
    knownIds,
    result.product.id,
  );

  if (extras.length === 0) return result;

  const offers = [...result.offers, ...extras].sort((a, b) => a.price - b.price);
  const lowest = offers[0];
  const highest = offers[offers.length - 1];
  const maxDiscount = Math.max(...offers.map((o) => o.discountPercent));
  const highestDiscountOffer = offers.reduce((best, o) =>
    o.discountPercent > best.discountPercent ? o : best,
  );
  for (const offer of offers) offer.isLowest = offer.id === lowest.id;
  for (const offer of offers) {
    offer.isHighestDiscount =
      maxDiscount > 0 && offer.discountPercent === maxDiscount;
  }

  return {
    ...result,
    offers,
    lowestPrice: lowest.price,
    highestPrice: highest.price,
    highestDiscount: maxDiscount,
    savingsVsHighest: Math.max(0, highest.price - lowest.price),
    savingsPercent:
      highest.price > lowest.price
        ? Math.round(((highest.price - lowest.price) / highest.price) * 10000) / 100
        : 0,
    providerCount: new Set(offers.map((o) => o.storeId)).size,
    cheapestStoreName: lowest.store?.name ?? result.cheapestStoreName,
    highestDiscountStoreName:
      highestDiscountOffer.store?.name ?? result.highestDiscountStoreName,
  };
}

/** Enrich many comparison results in parallel, tolerating failures. */
export async function enrichCompareResults(
  results: CompareProductResult[],
): Promise<CompareProductResult[]> {
  return Promise.all(
    results.map((r) =>
      enrichCompareResult(r).catch(() => r),
    ),
  );
}

export async function collectMatchingListingsAcrossStores(
  query: string,
  limit = 80,
  originalQuery = query,
): Promise<SearchResultItem[]> {
  const targetFingerprint = extractProductFingerprint(query);
  const hasFingerprintIdentity = Boolean(
    targetFingerprint.brand || targetFingerprint.model || targetFingerprint.coreType,
  );
  const smartModelQuery = buildSmartModelQuery(query);
  const fingerprintQuery = buildFingerprintQuery(query);
  const smartQuery =
    (targetFingerprint.model || targetFingerprint.specs.length > 0
      ? fingerprintQuery || smartModelQuery
      : smartModelQuery || fingerprintQuery) || query.trim();
  if (!smartQuery) return [];

  const [live, imported] = await Promise.all([
    searchProductsWithinDeadline(smartQuery, limit).catch(() => [] as SearchResultItem[]),
    import("@/lib/integration/database-catalog")
      .then((mod) =>
        mod.getSearchResultsFromDatabase(smartQuery, limit, {
          originalQuery,
        }),
      )
      .catch(() => [] as SearchResultItem[]),
  ]);

  const seen = new Set<string>();
  const matched: SearchResultItem[] = [];
  const rank = new Map<string, number>();
  for (const item of [...live, ...imported]) {
    if (!item.name || item.price <= 0) continue;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) continue;
    const itemKey = `${storeRoundRobinKey(item)}|${normalizeText(item.name)}`;
    if (seen.has(itemKey)) continue;

    if (hasFingerprintIdentity) {
      const fingerprint = matchProductFingerprint(
        targetFingerprint,
        extractProductFingerprint(item.name),
      );
      if (fingerprint.tier === 0) continue;
      rank.set(
        itemKey,
        (fingerprint.tier === 1 ? 1_000_000 : 500_000) + fingerprint.score,
      );
    } else {
      const score = smartMatchScore(query, item.name);
      if (score <= 0) continue;
      rank.set(itemKey, score);
    }

    seen.add(itemKey);
    matched.push(item);
  }

  return matched.sort(
    (a, b) =>
      (rank.get(`${storeRoundRobinKey(b)}|${normalizeText(b.name)}`) ?? 0) -
        (rank.get(`${storeRoundRobinKey(a)}|${normalizeText(a.name)}`) ?? 0) ||
      a.price - b.price,
  );
}

function productFromSearchItem(item: SearchResultItem): Product {
  const signature = clusterSignature(item.name);
  return {
    id: item.id,
    name: item.name,
    nameAr: null,
    slug: item.id,
    description: null,
    imageUrl: item.imageSrc,
    emoji: item.emoji || null,
    categorySlug: item.category || null,
    brand: signature.brand,
    rating: item.rating ?? null,
    reviewCount: item.reviewCount ?? 0,
    currency: item.currency ?? "USD",
    countryCode: item.countryCode ?? null,
    inStock: item.inStock,
    tags: [],
    isActive: true,
    lastSyncedAt: new Date().toISOString(),
    affiliateUrl: item.affiliateUrl,
  };
}

function summarizeCompareGroup(
  product: Product,
  offers: CompareOffer[],
  detailHref?: string,
): CompareProductResult {
  const sorted = [...offers].sort((a, b) => a.price - b.price);
  const lowest = sorted[0];
  const highest = sorted[sorted.length - 1];
  const maxDiscount = Math.max(...sorted.map((offer) => offer.discountPercent));
  const highestDiscountOffer = sorted.reduce((best, offer) =>
    offer.discountPercent > best.discountPercent ? offer : best,
  );

  for (const offer of sorted) {
    offer.isLowest = offer.id === lowest.id;
    offer.isHighestDiscount = maxDiscount > 0 && offer.discountPercent === maxDiscount;
  }

  return {
    product,
    offers: sorted,
    lowestPrice: lowest.price,
    highestPrice: highest.price,
    highestDiscount: maxDiscount,
    savingsVsHighest: Math.max(0, highest.price - lowest.price),
    savingsPercent:
      highest.price > lowest.price
        ? Math.round(((highest.price - lowest.price) / highest.price) * 10000) / 100
        : 0,
    providerCount: new Set(
      sorted.map((offer) => offer.provider ?? offer.store?.slug ?? offer.storeId),
    ).size,
    cheapestStoreName: lowest.store?.name ?? "",
    highestDiscountStoreName: highestDiscountOffer.store?.name ?? "",
    detailHref,
  };
}

const COMPARE_QUERY_CACHE_TTL_MS = 5 * 60_000;
const COMPARE_QUERY_CACHE_MAX_ENTRIES = 40;
const CORE_TYPE_COMPARE_LABELS: Readonly<Record<string, string>> = {
  "washing-machine": "washing machine",
  refrigerator: "refrigerator",
  microwave: "microwave",
  "air-conditioner": "air conditioner",
  tv: "smart tv",
  phone: "smartphone",
  laptop: "laptop",
};

export type CompareSearchTier = {
  tier: 1 | 2 | 3;
  query: string;
};

/** Build the exact-to-broad query waterfall from a product title or model. */
export function buildCompareSearchTiers(
  query: string,
  translatedQuery = query,
): CompareSearchTier[] {
  const fingerprint = extractProductFingerprint(translatedQuery);
  const coreType =
    CORE_TYPE_COMPARE_LABELS[fingerprint.coreType ?? ""] ??
    fingerprint.coreType?.replace(/-/g, " ") ??
    "";
  const exact =
    buildCoreQuery(translatedQuery) ||
    buildFingerprintQuery(translatedQuery) ||
    buildSmartModelQuery(translatedQuery) ||
    translatedQuery.trim() ||
    query.trim();
  const brandAndType = [
    fingerprint.brand,
    coreType,
    fingerprint.keySpec,
  ].filter(Boolean).join(" ");
  const tiers = [
    { tier: 1 as const, query: exact },
    { tier: 2 as const, query: brandAndType || exact },
    { tier: 3 as const, query: coreType || exact },
  ];
  const seen = new Set<string>();
  return tiers.filter(({ query: tierQuery }) => {
    const key = normalizeText(tierQuery);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type CompareQueryCacheEntry = {
  results: CompareProductResult[];
  expiresAt: number;
};

const compareQueryCache = new Map<string, CompareQueryCacheEntry>();

function readCompareQueryCache(key: string): CompareProductResult[] | null {
  const cached = compareQueryCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    compareQueryCache.delete(key);
    return null;
  }
  // Refresh recency so the bounded map behaves as an LRU, not plain FIFO.
  compareQueryCache.delete(key);
  compareQueryCache.set(key, cached);
  return cached.results;
}

function writeCompareQueryCache(key: string, results: CompareProductResult[]): void {
  if (results.length === 0) return;
  compareQueryCache.delete(key);
  compareQueryCache.set(key, {
    results,
    expiresAt: Date.now() + COMPARE_QUERY_CACHE_TTL_MS,
  });
  while (compareQueryCache.size > COMPARE_QUERY_CACHE_MAX_ENTRIES) {
    const oldest = compareQueryCache.keys().next().value;
    if (oldest === undefined) break;
    compareQueryCache.delete(oldest);
  }
}

/** Focused cross-store comparison for one searched product title/model. */
export async function compareProductsForQuery(
  query: string,
  maxGroups = 6,
): Promise<CompareProductResult[]> {
  const target = query.trim();
  if (!target) return [];

  const cacheKey = `${target.toLowerCase()}|${maxGroups}`;
  const cached = readCompareQueryCache(cacheKey);
  if (cached) return cached;

  // Arabic / Franco-Arab titles must be translated before the English
  // marketplace connectors and title matchers can find the same product.
  const translation = await translateSearchQuery(target);
  const searchQuery = translation.translatedQuery || target;
  const targetFingerprint = extractProductFingerprint(searchQuery);
  const useFingerprintGroups = Boolean(
    targetFingerprint.brand || targetFingerprint.model || targetFingerprint.coreType,
  );
  const candidateGroupKey = (item: SearchResultItem): string | null => {
    const fingerprint = extractProductFingerprint(item.name);
    if (
      targetFingerprint.coreType &&
      fingerprint.coreType &&
      targetFingerprint.coreType !== fingerprint.coreType
    ) return null;
    const match = matchProductFingerprint(targetFingerprint, fingerprint);
    if (targetFingerprint.brand && targetFingerprint.model && match.tier > 0) {
      return fingerprintGroupKeyForTarget(targetFingerprint, fingerprint);
    }
    return fingerprint.key || clusterSignature(item.name).key || normalizeText(item.name);
  };
  const candidates: SearchResultItem[] = [];
  const seenCandidates = new Set<string>();
  const addCandidates = (items: readonly SearchResultItem[]): void => {
    for (const item of items) {
      const key = `${storeRoundRobinKey(item)}|${normalizeText(item.name)}`;
      if (seenCandidates.has(key)) continue;
      seenCandidates.add(key);
      candidates.push(item);
    }
  };
  const groupedStoreCounts = (): Map<string, Set<string>> => {
    const groups = new Map<string, Set<string>>();
    for (const item of candidates) {
      const key = candidateGroupKey(item);
      if (!key) continue;
      const stores = groups.get(key) ?? new Set<string>();
      stores.add(storeRoundRobinKey(item));
      groups.set(key, stores);
    }
    return groups;
  };
  const hasCrossStoreGroup = (): boolean =>
    [...groupedStoreCounts().values()].some((stores) => stores.size >= 2);

  const tiers = buildCompareSearchTiers(target, searchQuery);
  for (const tier of tiers) {
    const queries = getBilingualSearchQueries(tier.query);
    const results = await Promise.all(
      queries.map((searchTerm) =>
        collectMatchingListingsAcrossStores(
          searchTerm,
          80,
          tier.tier === 1 ? target : searchTerm,
        ),
      ),
    );
    addCandidates(results.flat());
    if (countDistinctStores(candidates) >= 3 && hasCrossStoreGroup()) break;
  }

  const broadQuery = tiers[tiers.length - 1]?.query || searchQuery;
  if (countDistinctStores(candidates) < 3 || !hasCrossStoreGroup()) {
    const fallback = await fetchLiveMultiStoreFallback(broadQuery, {
      originalQuery: broadQuery,
      providerIds: getMissingLiveFallbackProviders(candidates),
    });
    const qualified = qualifyFallbackItems(broadQuery, fallback.items);
    addCandidates(qualified);
    if (qualified.length > 0) {
      console.log(
        `[api/compare] live multi-store fallback providers=[${fallback.providers.join(",")}] items=${qualified.length} query="${broadQuery}"`,
      );
    }
  }

  if (candidates.length === 0) return [];

  const fingerprintRank = (item: SearchResultItem) =>
    matchProductFingerprint(
      targetFingerprint,
      extractProductFingerprint(item.name),
    );

  const groups = new Map<string, SearchResultItem[]>();
  for (const item of candidates) {
    const key = candidateGroupKey(item);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const scoredResults: { result: CompareProductResult; score: number }[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => {
      if (useFingerprintGroups) {
        const left = fingerprintRank(a);
        const right = fingerprintRank(b);
        if (left.tier !== right.tier) return right.tier - left.tier;
        if (left.score !== right.score) return right.score - left.score;
      }
      return (
        smartMatchScore(searchQuery, b.name) - smartMatchScore(searchQuery, a.name) ||
        a.price - b.price
      );
    });
    const representative = group[0];
    // Exactly ONE lowest-priced listing per distinct store — never several
    // offers from the same store in the target comparison.
    const bestPerStore = new Map<string, SearchResultItem>();
    for (const item of group) {
      const storeKey = storeRoundRobinKey(item);
      const existing = bestPerStore.get(storeKey);
      if (!existing || item.price < existing.price) bestPerStore.set(storeKey, item);
    }
    const offers = [...bestPerStore.values()]
      .map((item) => offerFromSearchItem(item, representative.id))
      .sort((a, b) => a.price - b.price);
    const representativeFingerprint = extractProductFingerprint(representative.name);
    const detailQuery =
      (representativeFingerprint.model || representativeFingerprint.specs.length > 0
        ? representativeFingerprint.query
        : buildSmartModelQuery(representative.name)) ||
      representativeFingerprint.query ||
      representative.name;
    const representativeMatch = useFingerprintGroups
      ? fingerprintRank(representative)
      : null;
    scoredResults.push({
      result: summarizeCompareGroup(
        productFromSearchItem(representative),
        offers,
        `/compare?q=${encodeURIComponent(detailQuery)}`,
      ),
      // Prefer the group whose title is the closest match to the target, then
      // the one carried by the most stores. This prevents a cheap accessory
      // cluster from hijacking a target-device comparison.
      score: representativeMatch
        ? (representativeMatch.tier === 1 ? 1_000_000 : 500_000) +
          representativeMatch.score * 100 +
          smartMatchScore(searchQuery, representative.name)
        : smartMatchScore(searchQuery, representative.name),
    });
  }

  const results = scoredResults
    .filter(({ result }) => result.providerCount >= 2)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.result.providerCount - a.result.providerCount ||
        a.result.lowestPrice - b.result.lowestPrice ||
        a.result.product.name.localeCompare(b.result.product.name),
    )
    .slice(0, maxGroups)
    .map((entry) => entry.result);

  writeCompareQueryCache(cacheKey, results);
  return results;
}
