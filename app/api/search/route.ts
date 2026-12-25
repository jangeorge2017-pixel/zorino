import { after, NextRequest, NextResponse } from "next/server";
import {
  logMemoryUsage,
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
  shouldSkipLiveFetch,
} from "@/lib/memory-guard";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import { enqueueBackgroundTask } from "@/lib/utils/background-tasks";
import { fetchLiveMultiStoreFallback, LIVE_MULTI_STORE_MIN_STORES } from "@/lib/search/live-store-fallback";
import type { CurrencyCode } from "@/lib/international/config";
import { isSupportedCountry, type CountryCode } from "@/lib/international/config";
import { detectCountryFromHeaders, resolveCurrencyForRequest } from "@/lib/international/detect";
import { SEARCH_API_ROUND_ROBIN_MAX_PER_STORE, SEARCH_ENGINE_DEFAULTS, interleaveByStoreRoundRobin, toProductCard } from "@/lib/search/types";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { translateSearchQuery } from "@/lib/search/query-translation";
import { filterProductsForCategory, getCategorySearchKeyword } from "@/lib/data/category-keywords";
import { analyzeSearchQueryIntent } from "@/lib/search/query-intent";
import { hasAccessoryTerm, hasHandsetAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { isRepairOrPartsListing } from "@/lib/search/relevance";
import { cleanSearchableText, normalizeText } from "@/lib/search/text-normalization";
import { combinedSearchTokens } from "@/lib/integration/word-match-filter";

export const maxDuration = 30;

const MAX_QUERY_LENGTH = 120;
const SEARCH_API_CACHE_TTL_MS = MEMORY_CACHE_TTL_MS;
const SEARCH_API_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;
const SEARCH_DB_TIMEOUT_MS = 1_500;
const LIVE_FALLBACK_TIMEOUT_MS = 1_800;
const SEARCH_DB_ROW_LIMIT = 160;
const SEARCH_LIVE_FALLBACK_MIN_STORES = LIVE_MULTI_STORE_MIN_STORES;
const SEARCH_ROW_SELECT =
  "id,product_name,product_name_normalized,lowest_price,original_price,store_name,provider,image_url,affiliate_url,external_url,category,currency,country_code";

type SearchApiCacheEntry = { body: unknown; expiresAt: number };
const searchApiCache = new Map<string, SearchApiCacheEntry>();

function readSearchApiCache(key: string): unknown | null {
  const cached = searchApiCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    searchApiCache.delete(key);
    return null;
  }
  searchApiCache.delete(key);
  searchApiCache.set(key, cached);
  return cached.body;
}

function writeSearchApiCache(key: string, body: unknown): void {
  const total = (body as { total?: number } | null)?.total ?? 0;
  const products = (body as { products?: unknown[] } | null)?.products;
  if (total <= 0 || !Array.isArray(products) || products.length === 0) return;
  searchApiCache.delete(key);
  searchApiCache.set(key, { body, expiresAt: Date.now() + SEARCH_API_CACHE_TTL_MS });
  while (searchApiCache.size > SEARCH_API_CACHE_MAX_ENTRIES) {
    const oldest = searchApiCache.keys().next().value;
    if (oldest === undefined) break;
    searchApiCache.delete(oldest);
  }
}

function searchJson(body: unknown): NextResponse {
  const response = NextResponse.json(body);
  response.headers.set(
    "Cache-Control",
    "public, s-maxage=300, stale-while-revalidate=600",
  );
  response.headers.set(
    "Vary",
    "Cookie, x-vercel-ip-country, cf-ipcountry, x-country-code, cloudfront-viewer-country, accept-language",
  );
  return response;
}

function withTimeout<T>(promise: PromiseLike<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

const GENERIC_QUERY_WORDS = new Set([
  "case","cover","phone","mobile","mobiles","laptop","tv","television","washing","machine","washer","dryer","appliance","tablet","watch","camera","console","headphones","earbuds","speaker","monitor","printer","refrigerator","fridge","freezer","microwave","oven","cooker","stove","air","conditioner","fan","heater","vacuum","blender","kettle","toaster","gaming","smart","original","new","buy","price","best","for","with","and","the","a","an","mini","portable","small",
  "جراب","كفر","غلاف","حافظة","موبايل","هاتف","جوال","تليفون","محمول","تليفونات","هواتف","غساله","غسالة","تلفزيون","تلفاز","لابتوب","لاب","تابلت","ساعة","كاميرا","سماعة","سماعات","شاحن","شاشة","مكيف","بوتجاز","بوتاجاز","فرن","ثلاجه","ثلاجة","مكنسه","مكنسة","صغيرة","محمولة","مصغرة",
]);

type SearchRow = {
  id?: string | number;
  product_name?: string | null;
  product_name_normalized?: string | null;
  lowest_price?: number | string | null;
  original_price?: number | string | null;
  store_name?: string | null;
  provider?: string | null;
  image_url?: string | null;
  affiliate_url?: string | null;
  external_url?: string | null;
  category?: string | null;
  currency?: string | null;
  country_code?: string | null;
};

function asPositiveNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function rowToSearchProduct(row: SearchRow, currencyCode: CurrencyCode) {
  const name = String(row.product_name ?? "").trim();
  const price = asPositiveNumber(row.lowest_price);
  const originalPrice = asPositiveNumber(row.original_price) ?? price ?? 0;
  const imageUrl = String(row.image_url ?? "").trim();
  const productUrl = String(row.affiliate_url ?? row.external_url ?? "").trim();
  const store = String(row.store_name ?? row.provider ?? "Store").trim() || "Store";
  const provider = String(row.provider ?? store).trim().toLowerCase();
  if (!name || !price || !imageUrl || !productUrl) return null;
  if (!isUsableRemoteProductImageUrl(imageUrl)) return null;
  if (!/^https?:\/\//i.test(productUrl)) return null;
  const discount = originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0;
  const card = toProductCard({
    providerId: provider as never,
    externalId: String(row.id ?? `${provider}-${name}`),
    title: name,
    imageUrl,
    price,
    currency: String(row.currency ?? currencyCode),
    productUrl,
    affiliateUrl: productUrl,
    storeName: store,
  });
  if (!card) return null;
  return {
    ...card,
    name: card.title,
    title: card.title,
    imageSrc: card.image_url,
    original_price: originalPrice,
    originalPrice,
    discount,
    currency: card.currency || currencyCode,
    country_code: row.country_code ? String(row.country_code).toUpperCase() : undefined,
    store,
    store_slug: provider,
    storeSlug: provider,
    category: String(row.category ?? "general"),
    rating: 0,
    review_count: 0,
    in_stock: true,
    affiliate_url: card.product_url,
  };
}

function strictQueryTokens(query: string): string[] {
  const tokens = cleanSearchableText(query)
    .split(/\s+/)
    .map((t) => normalizeText(t).trim())
    .filter((t) => t.length > 1 && !GENERIC_QUERY_WORDS.has(t));
  return [...new Set(tokens)];
}

function titleMatchesStrictTokens(title: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = ` ${normalizeText(title)} `;
  return tokens.every((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(hay);
  });
}

function shouldExcludeAccessory(title: string, query: string): boolean {
  const intent = analyzeSearchQueryIntent(query);
  if (intent.wantsAccessory) return false;
  if (isRepairOrPartsListing(title.toLowerCase())) return true;
  return intent.family === "phone" ? hasHandsetAccessoryTerm(title) : hasAccessoryTerm(title);
}

const MODIFIER_PENALTY_TERMS = [
  "case","cover","charger","cable","protector","screen protector","holder","stand",
  "mount","adapter","earbuds case","strap","band","skin","shell","wallet","pouch",
  "box","boxes","set","sets","sticker","stickers","decal","organizer","container","tray","mat","liner","replacement","spare","part","parts","accessory","accessories","remote","bag","toy",
  "\u0639\u0644\u0628\u0629","\u0635\u0646\u062F\u0648\u0642","\u0637\u0642\u0645","\u063A\u0637\u0627\u0621","\u062C\u0631\u0627\u0628","\u062D\u0627\u0641\u0638\u0629","\u062D\u0627\u0645\u0644","\u0642\u0637\u0639\u0629 \u063A\u064A\u0627\u0631"
];
const SMALL_APPLIANCE_CONFLICT_TERMS = [
  "blender","mixer","juicer","kettle","iron","microwave","toaster","grinder",
  "food processor","vacuum","fan","heater",
  "\u062e\u0644\u0627\u0637","\u0628\u0644\u0646\u062f\u0631","\u0639\u0635\u0627\u0631\u0629","\u0645\u064a\u0643\u0633\u0631",
  "\u0645\u0643\u0648\u0627\u0629","\u0645\u0643\u0646\u0633\u0629","\u0645\u0643\u0646\u0633\u0647","\u0645\u064a\u0643\u0631\u0648\u0648\u064a\u0641",
  "\u0645\u062d\u0645\u0635\u0629","\u063a\u0644\u0627\u064a\u0629",
];
const CROSS_APPLIANCE_CONFLICTS: Array<{ q: string[]; bad: string[] }> = [
  {
    q: ["refrigerator", "fridge", "\u062b\u0644\u0627\u062c\u0629", "\u062b\u0644\u0627\u062c\u0647", "\u0628\u0631\u0627\u062f\u0629"],
    bad: [...SMALL_APPLIANCE_CONFLICT_TERMS, "washing machine", "washer", "\u063a\u0633\u0627\u0644\u0629", "\u063a\u0633\u0627\u0644\u0647", "gas stove", "cooker", "\u0628\u0648\u062a\u0627\u062c\u0627\u0632"],
  },
  {
    q: ["washing machine", "washer", "laundry", "\u063a\u0633\u0627\u0644\u0629", "\u063a\u0633\u0627\u0644\u0647", "\u063a\u0633\u064a\u0644"],
    bad: [...SMALL_APPLIANCE_CONFLICT_TERMS, "refrigerator", "fridge", "\u062b\u0644\u0627\u062c\u0629", "\u062b\u0644\u0627\u062c\u0647", "gas stove", "cooker", "\u0628\u0648\u062a\u0627\u062c\u0627\u0632"],
  },
  {
    q: ["gas stove", "stove", "cooker", "oven", "range", "\u0628\u0648\u062a\u0627\u062c\u0627\u0632", "\u0628\u0648\u062a\u062c\u0627\u0632", "\u0641\u0631\u0646"],
    bad: [...SMALL_APPLIANCE_CONFLICT_TERMS, "refrigerator", "fridge", "\u062b\u0644\u0627\u062c\u0629", "\u062b\u0644\u0627\u062c\u0647", "washing machine", "washer", "\u063a\u0633\u0627\u0644\u0629", "\u063a\u0633\u0627\u0644\u0647"],
  },
];
function hasCrossApplianceConflict(query: string, title: string): boolean {
  const q = ` ${normalizeText(query)} `;
  const t = ` ${normalizeText(title)} `;
  const matchesTerm = (hay: string, keyword: string): boolean => {
    const term = normalizeText(keyword);
    if (term.length < 2) return false;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(hay);
  };
  return CROSS_APPLIANCE_CONFLICTS.some(
    (rule) =>
      rule.q.some((k) => matchesTerm(q, k)) &&
      rule.bad.some((k) => matchesTerm(t, k)),
  );
}

function relevanceScore(title: string, query: string): number {
  const t = normalizeText(title);
  const tokens = strictQueryTokens(query);
  if (tokens.length === 0) return 0;
  let score = 0;
  for (const token of tokens) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu");
    if (re.test(t)) score += 10;
    // main-noun boost: token appears early
    const idx = t.indexOf(token);
    if (idx >= 0) score += Math.max(0, 4 - Math.floor(idx / 12));
  }
  // penalize modifier/accessory-like titles when query is a core appliance/product
  const intent = analyzeSearchQueryIntent(query);
  if (!intent.wantsAccessory) {
    for (const term of MODIFIER_PENALTY_TERMS) {
      if (t.includes(normalizeText(term))) score -= 8;
    }
  }
  // shorter, cleaner titles usually are the main product
  score -= Math.min(6, Math.floor(t.length / 35));
  return score;
}

function escapeIlike(value: string): string {
  return value.replace(/[%_(),]/g, " ").replace(/\s+/g, " ").trim();
}

function tokenVariants(token: string): string[] {
  const out = new Set<string>([token]);
  const lower = token.toLowerCase();
  const map: Array<[RegExp, string]> = [
    [/\biphone\b/i, "\u0627\u064a\u0641\u0648\u0646"],
    [/\bsamsung\b/i, "\u0633\u0627\u0645\u0633\u0648\u0646\u062c"],
    [/\bgalaxy\b/i, "\u062c\u0627\u0644\u0643\u0633\u064a"],
    [/\bmicrowave\b/i, "\u0645\u064a\u0643\u0631\u0648\u0648\u064a\u0641"],
    [/\bwasher\b|\bwashing\b/i, "\u063a\u0633\u0627\u0644\u0629"],
    [/\bfridge\b|\brefrigerator\b/i, "\u062b\u0644\u0627\u062c\u0629"],
    [/\b(tv|television)\b/i, "\u062a\u0644\u0641\u0632\u064a\u0648\u0646"],
    [/\blaptop\b/i, "\u0644\u0627\u0628\u062a\u0648\u0628"],
  ];
  for (const [re, ar] of map) { if (re.test(lower)) out.add(ar); if (token.includes(ar)) out.add(lower); }
  const stripped = token.replace(/[\u064B-\u0652\u0670\u0640]/g, "");
  if (stripped && stripped !== token) out.add(stripped);
  return [...out].filter(Boolean);
}

function getCountry(req: NextRequest, url: URL): CountryCode {
  const explicit = (url.searchParams.get("country") || url.searchParams.get("region") || req.headers.get("x-country") || "").toUpperCase();
  if (explicit === "UK") return "GB";
  if (isSupportedCountry(explicit)) return explicit;
  const headerCountry = (req.headers.get("x-vercel-ip-country") || req.headers.get("cf-ipcountry") || req.headers.get("x-country-code") || req.headers.get("cloudfront-viewer-country") || "").toUpperCase();
  if (headerCountry && isSupportedCountry(headerCountry)) return headerCountry;
  if (headerCountry === "UK") return "GB";
  const detected = detectCountryFromHeaders(req);
  return detected === "US" && !headerCountry ? "EG" : detected;
}

/**
 * DB-first read: ONE indexed Supabase query for the whole query, ordered by
 * price. The old per-provider fan-out (15+ round trips plus store probes) was
 * the main source of slow searches and cold-start spikes.
 */
async function querySearchRowsFromDatabase(
  searchQuery: string,
  originalQuery: string,
): Promise<SearchRow[]> {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return [];
  const tokens = [...new Set(combinedSearchTokens(searchQuery, originalQuery))]
    .map(escapeIlike)
    .filter((t) => t.length > 1)
    .slice(0, 6);
  if (tokens.length === 0) return [];

  let req = supabase
    .from("lowest_prices_today")
    .select(SEARCH_ROW_SELECT)
    .not("image_url", "is", null)
    .neq("image_url", "")
    .gt("lowest_price", 0)
    .order("lowest_price", { ascending: true })
    .limit(SEARCH_DB_ROW_LIMIT);

  // AND all significant tokens; OR spelling variants for each token.
  for (const token of tokens.slice(0, 4)) {
    const variants = tokenVariants(token).slice(0, 3);
    if (variants.length === 1) {
      req = req.ilike("product_name", `%${variants[0]}%`);
    } else {
      req = req.or(
        variants.map((v) => `product_name.ilike.%${escapeIlike(v)}%`).join(","),
      );
    }
  }

  const result = await withTimeout(Promise.resolve(req), SEARCH_DB_TIMEOUT_MS, {
    data: [],
    error: new Error("timeout"),
  } as never);
  const { data, error } = result as { data?: SearchRow[] | null; error?: unknown };
  if (error || !Array.isArray(data)) return [];
  return data as SearchRow[];
}

type AssembleSearchArgs = {
  rows: SearchRow[];
  trimmed: string;
  searchQuery: string;
  category: string;
  limit: number;
  country: CountryCode;
  currencyCode: CurrencyCode;
};

async function assembleSearchProducts(
  args: AssembleSearchArgs,
): Promise<{
  products: Array<Record<string, unknown>>;
  source: "database" | "hybrid-live";
}> {
  const { rows, trimmed, searchQuery, category, limit, country, currencyCode } =
    args;

  const strictTokens = strictQueryTokens(`${trimmed} ${searchQuery}`);
  const mapped = rows
    .map((row) => rowToSearchProduct(row, currencyCode))
    .filter((row): row is NonNullable<ReturnType<typeof rowToSearchProduct>> => {
      if (!row) return false;
      const title = String(row.title ?? row.name ?? "");
      if (!titleMatchesStrictTokens(title, strictTokens)) return false;
      if (shouldExcludeAccessory(title, searchQuery)) return false;
      if (hasCrossApplianceConflict(searchQuery || trimmed, title)) return false;
      return true;
    })
    .sort((a, b) => {
      const ra = relevanceScore(String(a.title ?? a.name ?? ""), searchQuery || trimmed);
      const rb = relevanceScore(String(b.title ?? b.name ?? ""), searchQuery || trimmed);
      if (rb !== ra) return rb - ra;
      return Number(a.price ?? 0) - Number(b.price ?? 0);
    });

  const categoryItems = category
    ? (filterProductsForCategory(mapped as never, category) as typeof mapped)
    : mapped;
  const merged: Array<Record<string, unknown>> =
    categoryItems as unknown as Array<Record<string, unknown>>;
  let source: "database" | "hybrid-live" = "database";
  const distinctDbStores = () =>
    new Set(
      merged.map((row) =>
        String(
          (row as { storeSlug?: string; provider?: string }).storeSlug ??
            (row as { provider?: string }).provider ??
            (row as { store?: string }).store ??
            "unknown",
        ).toLowerCase(),
      ),
    ).size;

  // DB-first: never block when DB already has results. Live fallback is only
  // for cold queries (0 DB hits) with a strict timeout.
  if (
    merged.length === 0 &&
    !shouldSkipLiveFetch() &&
    trimmed.length >= 2 &&
    distinctDbStores() < SEARCH_LIVE_FALLBACK_MIN_STORES
  ) {
    try {
      const live = await withTimeout(
        fetchLiveMultiStoreFallback(trimmed, {
          originalQuery: trimmed,
          maxItems: limit,
        }),
        LIVE_FALLBACK_TIMEOUT_MS,
        {
          items: [],
          listings: [],
          providers: [],
        } as Awaited<ReturnType<typeof fetchLiveMultiStoreFallback>>,
      );
      if (live.items.length > 0) {
        const seenNames = new Set(
          merged.map((row) =>
            normalizeText(
              String(
                (row as { title?: string; name?: string }).title ??
                  (row as { name?: string }).name ??
                  "",
              ),
            ),
          ),
        );
        for (const item of live.items) {
          const key = normalizeText(item.name);
          if (!key || seenNames.has(key)) continue;
          const title = String(item.name ?? "");
          if (!titleMatchesStrictTokens(title, strictTokens)) continue;
          if (shouldExcludeAccessory(title, searchQuery)) continue;
          if (hasCrossApplianceConflict(searchQuery || trimmed, title)) continue;
          seenNames.add(key);
          merged.push({
            id: item.id,
            title: item.name,
            name: item.name,
            image: item.imageSrc,
            imageSrc: item.imageSrc,
            emoji: item.emoji || "???",
            price: item.price,
            originalPrice: item.originalPrice ?? item.price,
            discount: item.discount ?? 0,
            store: item.store,
            storeSlug: item.storeSlug,
            category: item.category ?? "general",
            currency: item.currency ?? currencyCode,
            countryCode: item.countryCode ?? country,
            affiliateUrl: item.affiliateUrl ?? "",
            productUrl: item.affiliateUrl ?? "",
            url: item.affiliateUrl ?? "",
            inStock: item.inStock ?? true,
            isReal: true,
            priceDisplay: String(item.price),
          } as unknown as Record<string, unknown>);
        }
        source = "hybrid-live";
      }
    } catch {
      // keep DB rows
    }
  }

  const balanced = interleaveByStoreRoundRobin(
    merged as unknown as Record<string, unknown>[],
    (row) =>
      `${normalizeText(
        String(
          (row as { storeSlug?: string; provider?: string }).storeSlug ??
            (row as { provider?: string }).provider ??
            (row as { store?: string }).store ??
            "unknown",
        ),
      )}|${normalizeText(
        String((row as { store?: string }).store ?? "unknown"),
      )}`,
    limit,
    SEARCH_API_ROUND_ROBIN_MAX_PER_STORE,
  ) as unknown as typeof merged;

  return { products: balanced, source };
}

function countProductsByStore(
  products: readonly Record<string, unknown>[],
): Record<string, number> {
  const storeCounts: Record<string, number> = {};
  for (const product of products) {
    const p = product as { storeSlug?: string; provider?: string; store?: string };
    const key =
      String(p.storeSlug ?? p.provider ?? p.store ?? "unknown")
        .trim()
        .toLowerCase() || "unknown";
    storeCounts[key] = (storeCounts[key] ?? 0) + 1;
  }
  return storeCounts;
}

export async function GET(req: NextRequest) {
  const started = Date.now();
  logMemoryUsage("api-search:start");
  try {
    const url = new URL(req.url);
    const category = (url.searchParams.get("category") ?? "")
      .trim()
      .toLowerCase();
    const categoryQuery = category ? getCategorySearchKeyword(category) : "";
    const q = (url.searchParams.get("q") ?? categoryQuery).slice(
      0,
      MAX_QUERY_LENGTH,
    );
    const requestedLimit = Number(
      url.searchParams.get("limit") ?? String(SEARCH_ENGINE_DEFAULTS.PAGE_SIZE),
    );
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(
          Math.max(1, Math.floor(requestedLimit)),
          SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
        )
      : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;

    if (!q.trim()) {
      return searchJson({
        products: [],
        total: 0,
        storeCounts: {},
        latencyMs: Date.now() - started,
      });
    }

    const trimmed = q.trim();
    const translation = await translateSearchQuery(trimmed);
    const searchQuery = translation.searchQuery || translation.translatedQuery || trimmed;
    const wasTranslated = translation.wasTranslated;
    if (translation.isArabic && (translation as { unresolvedArabic?: boolean }).unresolvedArabic) {
      return searchJson({
        products: [],
        total: 0,
        translated: null,
        storeCounts: {},
        storeCount: 0,
        source: "database",
        hasMore: false,
        offset: 0,
        limit,
        latencyMs: Date.now() - started,
        cache: "miss",
      });
    }
    const country = getCountry(req, url);
    const currencyCode = resolveCurrencyForRequest(
      req,
      country,
    ) as CurrencyCode;

    const cacheKey = [
      trimmed.toLowerCase(),
      category,
      limit,
      country,
      currencyCode,
      "db-v5-fast",
    ].join("|");
    const cachedBody = readSearchApiCache(cacheKey);
    if (cachedBody) {
      return searchJson({
        ...(cachedBody as object),
        cache: "hit",
        latencyMs: Date.now() - started,
      });
    }

    const rows = await querySearchRowsFromDatabase(searchQuery, trimmed);
    const { products, source } = await assembleSearchProducts({
      rows,
      trimmed,
      searchQuery,
      category,
      limit,
      country,
      currencyCode,
    });

    const storeCounts = countProductsByStore(products);
    const body = {
      products,
      total: products.length,
      translated: wasTranslated ? searchQuery : null,
      storeCounts,
      storeCount: Object.keys(storeCounts).length,
      source,
      hasMore: false,
      offset: 0,
      limit,
      latencyMs: Date.now() - started,
      cache: "miss",
    };
    writeSearchApiCache(cacheKey, body);

    // Stale-while-revalidate: once the response is sent, rebuild the same
    // query with the live fallback and replace the cached body if it gained
    // genuine offers. Bounded globally (max 2 concurrent, deduped per query)
    // and never allowed to block or crash the request.
    try {
      if (!shouldSkipLiveFetch() && trimmed.length >= 2) {
        after(() => {
          enqueueBackgroundTask(`search-warm:${cacheKey}`, async () => {
          const warm = await assembleSearchProducts({
            rows,
            trimmed,
            searchQuery,
            category,
            limit,
            country,
            currencyCode,
          });
          if (warm.products.length < body.products.length) return;
          const warmCounts = countProductsByStore(warm.products);
          writeSearchApiCache(cacheKey, {
            products: warm.products,
            total: warm.products.length,
            translated: wasTranslated ? searchQuery : null,
            storeCounts: warmCounts,
            storeCount: Object.keys(warmCounts).length,
            source: warm.source,
            hasMore: false,
            offset: 0,
            limit,
            latencyMs: Date.now() - started,
            cache: "miss",
          });
          });
        });
      }
    } catch {
      // No request scope (e.g. unit invocation) — skip the warm-up.
    }

    return searchJson(body);
  } catch (error) {
    console.error("[api/search] Search failed:", error);
    return searchJson({
      products: [],
      total: 0,
      storeCounts: {},
      latencyMs: Date.now() - started,
    });
  }
}
