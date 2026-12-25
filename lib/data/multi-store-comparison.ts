import {
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
  shouldSkipLiveFetch,
} from "@/lib/memory-guard";
import type { CompareProductResult, CompareOffer } from "@/services/compare";
import type { SearchResultItem } from "@/lib/data/homepage";
import type { Product } from "@/lib/types/entities";
import { searchProducts } from "@/lib/search/engine";
import {
  buildModelFamilyKey,
  buildModelKey,
  modelKeySimilarity,
} from "@/lib/search/model-key";
import { buildStore } from "@/lib/data/marketplace-product-detail";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import {
  buildSmartModelQuery,
  smartMatchScore,
} from "@/lib/search/model-matcher";
import { clusterSignature } from "@/lib/search/cluster";
import { cleanSearchableText, normalizeText } from "@/lib/search/text-normalization";
import { translateSearchQuery } from "@/lib/search/query-translation";
import {
  buildFingerprintQuery,
  extractProductFingerprint,
  matchProductFingerprint,
} from "@/lib/search/product-fingerprint";
import { analyzeSearchQueryIntent } from "@/lib/search/query-intent";
import {
  hasAccessoryTerm,
  hasHandsetAccessoryTerm,
  passesStrictDeviceGuard,
} from "@/lib/search/accessory-exclusion";
import { analyzeStrictIntent, isRepairOrPartsListing } from "@/lib/search/relevance";
import { classifyListingCondition } from "@/lib/search/condition-diversity";
import {
  countDistinctStores,
  fetchLiveMultiStoreFallback,
  LIVE_MULTI_STORE_MIN_STORES,
  qualifyFallbackItems,
} from "@/lib/search/live-store-fallback";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import { buildStrictAllTokenFilter } from "@/lib/integration/word-match-filter";
import {
  DISPLAY_CURRENCY,
  toDisplayCurrency,
} from "@/lib/search/display-currency";
import {
  isSupportedCurrency,
  type CurrencyCode,
} from "@/lib/international/config";
import {
  readBoundedCacheEntry,
  setBoundedCacheEntry,
} from "@/lib/utils/bounded-map-cache";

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

const GENERIC_COMPARE_WORDS = new Set([
  "case","cover","phone","mobile","mobiles","laptop","tv","television","washing","machine","washer","dryer","appliance","tablet","watch","camera","console","headphones","earbuds","speaker","monitor","printer","refrigerator","fridge","freezer","microwave","oven","cooker","stove","air","conditioner","fan","heater","vacuum","blender","kettle","toaster","gaming","smart","original","buy","price","best","for","with","and","the","mini","portable","small",
  "جراب","كفر","غلاف","حافظة","موبايل","هاتف","جوال","تليفون","محمول","تليفونات","هواتف","غساله","غسالة","تلفزيون","تلفاز","لابتوب","لاب","تابلت","ساعة","كاميرا","سماعة","سماعات","شاحن","شاشة","مكيف","بوتجاز","بوتاجاز","فرن","ثلاجه","ثلاجة","مكنسه","مكنسة","صغيرة","محمولة","مصغرة",
]);

const FORM_FACTOR_VARIANT_TERMS = [
  "portable","mini","handheld","compact","travel","toy","pocket","desktop mini","small size",
  "محمولة","محمول","صغيرة","صغير","مصغرة","مصغر","يدوية","للسفر","أطفال","اطفال",
];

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
const MIN_PRICE_RATIO = 0.45;
const MAX_PRICE_RATIO = 2.0;
const MAX_EXTRA_OFFERS = 4;
const MAX_QUERY_TOKENS = 6;

// Appliance intents recognized by the strict relevance rules. These are real
// devices even though `analyzeSearchQueryIntent` classifies them as a generic
// family — comparing "washing machine" must never list capsules, filters or
// shock-absorber feet as the product.
const APPLIANCE_STRICT_KINDS: ReadonlySet<string> = new Set([
  "washing-machine",
  "microwave",
  "refrigerator",
  "air-fryer",
  "cooker",
  "air-conditioner",
  "vacuum",
  "blender",
  "iron",
]);

function isApplianceQuery(query: string): boolean {
  const strict = analyzeStrictIntent(query);
  return Boolean(strict && APPLIANCE_STRICT_KINDS.has(strict.kind));
}

function isCoreDeviceIntent(query: string): boolean {
  if (isApplianceQuery(query)) return true;
  const intent = analyzeSearchQueryIntent(query);
  return !intent.wantsAccessory && (intent.kind === "device" || intent.pinsDeviceFamily);
}

// Consumables, spare parts and bolt-on accessories that name an appliance but
// are not the appliance itself. Only consulted on appliance comparisons.
const APPLIANCE_ACCESSORY_RE =
  /\b(?:capsules?|pods?|tablets?|detergents?|softeners?|descalers?|limescale|cleaners?|sachets?|shock\s+absorbers?|anti[-\s]?vibration|feet|foot\s+pads?|pads?|mats?|dust\s+covers?|lint\s+filters?|filters?|hoses?|brushes?|drain\s+pumps?|water\s+pumps?|belts?|gaskets?|seals?|knobs?|handles?|shelves|racks?|organizers?|baskets?|trays?|drawers?|spare\s+parts?|replacement\s+parts?|stacking\s+kits?|extension\s+kits?)\b/i;

function isAccessoryOrPartTitle(title: string, query: string): boolean {
  const intent = analyzeSearchQueryIntent(query);
  if (intent.wantsAccessory) return false;
  if (isRepairOrPartsListing(title.toLowerCase())) return true;
  if (
    isApplianceQuery(query) &&
    APPLIANCE_ACCESSORY_RE.test(normalizeText(title))
  ) {
    return true;
  }
  return intent.family === "phone" ? hasHandsetAccessoryTerm(title) : hasAccessoryTerm(title);
}

// Extra, compare-only accessory detection. `hasHandsetAccessoryTerm` covers the
// common cases (case/cover/cable/charger/glass/protector…), but marketplace
// titles also smuggle accessories through as "Gaming Controller", "Frosted
// Shield", "Magnetic MagSafe", "Back Sticker", etc. A device comparison must
// never list those as offers, so reject them here as well.
const COMPARE_ACCESSORY_TOKENS =
  /\b(controllers?|gamepads?|gaming|stickers?|shields?|frosted|magsafe|magnetic|magnets?|armou?r|tempered|plating|plated|kishi|nillkin|stylus|sim[ -]?tray|dummy|housing|back[ -]?glass|screen[ -]?(?:protectors?|guards?|films?)|(?:screen|display)\s+protectors?)\b/i;

const ACCESSORY_FOR_DEVICE_RE =
  /\b(?:for|compatible\s+with|fits?)\s+(?:the\s+)?(?:apple\s+|samsung\s+|google\s+)?(?:iphone|ipad|ipod|macbook|galaxy|note|pixel|oneplus|xiaomi|redmi|huawei|honor|oppo|realme|nokia|poco|infinix)\b/i;

const DEVICE_LEAD_RE =
  /^(?:apple|samsung|google|xiaomi|redmi|huawei|honor|oppo|realme|oneplus|nokia|poco|infinix|iphone|ipad|ipod|macbook|galaxy|pixel)\b/i;

function isCompareAccessoryTitle(title: string): boolean {
  const t = normalizeText(title);
  if (!t) return false;
  if (COMPARE_ACCESSORY_TOKENS.test(t)) return true;
  // "… for iPhone __" / "compatible with Galaxy __" is an accessory signal only
  // when the title does not lead with the device brand/model itself.
  if (ACCESSORY_FOR_DEVICE_RE.test(t) && !DEVICE_LEAD_RE.test(t)) return true;
  return false;
}

function compareTokens(text: string): string[] {
  const clean = [
    ...new Set(
      cleanSearchableText(text)
        .split(/\s+/)
        .map((t) => normalizeText(t).trim())
        .filter((t) => t.length > 1),
    ),
  ];
  const specific = clean.filter((t) => !GENERIC_COMPARE_WORDS.has(t));
  // If EVERY token is generic ("washing machine", "smart watch") an empty token
  // list would make `titleHasAllCompareTokens` vacuously true and admit any
  // accessory — fall back to the full cleaned set so at least the product words
  // must be present.
  return specific.length > 0 ? specific : clean;
}

function titleHasAllCompareTokens(title: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = ` ${normalizeText(title)} `;
  return tokens.every((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(hay);
  });
}

function hasFormFactorVariantTerm(title: string): boolean {
  const hay = normalizeText(title);
  return FORM_FACTOR_VARIANT_TERMS.some((term) => hay.includes(normalizeText(term)));
}

function formFactorCompatible(baseName: string, candidateName: string): boolean {
  return hasFormFactorVariantTerm(baseName) === hasFormFactorVariantTerm(candidateName);
}

function priceRatioOk(basePrice: number, candidatePrice: number): boolean {
  if (basePrice <= 0 || candidatePrice <= 0) return false;
  const ratio = candidatePrice / basePrice;
  return ratio >= MIN_PRICE_RATIO && ratio <= MAX_PRICE_RATIO;
}

function conditionKey(title: string): "new" | "used" | "refurbished" {
  const condition = classifyListingCondition(title);
  if (condition === "used") return "used";
  if (condition === "refurbished") return "refurbished";
  return "new";
}

function filterComparableListings(query: string, items: readonly SearchResultItem[]): SearchResultItem[] {
  const core = isCoreDeviceIntent(query);
  const tokens = compareTokens(query);
  return items.filter((item) => {
    if (!item.name || item.price <= 0) return false;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) return false;
    if (core) {
      // Single source of truth for device-intent pools: drops accessories /
      // repair parts, enforces the brand must-contain rule, and applies the
      // currency-aware device price floor (a 400 EGP case is ~$8, never a phone).
      if (
        !passesStrictDeviceGuard(
          item.name,
          item.price,
          query,
          item.currency,
          "USD",
        )
      ) {
        return false;
      }
      if (isCompareAccessoryTitle(item.name)) return false;
      if (isAccessoryOrPartTitle(item.name, query)) return false;
      if (!titleHasAllCompareTokens(item.name, tokens)) return false;
    }
    return true;
  });
}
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

const COMPARE_NOISE_PATTERNS: readonly RegExp[] = [
  /\b(?:official|local|international|global|manufacturer)\s+warranty\b/giu,
  /\b(?:1|2|3|one|two|three)[\s-]*(?:year|yr)\s+warranty\b/giu,
  /\b(?:with|includes?)\s+(?:official\s+)?warranty\b/giu,
  /\b(?:fully\s+)?unlocked\b/giu,
  /\b(?:dual|single)\s+sim\b/giu,
  /\b(?:brand\s+)?new\b/giu,
  /\b(?:sealed|open\s+box|used|refurbished|renewed|pre-?owned)\b/giu,
  /\b(?:free\s+shipping|fast\s+delivery|best\s+price|hot\s+sale|limited\s+offer)\b/giu,
  /\b(?:black|white|silver|gold|titanium|gray|grey|red|blue|green|purple|pink|beige|graphite|midnight|starlight|natural|desert|lavender|navy|space\s+gray)\b/giu,
  /(?:^|[^\p{L}])ضمان(?:\s+(?:محلي|دولي|رسمي|المصنع))?(?=$|[^\p{L}])/gu,
  /(?:^|[^\p{L}])(?:أسود|اسود|أبيض|ابيض|فضي|ذهبي|رمادي|تيتانيوم|أزرق|ازرق|أحمر|احمر|أخضر|اخضر|بنفسجي|وردي|بيج)(?=$|[^\p{L}])/gu,
  /(?:^|[^\p{L}])هيدروليك(?:\s+بالذكاء\s+(?:الاصطناعي|الإصطناعي))?(?=$|[^\p{L}])/gu,
  /(?:^|[^\p{L}])بالذكاء\s+(?:الاصطناعي|الإصطناعي)(?=$|[^\p{L}])/gu,
];

/**
 * Derive the clean brand + core model/capacity query used for cross-store
 * comparison. Seller SKUs, colour names, condition/warranty phrases and
 * marketing tails are removed before the core tokens are extracted.
 */
export function cleanCompareQuery(name: string): string {
  let cleaned = name;
  for (const pattern of COMPARE_NOISE_PATTERNS) {
    cleaned = cleaned.replace(pattern, " ");
  }
  // Retailer SKU suffixes such as "mxwn3zd/a", "hm10ts" or "model: abc1234".
  cleaned = cleaned
    .replace(/\b(?:sku|model|mpn|upc|ean)\s*[:#]?\s*[\p{L}\p{N}-]+/giu, " ")
    .replace(/\b[\p{L}]{2,}\d{2,}[\p{L}]{2,}\b/giu, " ")
    .replace(/\b[\p{L}\p{N}]{3,}\/[\p{L}\p{N}]{2,}\b/giu, " ");

  const core = buildCoreQuery(cleaned);
  const modelKey = buildModelFamilyKey(cleaned) || buildModelKey(cleaned, { includeCapacity: false });
  const modelQuery = modelKey ? modelKey.replace(/-/g, " ") : "";
  const fingerprint = buildFingerprintQuery(cleaned);
  return modelQuery || core || fingerprint || name.trim();
}

const COMPARE_CORE_TYPE_QUERY: Readonly<Record<string, string>> = {
  "washing-machine": "washing machine",
  dryer: "dryer",
  dishwasher: "dishwasher",
  refrigerator: "refrigerator",
  freezer: "freezer",
  "air-conditioner": "air conditioner",
  microwave: "microwave",
  oven: "oven",
  "air-fryer": "air fryer",
  vacuum: "vacuum cleaner",
  blender: "blender",
  kettle: "kettle",
  toaster: "toaster",
  fan: "fan",
  heater: "heater",
  "water-heater": "water heater",
  tv: "television",
  monitor: "monitor",
  phone: "smartphone",
  tablet: "tablet",
  laptop: "laptop",
  headphones: "headphones",
  smartwatch: "smartwatch",
  camera: "camera",
  console: "console",
  printer: "printer",
};

function buildTierTwoCompareQuery(
  fingerprint: ReturnType<typeof extractProductFingerprint>,
): string {
  const parts: string[] = [];
  if (fingerprint.brand) parts.push(fingerprint.brand);
  if (fingerprint.coreType) {
    parts.push(COMPARE_CORE_TYPE_QUERY[fingerprint.coreType] ?? fingerprint.coreType.replace(/-/g, " "));
  }
  return parts.filter(Boolean).join(" ").trim();
}

// Display-only store names for the comparison surface. The canonical provider
// identity stays "AliExpress" everywhere else; here we make clear the offer is
// the international (USD-priced) storefront being compared against local ones.
const COMPARE_STORE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  aliexpress: "AliExpress (International)",
};

function compareStoreDisplayName(slug: string, fallback: string): string {
  return COMPARE_STORE_DISPLAY_NAMES[slug.trim().toLowerCase()] ?? fallback;
}

function offerFromSearchItem(item: SearchResultItem, baseProductId: string): CompareOffer {
  const storeSlug = item.storeSlug || "partner";
  const store = buildStore(storeSlug, item.store);
  store.name = compareStoreDisplayName(storeSlug, store.name || item.store);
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
  query: string = baseName,
): ScoredCandidate | null {
  if (!candidate.name) return null;
  if (knownOfferIds.has(`${candidate.storeSlug}-${candidate.id}`)) return null;
  const storeSlug = candidate.storeSlug || "partner";
  if (knownStores.has(storeSlug)) return null;
  if (candidate.price <= 0 || !candidate.inStock) return null;
  if (!isValidProductDestinationUrl(candidate.affiliateUrl)) return null;
  if (isCoreDeviceIntent(query) && isAccessoryOrPartTitle(candidate.name, query)) return null;

  const ratio = candidate.price / basePrice;
  if (!priceRatioOk(basePrice, candidate.price)) return null;
  if (!formFactorCompatible(baseName, candidate.name)) return null;

  const fingerprint = matchProductFingerprint(
    extractProductFingerprint(baseName),
    extractProductFingerprint(candidate.name),
  );
  if (fingerprint.conflict) return null;

  const legacyScore = titleSimilarity(baseName, candidate.name);
  const legacyQualifies =
    sharedCoreTokens(baseName, candidate.name) >= 1 &&
    legacyScore >= MIN_TITLE_SIMILARITY;

  const baseKey = buildModelKey(baseName) || buildModelKey(query);
  const candKey = buildModelKey(candidate.name);
  const keyScore = modelKeySimilarity(baseKey, candKey);
  const sameModelKey = Boolean(baseKey && candKey && baseKey === candKey);
  const fuzzyModelKey = Boolean(baseKey && candKey && keyScore >= 0.75);

  if (fingerprint.tier === 0 && !legacyQualifies && !sameModelKey && !fuzzyModelKey) return null;

  const score = sameModelKey
    ? 1
    : fuzzyModelKey
      ? Math.max(0.75, keyScore)
      : fingerprint.tier === 1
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
  query: string = baseName,
): CompareOffer[] {
  const bestPerStore = new Map<string, ScoredCandidate>();
  for (const candidate of candidates) {
    const scored = scoreCompareCandidate(
      baseName,
      basePrice,
      candidate,
      knownStores,
      knownOfferIds,
      query,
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

const ENRICH_TTL_MS = MEMORY_CACHE_TTL_MS;
const ENRICH_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;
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
  const cached = readBoundedCacheEntry(enrichCache, key);
  if (cached) return cached.result;

  const enriched = await enrichCompareResultUncached(result);
  setBoundedCacheEntry(
    enrichCache,
    key,
    {
      result: enriched,
      expiresAt: Date.now() + ENRICH_TTL_MS,
    },
    ENRICH_CACHE_MAX_ENTRIES,
  );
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

  // The base offer may be EGP while live candidates (AliExpress / eBay) are USD.
  // Convert them to the base offer's currency so the price-band and savings
  // math never compares raw digits across currencies. Unknown/unsupported
  // currencies are left untouched rather than being mislabeled.
  const baseCurrency: CurrencyCode = isSupportedCurrency(baseOffer.currency)
    ? baseOffer.currency
    : DISPLAY_CURRENCY;
  candidates = toDisplayCurrency(candidates, baseCurrency);

  const extras = selectCompareExtras(
    baseName,
    basePrice,
    candidates,
    knownStores,
    knownIds,
    result.product.id,
    baseName,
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
    providerCount: new Set(offers.map((o) => o.provider ?? o.store?.slug ?? o.storeId)).size,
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

type CompareDbRow = {
  id?: string | number | null;
  product_id?: string | null;
  product_name?: string | null;
  product_slug?: string | null;
  image_url?: string | null;
  lowest_price?: number | string | null;
  original_price?: number | string | null;
  store_name?: string | null;
  provider?: string | null;
  affiliate_url?: string | null;
  external_url?: string | null;
  country_code?: string | null;
  currency?: string | null;
};

function compareRowToItem(row: CompareDbRow): SearchResultItem | null {
  const name = String(row.product_name ?? "").trim();
  const storeSlug = String(row.provider ?? "").trim().toLowerCase();
  const store = compareStoreDisplayName(
    storeSlug,
    String(row.store_name ?? storeSlug).trim(),
  );
  const imageUrl = String(row.image_url ?? "").trim();
  const affiliateUrl = String(row.affiliate_url ?? row.external_url ?? "").trim();
  const price = Number(row.lowest_price ?? 0);
  if (!name || !storeSlug || !imageUrl || !affiliateUrl || !Number.isFinite(price) || price <= 0) return null;
  const originalPriceRaw = Number(row.original_price ?? 0);
  const originalPrice = Number.isFinite(originalPriceRaw) && originalPriceRaw > price ? originalPriceRaw : price;
  const productId = String(row.product_id ?? row.id ?? `${storeSlug}-${name}`).trim();
  return {
    id: `${storeSlug}-${productId}`,
    name,
    imageSrc: imageUrl,
    emoji: "🛍️",
    price,
    originalPrice,
    discount: originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0,
    store,
    storeSlug,
    rating: 0,
    reviewCount: 0,
    inStock: true,
    category: "general",
    currency: String(row.currency ?? "USD").toUpperCase(),
    countryCode: row.country_code ? String(row.country_code).toUpperCase() : undefined,
    affiliateUrl,
    productCard: {
      id: `${storeSlug}-${productId}`,
      title: name,
      price,
      currency: String(row.currency ?? "USD").toUpperCase(),
      image_url: imageUrl,
      product_url: affiliateUrl,
      store_name: store,
      store_badge: store.slice(0, 2).toUpperCase(),
      provider: storeSlug,
    },
  };
}

async function fetchCompareRows(orFilter: string, limit: number): Promise<SearchResultItem[]> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return [];

  const req = (supabase as any)
    .from("lowest_prices_today")
    .select("id, product_id, product_name, product_slug, image_url, lowest_price, original_price, store_name, provider, affiliate_url, external_url, country_code, currency")
    .or(orFilter)
    .like("image_url", "https://%")
    .gt("lowest_price", 0)
    .limit(limit);

  const { data, error } = await req;
  if (error || !Array.isArray(data)) return [];

  const out: SearchResultItem[] = [];
  for (const row of data as CompareDbRow[]) {
    const item = compareRowToItem(row);
    if (!item) continue;
    out.push(item);
  }
  return out;
}

// Providers whose own catalog slices are merged into the comparison pool. Each
// is read independently so a store the generic candidate window happens to
// order past (AliExpress USD offers, for example) still contributes its genuine
// matching listings to the same cross-store comparison.
const COMPARE_SLICE_PROVIDERS: readonly string[] = [
  "aliexpress",
  "ebay",
  "amazon",
  "amazon-eg",
  "noon",
  "btech",
  "carrefour",
  "raneen",
  "jumia",
  "admitad",
  "temu",
];

async function loadPerStoreCompareSlices(
  query: string,
  perStoreLimit = 12,
  timeoutMs = 3_500,
): Promise<SearchResultItem[]> {
  try {
    const catalog = await import("@/lib/integration/database-catalog");
    const slices = await catalog.getPerStoreSearchSlicesFromDatabase(
      query,
      COMPARE_SLICE_PROVIDERS,
      perStoreLimit,
      timeoutMs,
    );
    const out: SearchResultItem[] = [];
    for (const items of slices.values()) out.push(...items);
    return out;
  } catch {
    return [];
  }
}

function withCompareTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

async function loadCompareRowsFromDatabase(
  query: string,
  limit: number,
  options: { includeSlices?: boolean; timeoutMs?: number } = {},
): Promise<SearchResultItem[]> {
  const tokens = compareTokens(query);
  const tokenFilter = buildStrictAllTokenFilter(query);
  if (!tokenFilter) return [];

  // Two complementary filters, merged:
  //  1. every query token must appear in the title (broad recall), and
  //  2. the normalized `model_key` exactly matches the query's model family
  //     (or its storage variants). The DB column spans all stores, so this is
  //     what recovers genuine cross-store offers that a title-only scan buried
  //     past the row cap.
  const family = buildModelFamilyKey(query);
  const exact = buildModelKey(query);
  const modelFilter = family
    ? `or(model_key.eq.${exact || family},model_key.like.${family}-*)`
    : "";
  const combined = modelFilter ? `${tokenFilter},${modelFilter}` : tokenFilter;

  const fast = options.timeoutMs !== undefined;
  const fetchLimit = fast
    ? Math.min(400, Math.max(limit, 120))
    : Math.min(1000, Math.max(limit, 400));
  const primaryPromise = fetchCompareRows(combined, fetchLimit).then(
    async (rows) => {
      if (rows.length === 0 && modelFilter) {
        // The nested OR is unusual across PostgREST versions; fall back to the
        // token-only filter rather than returning an empty comparison.
        return fetchCompareRows(tokenFilter, fetchLimit);
      }
      return rows;
    },
  );
  const primaryRows = fast
    ? await withCompareTimeout(primaryPromise, options.timeoutMs!, [])
    : await primaryPromise;
  const sliceRows =
    options.includeSlices === false
      ? []
      : await loadPerStoreCompareSlices(query);
  const rows = [...primaryRows, ...sliceRows];

  const seen = new Set<string>();
  const out: SearchResultItem[] = [];
  for (const item of rows) {
    if (tokens.length > 0 && !titleHasAllCompareTokens(item.name, tokens)) continue;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) continue;
    const key = `${item.storeSlug}|${normalizeText(item.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function collectMatchingListingsAcrossStores(
  query: string,
  limit = 60,
  options: { includeSlices?: boolean; timeoutMs?: number } = {},
): Promise<SearchResultItem[]> {
  const targetFingerprint = extractProductFingerprint(query);
  const hasFingerprintIdentity = Boolean(
    targetFingerprint.brand || targetFingerprint.model || targetFingerprint.coreType,
  );
  const tokens = compareTokens(query);
  const source = await loadCompareRowsFromDatabase(query, limit, options).catch(
    () => [] as SearchResultItem[],
  );

  const seen = new Set<string>();
  const matched: SearchResultItem[] = [];
  const rank = new Map<string, number>();
  for (const item of filterComparableListings(query, source)) {
    if (!item.name || item.price <= 0) continue;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) continue;
    if (!titleHasAllCompareTokens(item.name, tokens)) continue;
    const itemKey = `${item.storeSlug || item.store}|${normalizeText(item.name)}`;
    if (seen.has(itemKey)) continue;

    if (hasFingerprintIdentity) {
      const fingerprint = matchProductFingerprint(
        targetFingerprint,
        extractProductFingerprint(item.name),
      );
      if (fingerprint.tier === 0) continue;
      rank.set(itemKey, (fingerprint.tier === 1 ? 1_000_000 : 500_000) + fingerprint.score);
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
      (rank.get(`${b.storeSlug || b.store}|${normalizeText(b.name)}`) ?? 0) -
        (rank.get(`${a.storeSlug || a.store}|${normalizeText(a.name)}`) ?? 0) ||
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
  // In-stock offers lead; out-of-stock listings are kept (still real offers)
  // but never become the "lowest price" or the representative storefront.
  const sorted = [...offers].sort(
    (a, b) => Number(b.inStock) - Number(a.inStock) || a.price - b.price,
  );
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

const COMPARE_QUERY_CACHE_TTL_MS = MEMORY_CACHE_TTL_MS;
const COMPARE_QUERY_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;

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

function storeKeyOf(item: SearchResultItem): string {
  return (item.storeSlug || item.store || "").trim().toLowerCase();
}

/**
 * Lowest-priced listing per store. When the target names a storage capacity,
 * exact-capacity listings win; if that leaves fewer than two stores, fall back
 * to the broader model family so the same phone at another capacity still
 * compares side by side instead of collapsing to a single store.
 */
function pickBestPerStore(
  items: readonly SearchResultItem[],
  exactModelKey: string | null,
): Map<string, SearchResultItem> {
  const pick = (requireExact: boolean): Map<string, SearchResultItem> => {
    const best = new Map<string, SearchResultItem>();
    for (const item of items) {
      if (requireExact && exactModelKey && buildModelKey(item.name) !== exactModelKey) {
        continue;
      }
      const store = storeKeyOf(item);
      if (!store) continue;
      const existing = best.get(store);
      if (
        !existing ||
        Number(item.inStock) > Number(existing.inStock) ||
        (item.inStock === existing.inStock && item.price < existing.price)
      ) {
        best.set(store, item);
      }
    }
    return best;
  };

  const exact = pick(Boolean(exactModelKey));
  if (exactModelKey && exact.size < 2) {
    const family = pick(false);
    if (family.size > exact.size) return family;
  }
  return exact;
}

function selectRepresentative(
  pool: readonly SearchResultItem[],
  query: string,
): SearchResultItem {
  let best = pool[0]!;
  let bestScore = -1;
  for (const item of pool) {
    const score = smartMatchScore(query, item.name);
    if (
      score > bestScore ||
      (score === bestScore &&
        (Number(item.inStock) > Number(best.inStock) ||
          (item.inStock === best.inStock && item.price < best.price)))
    ) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/**
 * Focused cross-store comparison for one searched product title/model.
 *
 * Algorithm:
 *  1. Load matching rows from the DB catalog (strict all-token + device guard).
 *  2. If fewer than two real stores are present, fan out to the live provider
 *     adapters (3.5s per-provider timeout) and merge their genuine listings.
 *  3. Group by model FAMILY + currency + condition. Grouping by currency is
 *     essential: raw EGP digits must never be compared against USD digits.
 *  4. When the query names a storage capacity, prefer exact-capacity offers and
 *     fall back to the family so one store never hides the comparison.
 *  5. Rank all non-empty clusters by store count desc, then lowest price asc.
 */
async function fetchSeedCompareItem(productId: string): Promise<SearchResultItem | null> {
  const supabase = createSupabaseAnonClient();
  if (!supabase || !productId) return null;
  const id = productId.trim();
  if (!id) return null;
  const select = "id, product_id, product_name, product_slug, image_url, lowest_price, original_price, store_name, provider, affiliate_url, external_url, country_code, currency, model_key";
  const run = async (column: "product_id" | "id") => {
    const { data } = await (supabase as any)
      .from("lowest_prices_today")
      .select(select)
      .eq(column, id)
      .gt("lowest_price", 0)
      .limit(1)
      .maybeSingle();
    return (data as CompareDbRow | null) ?? null;
  };
  const row = (await run("product_id")) ?? (await run("id"));
  return row ? compareRowToItem(row) : null;
}

export async function compareProductsForQuery(
  query: string,
  maxGroups = 6,
  options: { fast?: boolean; productId?: string } = {},
): Promise<CompareProductResult[]> {
  const target = query.trim();
  const productId = (options.productId ?? "").trim();
  if (!target && !productId) return [];
  const fast = options.fast === true;

  const cacheKey = `${target.toLowerCase()}|${productId.toLowerCase()}|${maxGroups}|${fast ? "fast" : "full"}`;
  const cached = readCompareQueryCache(cacheKey);
  if (cached) return cached;

  const seed = productId ? await fetchSeedCompareItem(productId).catch(() => null) : null;
  const effectiveTarget = target || seed?.name || "";
  if (!effectiveTarget) return [];

  // Arabic/Franco-Arab queries must reach the store catalogs in the language
  // those catalogs actually use. `searchQuery` is the clean English phrase;
  // `target` (the shopper's original wording) still drives ranking/fallback.
  const translated = await translateSearchQuery(effectiveTarget).catch(() => null);
  const translatedQuery =
    translated?.searchQuery || translated?.translatedQuery || effectiveTarget;
  const searchQuery = cleanCompareQuery(seed?.name || translatedQuery) || cleanCompareQuery(translatedQuery) || translatedQuery;
  const primaryCandidates = await collectMatchingListingsAcrossStores(
    searchQuery,
    fast ? 30 : 60,
    fast
      ? { includeSlices: false, timeoutMs: 1_200 }
      : {},
  );
  const targetFingerprint = extractProductFingerprint(searchQuery);
  const fallbackQuery = buildTierTwoCompareQuery(targetFingerprint);

  const tokens = compareTokens(searchQuery);
  const targetFamilyKey = buildModelFamilyKey(searchQuery) || (seed ? buildModelFamilyKey(seed.name) : null);
  const targetExactKey = buildModelKey(searchQuery) || (seed ? buildModelKey(seed.name) : null);
  const targetHasStorage = Boolean(
    targetFamilyKey && targetExactKey && targetExactKey !== targetFamilyKey,
  );
  const useFingerprintGroups = Boolean(
    targetFingerprint.brand || targetFingerprint.model || targetFingerprint.coreType,
  );
  const targetPinsModelKey = Boolean(targetFingerprint.model);
  const seedFamilyKey = seed ? buildModelFamilyKey(seed.name) : null;
  const flexibleTokens = tokens.filter((t) => t.length >= 3).slice(0, 6);
  const minTokenHits = flexibleTokens.length <= 2 ? flexibleTokens.length : Math.max(2, Math.ceil(flexibleTokens.length * 0.6));

  let candidates = primaryCandidates;
  let fallbackTokens: string[] = [];
  if (seed) {
    const exists = candidates.some((c) => c.id === seed.id || (normalizeText(c.name) === normalizeText(seed.name) && storeKeyOf(c) === storeKeyOf(seed)));
    if (!exists) candidates = [seed, ...candidates];
  }

  const isSeedItem = (item: SearchResultItem): boolean =>
    Boolean(seed && (item.id === seed.id || (normalizeText(item.name) === normalizeText(seed.name) && storeKeyOf(item) === storeKeyOf(seed))));

  const acceptsTokens = (item: SearchResultItem): boolean => {
    if (isSeedItem(item)) return true;
    if (titleHasAllCompareTokens(item.name, tokens)) return true;
    if (fallbackTokens.length > 0 && titleHasAllCompareTokens(item.name, fallbackTokens)) return true;
    if (seed) {
      const title = normalizeText(item.name);
      const hits = flexibleTokens.filter((t) => title.includes(t)).length;
      if (hits >= minTokenHits) return true;
    }
    return false;
  };

  const qualifyItem = (item: SearchResultItem): boolean => {
    if (!item.name || item.price <= 0) return false;
    if (!isValidProductDestinationUrl(item.affiliateUrl)) return false;
    const itemFamily = buildModelFamilyKey(item.name);
    const sameSeedFamily = Boolean(seedFamilyKey && itemFamily && itemFamily === seedFamilyKey);
    const seedMatch = isSeedItem(item);
    if (!seedMatch && !sameSeedFamily && !acceptsTokens(item)) return false;
    if (isCoreDeviceIntent(searchQuery)) {
      if (!seedMatch && !sameSeedFamily && !passesStrictDeviceGuard(item.name, item.price, searchQuery, item.currency, "USD")) {
        return false;
      }
      if (isCompareAccessoryTitle(item.name)) return false;
      if (isAccessoryOrPartTitle(item.name, searchQuery)) return false;
    }
    const family = itemFamily;
    if (targetFamilyKey && (targetPinsModelKey || Boolean(seedFamilyKey))) {
      if (!seedMatch && family !== targetFamilyKey && !sameSeedFamily) return false;
    } else if (useFingerprintGroups) {
      if (!seedMatch && matchProductFingerprint(targetFingerprint, extractProductFingerprint(item.name)).tier === 0 && !sameSeedFamily) {
        return false;
      }
    }
    return true;
  };

  const distinctQualifiedStores = (items: readonly SearchResultItem[]): number =>
    new Set(items.filter(qualifyItem).map(storeKeyOf).filter(Boolean)).size;

  if (
    !fast &&
    distinctQualifiedStores(candidates) < 3 &&
    fallbackQuery &&
    fallbackQuery !== searchQuery
  ) {
    const fallbackCandidates = await collectMatchingListingsAcrossStores(fallbackQuery, 60);
    const merged = new Map<string, SearchResultItem>();
    for (const item of [...primaryCandidates, ...fallbackCandidates]) {
      const key = `${storeKeyOf(item)}|${normalizeText(item.name)}`;
      if (!merged.has(key)) merged.set(key, item);
    }
    candidates = [...merged.values()];
    fallbackTokens = compareTokens(fallbackQuery);
  }

  // Top up from live provider adapters only when the local catalog cannot even
  // offer a genuine multi-store comparison. Qualification above already strips
  // accessories and cross-model noise, so this triggers on *real* store count.
  // The fan-out is fully parallel and per-provider timeout-bounded.
  if (
    !fast &&
    !shouldSkipLiveFetch() &&
    distinctQualifiedStores(candidates) < LIVE_MULTI_STORE_MIN_STORES
  ) {
    try {
      const live = await fetchLiveMultiStoreFallback(searchQuery, {
        originalQuery: target,
        forceLive: true,
        accept: qualifyItem,
      });
      if (live.items.length > 0) {
        const merged = new Map<string, SearchResultItem>();
        for (const item of [...candidates, ...live.items]) {
          const key = `${storeKeyOf(item)}|${normalizeText(item.name)}`;
          if (!merged.has(key)) merged.set(key, item);
        }
        candidates = [...merged.values()];
      }
    } catch {
      /* live top-up is strictly best-effort; never break the comparison */
    }
  }

  // Normalise supported currencies to the display currency BEFORE bucketing so
  // a USD AliExpress offer can sit beside the same product on an EGP storefront.
  // Without this, currency-partitioned buckets kept them apart forever and
  // AliExpress never appeared in a comparison. Unsupported currencies (e.g.
  // UAH) are returned untouched and stay in their own bucket — never mislabeled.
  const displayCandidates = toDisplayCurrency(candidates, DISPLAY_CURRENCY);

  // A bucket = one model family in ONE currency and ONE condition. Mixing any
  // of those produces meaningless "savings" (e.g. 400 EGP shown as $400).
  const buckets = new Map<string, SearchResultItem[]>();
  for (const item of displayCandidates) {
    if (!qualifyItem(item)) continue;
    const family = buildModelFamilyKey(item.name);
    const currency = (item.currency || "USD").toUpperCase();
    const key = `${family || "family"}|${currency}|${conditionKey(item.name)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(item);
    else buckets.set(key, [item]);
  }

  const scoredResults: { result: CompareProductResult; score: number; key: string }[] = [];
  for (const [key, bucket] of buckets.entries()) {
    const bestPerStore = pickBestPerStore(bucket, targetHasStorage ? targetExactKey : null);
    const pool = [...bestPerStore.values()];
    if (pool.length === 0) continue;

    const prices = pool.map((item) => item.price).sort((a, b) => a - b);
    const medianPrice = prices[Math.floor(prices.length / 2)] ?? pool[0]!.price;
    const stablePool = pool
      .filter((item) => priceRatioOk(medianPrice, item.price))
      .filter((item) => formFactorCompatible(pool[0]!.name, item.name));
    const finalPool = stablePool.length > 0 ? stablePool : pool;

    const representative = selectRepresentative(finalPool, searchQuery);
    const offers = finalPool
      .map((item) => offerFromSearchItem(item, representative.id))
      .sort((a, b) => a.price - b.price);
    const detailQuery = buildFingerprintQuery(representative.name) || representative.name;
    const fp = matchProductFingerprint(
      targetFingerprint,
      extractProductFingerprint(representative.name),
    );
    const score =
      (fp.tier === 1 ? 1_000_000 : fp.tier === 2 ? 500_000 : 0) +
      smartMatchScore(searchQuery, representative.name);

    scoredResults.push({
      key,
      score,
      result: summarizeCompareGroup(
        productFromSearchItem(representative),
        offers,
        `/compare?q=${encodeURIComponent(detailQuery)}`,
      ),
    });
  }

  const ranked = scoredResults.sort(
    (a, b) =>
      b.result.providerCount - a.result.providerCount ||
      a.result.lowestPrice - b.result.lowestPrice ||
      b.score - a.score,
  );

  // Fair provider coverage: a provider that genuinely carries at least a few
  // qualified products for the query must not be invisible just because every
  // one of its models happens to be exclusive (a single-store bucket). Rank by
  // provider count first, then guarantee at least one bucket per carried
  // provider by replacing the lowest-ranked non-coverage buckets. This mirrors
  // the marketplace-balance rule and keeps no provider hardcoded.
  const maxResults = Math.max(1, maxGroups);
  const selected = ranked.slice(0, maxResults);
  const providerOf = (item: SearchResultItem): string =>
    (item.storeSlug || item.store || "").toLowerCase();
  const carriedCounts = new Map<string, number>();
  for (const item of displayCandidates) {
    if (!qualifyItem(item)) continue;
    const provider = providerOf(item);
    if (!provider) continue;
    carriedCounts.set(provider, (carriedCounts.get(provider) ?? 0) + 1);
  }
  const selectedProviders = new Set<string>();
  for (const entry of selected) {
    for (const offer of entry.result.offers) {
      const provider = (offer.provider ?? "").toLowerCase();
      if (provider) selectedProviders.add(provider);
    }
  }
  const coverage: typeof selected = [];
  for (const [provider, count] of carriedCounts) {
    if (selectedProviders.has(provider) || count < 3) continue;
    const best = ranked.find((entry) =>
      entry.result.offers.some((offer) => (offer.provider ?? "").toLowerCase() === provider),
    );
    if (best && !selected.includes(best)) coverage.push(best);
  }
  const coverageSet = new Set(coverage);
  while (selected.length + coverage.length > maxResults && selected.length > 0) {
    let dropIndex = -1;
    for (let i = selected.length - 1; i >= 0; i -= 1) {
      if (!coverageSet.has(selected[i]!)) {
        dropIndex = i;
        break;
      }
    }
    if (dropIndex === -1) break;
    selected.splice(dropIndex, 1);
  }
  for (const entry of coverage) {
    if (selected.length < maxResults) selected.push(entry);
  }

  const results = selected.map((entry) => entry.result);
  // The fast path is a first-paint approximation; caching it would starve the
  // background full comparison (which checks this cache first) of the chance to
  // store the richer, multi-store result.
  if (!fast) writeCompareQueryCache(cacheKey, results);
  return results;
}
