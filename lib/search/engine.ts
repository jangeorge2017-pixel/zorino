import { shouldSkipLiveFetch } from "@/lib/memory-guard";
import { hydrateIntegrationCredentials } from "@/lib/integration/credentials";
import { isWebSupabaseOnly } from "@/lib/sync/config";
import { PRODUCTION_PROVIDER_IDS } from "@/lib/integration/constants";
import { getActiveProductionProviders } from "@/lib/integration/provider-config";
import { recordProviderRun } from "@/lib/integration/provider-health";
import { getActiveProviderAdapters } from "@/lib/providers/adapter-registry";
import {
  buildSearchCacheKey,
  getCachedSearch,
  setCachedSearch,
} from "@/lib/search/cache";
import { getSearchCacheVersion } from "@/lib/search/cache-version";
import { mergeDuplicateListings } from "@/lib/search/deduplication";
import { setBoundedCacheEntry } from "@/lib/utils/bounded-map-cache";
import { rankRawListings, sortUnifiedByRelevance } from "@/lib/search/ranking";
import {
  classifyListingCondition,
  enforceConditionDiversity,
} from "@/lib/search/condition-diversity";
import {
  analyzeSearchQueryIntent,
  FAMILY_RETRIEVAL_KEYWORDS,
} from "@/lib/search/query-intent";
import { enforceStrictDevicePool, passesStrictDeviceGuard } from "@/lib/search/accessory-exclusion";
import {
  isRepairOrPartsListing,
  queryPinsDeviceFamily,
  titleMeetsRequiredBrand,
} from "@/lib/search/relevance";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import {
  assembleProductionSearchResults,
  enforceViewportSingleSourceCap,
} from "@/lib/search/production-pipeline";
import { composeSearchPageOne } from "@/lib/search/page-one";
import { unifiedToSearchResultItem } from "@/lib/search/price-comparison";
import type {
  RawProviderListing,
  SearchEngineResult,
  SearchProviderId,
  SearchSortMode,
} from "@/lib/search/types";
import {
  interleaveByStore,
  MAX_PRODUCTS_PER_STORE,
  SEARCH_BROAD_MAX_PRODUCTS_PER_STORE,
  SEARCH_ENGINE_DEFAULTS,
} from "@/lib/search/types";
import type { SearchResultItem } from "@/lib/data/homepage";
import type { CurrencyCode } from "@/lib/international/config";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import {
  analyzeBrandSeriesLock,
  brandLockTitleRank,
  passesBrandLockFilter,
} from "@/lib/search/brand-lock";

export type GlobalSearchOptions = {
  limit?: number;
  providers?: SearchProviderId[];
  minFetch?: number;
  targetFetch?: number;
  maxPages?: number;
  skipCache?: boolean;
  /**
   * Opt-in device-intent optimization for connectors that can adapt their
   * query (eBay category narrowing, AliExpress family keyword expansion). Only
   * the /search surface sets this; homepage catalog, Compare Prices, and every
   * other engine caller leave it unset and keep the legacy behaviour.
   */
  optimizeForDeviceIntent?: boolean;
  /**
   * The visitor's ACTIVE display currency. The strict device guard compares a
   * row's price AND the query's floor in this currency (e.g. $150 â†’ â‰ˆ7500 EGP)
   * so a raw EGP number is never judged against a USD baseline. Default "USD"
   * keeps classic behavior for callers that do not model a regional currency.
   */
  activeCurrency?: CurrencyCode;
  /**
   * Opt-in low-RAM mode for cache warming / background refreshes. All live
   * providers still fan out in parallel; browser-backed scrapers reuse one
   * Chromium process and release pages/contexts promptly.
   */
  lowRam?: boolean;
  /** Per-provider fetch budget override (default: the engine 8s budget). */
  providerTimeoutMs?: number;
  /** Kept for API compatibility; fan-out is intentionally unbounded. */
  providerConcurrency?: number;
  /** Raw listings kept per source in low-RAM mode (default: engine max). */
  maxListingsPerProvider?: number;
  originalQuery?: string;
};

const FAIR_SEARCH_TTL_MS = 2 * 60 * 1000;
const FAIR_SEARCH_MAX_ENTRIES = 50;
const DB_FAST_LANE_TIMEOUT_MS = 2_000;
const DB_SUPPLEMENT_TIMEOUT_MS = 3_500;
const DB_LANE_TIMEOUT_MS = 4_000;
const PROVIDER_DISCOVERY_TIMEOUT_MS = 750;
const LIVE_ENRICHMENT_TIMEOUT_MS = 4_000;
/** Relevant companion products kept behind genuine matches per provider. */
const DEVICE_QUERY_FALLBACK_PER_PROVIDER = 15;
const fairSearchCache = new Map<
  string,
  { items: SearchResultItem[]; expiresAt: number }
>();

function setFairSearchCache(
  key: string,
  value: { items: SearchResultItem[]; expiresAt: number },
): void {
  setBoundedCacheEntry(fairSearchCache, key, value, FAIR_SEARCH_MAX_ENTRIES);
}

function withLaneTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
  ]);
}

/**
 * Keep the strict genuine-device lead, then admit a bounded set of relevant
 * companion listings per provider so a device query can still produce a rich
 * first page when a store carries the family but not enough exact handsets.
 * Relevance ranking below always places genuine devices ahead of this fallback.
 */
function enforceVolumeBackedDevicePool<T extends RawProviderListing>(
  listings: readonly T[],
  query: string,
  activeCurrency: CurrencyCode,
): T[] {
  const genuine = enforceStrictDevicePool(listings, query, activeCurrency);
  if (queryPinsDeviceFamily(query)) return genuine;
  const genuineKeys = new Set(genuine.map((item) => `${item.providerId}:${item.externalId}`));
  const fallbackCounts = new Map<string, number>();
  const fallback: T[] = [];

  for (const item of listings) {
    const key = `${item.providerId}:${item.externalId}`;
    if (genuineKeys.has(key)) continue;
    if (!isUsableRemoteProductImageUrl(item.imageUrl)) continue;
    if (isRepairOrPartsListing(item.title.toLowerCase())) continue;
    if (!titleMeetsRequiredBrand(item.title, query)) continue;
    const used = fallbackCounts.get(item.providerId) ?? 0;
    if (used >= DEVICE_QUERY_FALLBACK_PER_PROVIDER) continue;
    fallbackCounts.set(item.providerId, used + 1);
    fallback.push(item);
  }

  return [...genuine, ...fallback];
}

/**
 * Merge the live pool with relevant DB supplements. The first `liveLead` slots
 * stay live-only so genuine devices lead; after that one DB item is inserted
 * every `dbEvery` slots, and any leftover DB items drain at the tail. This
 * guarantees DB/imported products remain reachable within `capped` even when
 * the live pool alone already fills the display cap. Pure + exported so the
 * reachability contract is unit-testable.
 */
/**
 * Structurally-balanced merge of the live provider pool with the canonical
 * catalog supplement. The DB rows are reserved at a fixed cadence in the
 * pattern from slot 0 (`dbEvery`-spaced) â€” NOT appended after a live "lead"
 * that a single provider's volume could fill to the cap. This is the
 * retrieval-layer guarantee the root requirement names: no provider may
 * independently consume the whole window and hide another surface's matching
 * catalog inventory, and the canonical supplement is always reachable (both
 * in-window and through the pager over the same pool).
 *
 * Pattern construction order: `dbEvery`-spaced DB slots first (so canonical
 * rows are structurally present the moment the window opens), then live rows
 * fill every remaining slot. A busy provider can never unbudget the canonical
 * seam because the cadence is decided before any live rows are considered.
 */
export function interleaveLiveAndDbResults(
  live: readonly SearchResultItem[],
  db: readonly SearchResultItem[],
  capped: number,
  _liveLead: number,
  dbEvery: number | bigint,
): SearchResultItem[] {
  const mixed: SearchResultItem[] = [];
  if (capped <= 0) return mixed;

  // Normalize the cadence to a Number exactly once; every arithmetic site below
  // (the `/` divisor and the `+= dbEveryNum` cadence stepper) uses the Number so
  // a BigInt-arriving `dbEvery` (older bigint-typed callers) can never mix with
  // Number on this window's byte-stable cadence math â€” and the cadence decision
  // itself stays a pure structural cadence, fully independent of how many live
  // rows each provider returned.
  const dbEveryNum = Number(dbEvery);

  // Reserve canonical slots first: every dbEvery-th position (0-based) belongs
  // to the supplement. This is a pure cadence decision and is completely
  // independent of how many live rows each provider returned.
  const dbSlotCount = Math.min(Math.ceil(capped / dbEveryNum), db.length);
  const takenByDb = new Array<boolean>(capped).fill(false);
  let di = 0;
  for (let pos = 0; pos < capped && di < dbSlotCount;     pos += dbEveryNum) {
    takenByDb[pos] = true;
    mixed[pos] = db[di];
    di += 1;
  }

  // Now live fills every position the cadence left open, in ranked order. When
  // live runs out the canonical pool keeps draining into the remainder, so the
  // window is never artificially under-filled and canonical inventory is what
  // a live-only absence exposes (dev live ideal, both in-window and through the
  // pager over the same pool).
  let li = 0;
  let drainDi = di;
  for (let pos = 0; pos < capped; pos++) {
    if (takenByDb[pos] || mixed[pos] !== undefined) continue;
    if (li < live.length) {
      mixed[pos] = live[li];
      li += 1;
    } else if (drainDi < db.length) {
      mixed[pos] = db[drainDi];
      drainDi += 1;
    } else {
      // Both pools exhausted â€” the remaining positions are structurally empty
      // and fall away.
      break;
    }
  }

  return mixed.filter(Boolean);
}

/**
 * Default live cadence for beyond-window pages: one live result every N slots,
 * mirroring how in-window pages reserve DB rows. Named and exported so the
 * legacy engine seam and the canonical consumption seam cannot drift.
 */
export const DB_PAGE_LIVE_INTERLEAVE_CADENCE = 3;

/**
 * DB-first interleave for pages that reach past the assembled pool window.
 * The DB leg (the complete catalog, discount-ordered and multi-provider) fills
 * every open slot; LIVE rows that are still unconsumed are inserted at the same
 * `Number(dbEvery)` structural cadence that `interleaveLiveAndDbResults`
 * reserves canonical rows at in-window â€” so live results keep appearing deep
 * into the catalog, and once the live head is exhausted the remaining slots run
 * pure DB. Pure + exported so the cadence seam stays unit-testable.
 */
export function interleaveLiveIntoDbPage(
  live: readonly SearchResultItem[],
  db: readonly SearchResultItem[],
  pageSize: number,
  dbEvery: number | bigint,
): SearchResultItem[] {
  if (pageSize <= 0) return [];
  // Normalize the cadence to a Number exactly once â€” same seam as
  // interleaveLiveAndDbResults so a BigInt-arriving caller can never mix with
  // Number on this window's cadence math.
  const cadence = Number(dbEvery) > 0 ? Number(dbEvery) : pageSize + 1;

  const page: Array<SearchResultItem | undefined> = [];
  let li = 0;
  let di = 0;
  for (let pos = 0; pos < pageSize; pos++) {
    if (li < live.length && pos % cadence === 0) {
      page[pos] = live[li];
      li += 1;
    } else if (di < db.length) {
      page[pos] = db[di];
      di += 1;
    }
  }
  // Drain any remaining live rows into slots the DB leg could not cover (so the
  // short-tail page is never artificially under-filled).
  for (let pos = 0; pos < pageSize && li < live.length; pos++) {
    if (page[pos] === undefined) {
      page[pos] = live[li];
      li += 1;
    }
  }
  return page.filter((item): item is SearchResultItem => item !== undefined);
}

/**
 * Exact-first merge of the search-pool DB supplement. The exact-query rows
 * (highest relevance) come first, then the matching rows for the canonical
 * family retrieval keyword ("phone", "laptop", "earbuds", â€¦) â€” the SAME bare
 * family vocabulary the Category surfaces use â€” deduplicated by item id so a
 * row reachable through both vocabularies appears once. Pure + exported so the
 * exact-first/dedupe contract is unit-testable.
 */
export function mergeDbSupplementExactFirst(
  exactRows: readonly SearchResultItem[],
  familyRows: readonly SearchResultItem[],
): SearchResultItem[] {
  const seen = new Set<string>();
  const merged: SearchResultItem[] = [];
  for (const row of [...exactRows, ...familyRows]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    merged.push(row);
  }
  return merged;
}

/**
 * Fair round-robin over the assembled pool with a small optional per-provider
 * cap. eBay's catalog is by far the largest; a bounded head share keeps Amazon,
 * AliExpress, Noon, Jumia, B.TECH and Admitad visible in the first rows without
 * truncating the rest of the pool.
 */
export function interleaveWithProviderCap<T extends SearchResultItem>(
  items: readonly T[],
  storeKey: (item: T) => string,
  _caps: Readonly<Record<string, number>>,
): T[] {
  return interleaveByStore(items, storeKey, MAX_PRODUCTS_PER_STORE);
}

/** Normalize every outbound product link to a valid https:// destination. */
export function normalizeHttpsAffiliateUrl(
  raw: string | null | undefined,
): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (/^https:\/\//i.test(value)) return value;
  if (/^http:\/\//i.test(value)) return `https://${value.slice(7)}`;
  if (value.startsWith("//")) return `https:${value}`;
  return value;
}

/**
 * DB supplement: query the canonical/imported ZORINO inventory the
 * Categories already use. Runs the exact query AND the family retrieval
 * keyword in parallel behind the same hard deadline the live providers race,
 * so a slow DB read can never hold the whole search hostage.
 */
async function fetchDbSupplementForSearch(
  query: string,
  cachedLimit: number,
  familyKeyword: string | undefined,
  useFuzzyMatch = false,
  originalQuery?: string,
): Promise<SearchResultItem[]> {
  const limit = cachedLimit * 3;
  const loadDbCatalog = () => import("@/lib/integration/database-catalog");
  const exactSub = loadDbCatalog().then((mod) =>
    mod
      .getSearchResultsFromDatabase(query, limit, {
        timeoutMs: DB_SUPPLEMENT_TIMEOUT_MS,
        useFuzzyMatch,
        originalQuery,
      })
      .catch(() => [] as SearchResultItem[]),
  );
  const familySub = familyKeyword
    ? loadDbCatalog().then((mod) =>
        mod
          .getSearchResultsFromDatabase(familyKeyword, limit, {
            timeoutMs: DB_SUPPLEMENT_TIMEOUT_MS,
            useFuzzyMatch,
            originalQuery,
          })
          .catch(() => [] as SearchResultItem[]),
      )
    : Promise.resolve([] as SearchResultItem[]);
  const [exactRows, familyRows] = await Promise.all([exactSub, familySub]);
  return mergeDbSupplementExactFirst(exactRows, familyRows);
}

/**
 * Hard per-provider budget inside the search fan-out. A slow or stalled
 * connector (e.g. the Admitad feed can take up to ~25s on a cold cache) must
 * never hold the search fan-out — and therefore the homepage catalog, which
 * fans out 8 curated queries through this same engine — hostage. When a
 * connector exceeds the budget its partial work is dropped and the fan-out
 * settles with the faster providers' real results.
 */
const DEFAULT_PROVIDER_FETCH_TIMEOUT_MS = 4_000;
let providerFetchTimeoutMs = DEFAULT_PROVIDER_FETCH_TIMEOUT_MS;

/**
 * Heavy storefront providers keep the full engine budget even when a caller
 * requests a shorter low-RAM fan-out, so a cache build never persists a pool
 * that silently dropped them.
 */
const CRITICAL_PROVIDER_FETCH_TIMEOUT_MS = 4_000;
const CRITICAL_PROVIDER_IDS: ReadonlySet<SearchProviderId> = new Set([
  "amazon-eg",
  "aliexpress",
  "btech",
  "jumia",
  "noon",
]);

/** Provider keys used by the synced Jumia / Admitad rows in Supabase. */
const SYNCED_SEARCH_PROVIDERS = [
  "jumia",
  "jumia_eg",
  "jumia-eg",
  "jumia-egypt",
  "admitad",
  "amazon",
  "amazon-eg",
  "btech",
  "carrefour",
  "dubaiphone",
  "eldokan",
  "noon",
  "raneen",
  "temu",
  "twob",
] as const;


/** Test-only: shrink the per-provider budget so timeout degradation is provable fast. */
export function setProviderFetchTimeoutForTests(ms?: number): void {
  providerFetchTimeoutMs =
    ms === undefined ? DEFAULT_PROVIDER_FETCH_TIMEOUT_MS : Math.max(1, Math.floor(ms));
}

/**
 * Test-only: seed the balanced search pool for a query so the paged seam
 * (`searchProductsPaged`) can be exercised offline with a fully controlled,
 * stable pool â€” no provider fan-out, no DB supplement fetch. The key mirrors
 * exactly what `searchProducts` builds for a device-intent /search request.
 */
export function setSearchPoolForTests(
  query: string,
  items: ReadonlyArray<SearchResultItem>,
  activeCurrency: CurrencyCode = "USD",
  useFuzzyMatch = false,
): void {
  const cacheKey = `prod-v21-device-pool:${getSearchCacheVersion()}:${query
    .trim()
    .toLowerCase()}:${SEARCH_ENGINE_DEFAULTS.MAX_DISPLAY_LIMIT}:device-opt:sort:relevance:cur:${activeCurrency}:fuzzy:${useFuzzyMatch}`;
  setFairSearchCache(cacheKey, {
    items: items as SearchResultItem[],
    expiresAt: Date.now() + 60_000,
  });
}

/** Test-only: clear the seeded pool cache back to an empty state. */
export function clearSearchPoolForTests(): void {
  fairSearchCache.clear();
}

/**
 * ZORINO Global Search Engine
 *
 * Pipeline: Provider Connectors (parallel) â†’ per-marketplace Ranking â†’
 *           Duplicate Detection â†’ Price Comparison â†’ UI mapping
 */
export async function executeGlobalSearch(
  query: string,
  options?: GlobalSearchOptions
): Promise<SearchEngineResult> {
  const trimmed = query.trim();
  const limit = Math.min(
    options?.limit ?? SEARCH_ENGINE_DEFAULTS.DEFAULT_LIMIT,
    SEARCH_ENGINE_DEFAULTS.MAX_DISPLAY_LIMIT
  );

  if (!trimmed) {
    return {
      products: [],
      totalFetched: 0,
      totalRanked: 0,
      totalUnified: 0,
      providers: [],
      query: "",
    };
  }

  const providerKey = (options?.providers ?? ["all"]).join(",");
  const cacheKey = buildSearchCacheKey(
    trimmed,
    limit,
    `prod-v1:${getSearchCacheVersion()}:${providerKey}`,
  );
  if (!options?.skipCache) {
    const cached = getCachedSearch(cacheKey);
    if (cached) return cached;
  }

  const { allRaw, providerStats } = await fetchProvidersInParallel(trimmed, options);

  const ranked: ReturnType<typeof rankRawListings> = [];
  const byProvider = groupByProvider(allRaw);
  for (const listings of byProvider.values()) {
    ranked.push(...rankRawListings(listings, trimmed));
  }

  const unified = sortUnifiedByRelevance(mergeDuplicateListings(ranked));

  const result: SearchEngineResult = {
    products: unified,
    totalFetched: allRaw.length,
    totalRanked: ranked.length,
    totalUnified: unified.length,
    providers: providerStats,
    query: trimmed,
  };

  setCachedSearch(cacheKey, result);
  return result;
}

function groupByProvider(
  listings: RawProviderListing[],
): Map<SearchProviderId, RawProviderListing[]> {
  const byProvider = new Map<SearchProviderId, RawProviderListing[]>();
  for (const listing of listings) {
    const bucket = byProvider.get(listing.providerId) ?? [];
    bucket.push(listing);
    byProvider.set(listing.providerId, bucket);
  }
  return byProvider;
}

async function fetchProvidersInParallel(
  query: string,
  options?: GlobalSearchOptions,
): Promise<{
  allRaw: RawProviderListing[];
  providerStats: SearchEngineResult["providers"];
}> {
  if (isWebSupabaseOnly() || shouldSkipLiveFetch()) {
    return { allRaw: [], providerStats: [] };
  }

  await hydrateIntegrationCredentials();

  // All provider fan-out flows through the ProviderAdapter layer, which wraps
  // the underlying SearchConnectors. This gives the engine a unified interface
  // while preserving the exact same connectors, normalization, and availability
  // checks as before.
  const adapters = await getActiveProviderAdapters(options?.providers);
  const providerStats: SearchEngineResult["providers"] = [];
  const allRaw: RawProviderListing[] = [];
  // One card per provider+externalId: a device-intent search now fetches the
  // exact query AND the family-keyword fallback, so the same genuine product
  // can legitimately arrive through both legs (same product_id on AliExpress,
  // same offer id on Admitad, â€¦). Collapsing identical provider+externalId
  // here keeps duplicates out of the assembly pipeline entirely.
  const seenListingKeys = new Set<string>();

  const optimizeForDeviceIntent = options?.optimizeForDeviceIntent === true;
  const intent = optimizeForDeviceIntent
    ? analyzeSearchQueryIntent(query)
    : undefined;

  // Provider-neutral family-keyword fallback: a device-intent search fans the
  // exact query AND that family's generic retrieval keyword ("phone", "laptop",
  // "earbuds", â€¦) out to EVERY adapter in parallel, inside the same per-provider
  // budget. The family keyword is the same vocabulary the category surfaces rely
  // on to reach genuine devices beyond a device query's accessory-saturated
  // first pages (see lib/data/category-keywords.ts); it uses the legacy shallow
  // budget so AliExpress searches "phone" exactly as /categories/phones does.
  // The relevance tiers still rank exact/model matches first and drop unrelated
  // family results, and duplicate providerId+externalId pairs collapse in
  // deduplication â€” so the fallback only ever ADDS genuine inventory to the
  // pool, never floods it.
  const familyKeyword =
    intent?.kind === "device"
      ? FAMILY_RETRIEVAL_KEYWORDS[intent.family]
      : undefined;

  const legacyBudget = {
    minFetch: 60,
    targetFetch: 120,
    maxPages: 4,
  } as const;

  const fetchTimeoutMs = options?.providerTimeoutMs ?? providerFetchTimeoutMs;
  const perSourceCap =
    options?.maxListingsPerProvider ?? SEARCH_ENGINE_DEFAULTS.MAX_LISTINGS_PER_SOURCE;

  const runAdapter = async (adapter: (typeof adapters)[number]) => {
      const started = Date.now();
      // Every store/provider fetcher is independently bounded so one slow
      // source never blocks others; critical storefronts keep the full budget.
      const adapterFetchTimeoutMs = CRITICAL_PROVIDER_IDS.has(adapter.id)
        ? Math.max(fetchTimeoutMs, CRITICAL_PROVIDER_FETCH_TIMEOUT_MS)
        : Math.min(fetchTimeoutMs, LIVE_ENRICHMENT_TIMEOUT_MS);
      try {
        const searches = [
          adapter.search(query, {
            minFetch: options?.minFetch ?? SEARCH_ENGINE_DEFAULTS.MIN_FETCH_COUNT,
            targetFetch: options?.targetFetch ?? SEARCH_ENGINE_DEFAULTS.TARGET_FETCH_COUNT,
            maxPages: options?.maxPages,
            // Only present when optimizing, so the default (homepage/compare)
            // adapter options stay byte-identical to before.
            ...(intent ? { optimizeForDeviceIntent: true as const, intent } : {}),
          }),
        ];
        if (familyKeyword) {
          searches.push(adapter.search(familyKeyword, legacyBudget));
        }
        // Every leg races the per-provider timeout INDEPENDENTLY: a slow
        // family-keyword leg must never keep the fast exact-query leg from
        // contributing its real results (a broad "phone" keyword hit can run
        // long on a flaky provider and was silently collapsing the whole
        // provider to zero under a single shared race). Legs that fail or
        // time out contribute nothing without discarding their peers.
        const timeoutOnly = async (leg: ReturnType<typeof adapter.search>) => {
          try {
            return await Promise.race([
              leg,
              new Promise<{
                providerId: SearchProviderId;
                listings: RawProviderListing[];
                durationMs: number;
              }>((resolve) =>
                setTimeout(
                  () =>
                    resolve({
                      providerId: adapter.id,
                      listings: [],
                      // A timed-out leg contributes no fetched/normalized
                      // results and its duration is not credited.
                      durationMs: 0,
                    }),
                  adapterFetchTimeoutMs,
                ),
              ),
            ]);
          } catch {
            // One failing leg (e.g. a rate-limited family keyword) must not
            // discard the other leg's real results.
            return {
              providerId: adapter.id,
              listings: [] as RawProviderListing[],
              durationMs: 0,
            };
          }
        };
        const settled = await Promise.all(searches.map(timeoutOnly));
        // Requirement 3 â€” strict per-provider debug logging: record how many
        // raw provider listings each leg (exact query / family keyword) actually
        // returned BEFORE dedupe, cap, or ranking so a disappearing source is
        // diagnosable instead of silently absent.
        const legCounts = settled.map((s) => s.listings.length);
        console.log(
          `[search-engine] provider=${adapter.id} query="${query}"${
            familyKeyword ? ` family="${familyKeyword}"` : ""
          } raw_leg_counts=[${legCounts.join(",")}] duration_ms=${Math.max(
            ...settled.map((s) => s.durationMs),
            0,
          )}`,
        );
        const result = {
          providerId: adapter.id,
          listings: settled.flatMap((s) => s.listings),
          durationMs: Math.max(...settled.map((s) => s.durationMs), 0),
        };
        const timedOut = settled.some(
          (leg) => leg.durationMs === 0 && leg.listings.length === 0,
        );
        const merged = result.listings.filter((listing) => {
          const key = `${listing.providerId}:${listing.externalId}`;
          if (seenListingKeys.has(key)) return false;
          seenListingKeys.add(key);
          return true;
        });
        // Requirement 1 â€” fetching limit per source: a single source may never
        // push more than MAX_LISTINGS_PER_SOURCE raw listings into the pool per
        // search query, so slow/lean peers (AliExpress, Admitad) are never
        // drowned out by a high-volume source's paginated tail.
        const cappedMerged = merged.slice(0, perSourceCap);
        allRaw.push(...cappedMerged);
        if (!timedOut || cappedMerged.length > 0) {
          recordProviderRun(result.providerId, cappedMerged.length);
        }
        console.log(
          `[search-engine] provider=${adapter.id} raw_after_dedupe_cap=${cappedMerged.length} (merged=${merged.length})`,
        );
        providerStats.push({
          providerId: result.providerId,
          fetched: cappedMerged.length,
          normalized: cappedMerged.length,
          durationMs:
            result.durationMs > 0 ? result.durationMs : Date.now() - started,
        });
      } catch (err) {
        recordProviderRun(adapter.id, 0);
        providerStats.push({
          providerId: adapter.id,
          fetched: 0,
          normalized: 0,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - started,
        });
      }
  };

  // Restore full parallel fan-out. Browser-backed scrapers now reuse a single
  // Chromium process and release every page/context in `finally`, so all live
  // stores can participate without the two-store serialization bottleneck.
  await Promise.allSettled(adapters.map((adapter) => runAdapter(adapter)));

  return { allRaw, providerStats };
}

/**
 * Production search UI entry point.
 * Aggregates all enabled live marketplaces with device-first ranking,
 * cross-marketplace dedupe, fair mixing, and marketplace-correct affiliate URLs.
 * Supplements live results with database-imported products for broader coverage.
 */
export async function searchProducts(
  query: string,
  limit: number = SEARCH_ENGINE_DEFAULTS.DEFAULT_LIMIT,
  options?: {
    optimizeForDeviceIntent?: boolean;
    sortBy?: SearchSortMode;
    activeCurrency?: CurrencyCode;
    useFuzzyMatch?: boolean;
    lowRam?: boolean;
    providerTimeoutMs?: number;
    providerConcurrency?: number;
    maxListingsPerProvider?: number;
    originalQuery?: string;
  },
): Promise<SearchResultItem[]> {
  const capped = Math.min(limit, SEARCH_ENGINE_DEFAULTS.MAX_DISPLAY_LIMIT);
  const trimmed = query.trim();
  if (!trimmed) return [];

  const optimizeForDeviceIntent = options?.optimizeForDeviceIntent === true;
  const sortBy: SearchSortMode = options?.sortBy ?? "relevance";
  const activeCurrency: CurrencyCode = options?.activeCurrency ?? "USD";
  const useFuzzyMatch = options?.useFuzzyMatch === true;
  const originalQuery = options?.originalQuery?.trim();
  const lock = analyzeBrandSeriesLock(originalQuery, trimmed);
  // Separate cache namespaces per mode + sort so a price-sorted pool can never
  // be served to (or evict) the relevance pool for the same query. The ACTIVE
  // currency is part of the key too: the strict device floor lives in the
  // visitor's currency (US$150 vs â‰ˆ7500 EGP), so a USD-mode pool never serves
  // an EGP-mode visitor who may legitimately hold different inventory.
  const cacheKey = `prod-v21-device-pool:${getSearchCacheVersion()}:${trimmed
    .toLowerCase()}:${capped}${optimizeForDeviceIntent ? ":device-opt" : ""}:sort:${sortBy}:cur:${activeCurrency}:fuzzy:${useFuzzyMatch}${originalQuery ? `:orig:${originalQuery.toLowerCase()}` : ""}`;
  const cached = fairSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.items.slice(0, capped);
  }

  // Explicit device-intent query (e.g. "iphone 15 pro max", "airpods pro") on
  // the /search surface. For these, a shallow keyword page can be dominated by
  // accessories (cases, chargers, screen protectors) even when genuine devices
  // exist â€” so retrieval pages deeper to reach each provider's genuine
  // inventory instead of mistaking the first accessory-saturated page for
  // "no genuine match". The pool itself is never gated: assembly stays
  // device-first across all providers.
  // Intent + the canonical family retrieval keyword â€” the SAME bare family
  // vocabulary the Category surfaces search ("phone", "laptop", "earbuds", â€¦).
  // The search pool must reach the same canonical/imported ZORINO inventory the
  // Categories surface, enriched by the exact query â€” never a different,
  // narrower universe of products.
  const intentForSearch = optimizeForDeviceIntent
    ? analyzeSearchQueryIntent(trimmed)
    : undefined;
  const deviceIntent = intentForSearch?.kind === "device";
  const familyRetrievalForSearch =
    deviceIntent && intentForSearch.family !== "unknown"
      ? FAMILY_RETRIEVAL_KEYWORDS[intentForSearch.family]
      : undefined;
  const canonicalFamilyKeyword =
    !lock.hasLock &&
    familyRetrievalForSearch &&
    familyRetrievalForSearch.toLowerCase() !== trimmed.toLowerCase()
      ? familyRetrievalForSearch
      : undefined;

  const activeProvidersPromise = withLaneTimeout(
    getActiveProductionProviders(),
    PROVIDER_DISCOVERY_TIMEOUT_MS,
    PRODUCTION_PROVIDER_IDS,
  );
  const dbSupplementPromise = withLaneTimeout(
    fetchDbSupplementForSearch(
      trimmed,
      capped,
      canonicalFamilyKeyword,
      useFuzzyMatch,
      originalQuery,
    ),
    DB_LANE_TIMEOUT_MS,
    [] as SearchResultItem[],
  );
  const syncedStoresPromise = withLaneTimeout(
    import("@/lib/integration/database-catalog").then((mod) =>
      mod
        .getSyncedStoreResultsFromDatabase(
          SYNCED_SEARCH_PROVIDERS,
          trimmed,
          capped,
          DB_FAST_LANE_TIMEOUT_MS,
          originalQuery,
        )
        .catch(() => [] as SearchResultItem[]),
    ),
    DB_LANE_TIMEOUT_MS,
    [] as SearchResultItem[],
  );

  const [activeProviderIds, fromDb, syncedStores] = await Promise.all([
    activeProvidersPromise,
    dbSupplementPromise,
    syncedStoresPromise,
  ]);

  const { allRaw } = await fetchProvidersInParallel(trimmed, {
    // Device-intent searches page deeper so an accessory-saturated catalog is
    // not mistaken for "no genuine inventory" after one shallow page. Still
    // bounded by the strict live-enrichment budget.
    minFetch: optimizeForDeviceIntent ? 100 : 60,
    targetFetch: optimizeForDeviceIntent ? 300 : 120,
    maxPages: optimizeForDeviceIntent ? 8 : 4,
    ...(optimizeForDeviceIntent ? { optimizeForDeviceIntent: true } : {}),
    ...(options?.lowRam
      ? {
          lowRam: true,
          providerTimeoutMs: Math.min(
            options.providerTimeoutMs ?? LIVE_ENRICHMENT_TIMEOUT_MS,
            LIVE_ENRICHMENT_TIMEOUT_MS,
          ),
          providerConcurrency: options.providerConcurrency,
          maxListingsPerProvider: options.maxListingsPerProvider,
        }
      : {}),
  });

  // Merge DB results for active live providers and for real catalog-backed
  // provider rows (e.g. GA-ingested Jumia/Admitad/Egypt stores or indirect
  // Amazon rows). Stub-only providers stay excluded.
  const { STUB_PROVIDER_IDS } = await import("@/lib/providers/registry");
  const activeProviders = new Set<string>([
    ...activeProviderIds,
    "amazon",
    "amazon-eg",
  ]);
  const stubProviders = new Set<string>(STUB_PROVIDER_IDS as readonly string[]);
  const activeDb = mergeDbSupplementExactFirst(fromDb, syncedStores).filter((item) => {
    const providerId = item.storeSlug as string;
    if (!providerId || stubProviders.has(providerId)) return false;
    return activeProviders.has(providerId) || !stubProviders.has(providerId);
  });

  // One pool that flows from EVERY provider (live + imported) through the same
  // device-first production pipeline. No device-intent gate: a provider whose
  // retrieval holds genuine devices contributes them (leading every page), and
  // a provider with only relevant accessories contributes those behind all
  // genuine matches â€” so Search stays multi-provider and can never read as
  // "eBay-only", while accessories can never displace a genuine match.
  // Imported rows are mapped to the RawProviderListing vocabulary and pass
  // through exactly the same relevance tiers as live listings (drop none &
  // repair inside the pipeline) before being restored to their `db-*` identity.
  const liveTitlePrefixes = new Set(
    allRaw.map((listing) => listing.title.toLowerCase().slice(0, 30)),
  );
  const dbAsRaw: RawProviderListing[] = [];
  for (const dbItem of activeDb) {
    if (liveTitlePrefixes.has(dbItem.name.toLowerCase().slice(0, 30))) continue;
    dbAsRaw.push({
      providerId: dbItem.storeSlug as SearchProviderId,
      externalId: `__db__${dbItem.id}`,
      title: dbItem.name,
      imageUrl: dbItem.imageSrc,
      price: dbItem.price,
      originalPrice:
        dbItem.originalPrice > 0 ? dbItem.originalPrice : dbItem.price,
      discount: dbItem.discount ?? 0,
      currency: dbItem.currency ?? "USD",
      storeName: dbItem.store,
      category: dbItem.category ?? "General",
      rating: dbItem.rating ?? 0,
      reviewCount: dbItem.reviewCount ?? 0,
      salesCount: dbItem.salesCount,
      inStock: dbItem.inStock,
      productUrl: dbItem.affiliateUrl ?? "#",
      affiliateUrl: dbItem.affiliateUrl,
      countryCode: dbItem.countryCode,
    });
  }

  // Strict genuine-device pool guard: on a DEVICE-intent search the user asked
  // for the physical handset â€” never a $2.59 silicone case, a $0.26 tempered
  // glass, a charging cable, a VR headset, or a cardboard dummy that merely
  // names the phone to ride its search traffic. Accessory-saturated first pages
  // on AliExpress / Admitad / Amazon routinely bury the genuine device behind
  // such rowsikuha. The raw pool (live listings + DB supplement) passes through
  // the STRICT provider-neutral guard BEFORE production assembly â€” a title with
  // any accessory word is dropped immediately (even when it also names the
  // device: "Tempered Glass for iPhone 15 Pro" is a glass product, never a
  // phone), and a row below the query's price floor leaves unless it is itself
  // a recognised genuine device (iPhone queries floor at $200, others $100 â€” a
  // genuine refurbished iPhone can legitimately be cheap and must still lead,
  // preserving the Bug1/Bug4 relevance contract). Devices are never price-
  // excluded, ever. Homepage / category / compare pools and accessory-intent
  // queries ("iphone 15 case") are NOT filtered here â€” scope stays with the
  // device-intent caller.
  const imageSafePool = [...allRaw, ...dbAsRaw].filter((listing) =>
    isUsableRemoteProductImageUrl(listing.imageUrl),
  );
  const rawPoolForDeviceIntent = deviceIntent && !lock.hasLock
    ? enforceVolumeBackedDevicePool(imageSafePool, trimmed, activeCurrency)
    : lock.hasLock
      ? imageSafePool.filter((listing) => passesBrandLockFilter(listing.title, lock))
      : imageSafePool;
  const assembled = assembleProductionSearchResults(
    rawPoolForDeviceIntent,
    trimmed,
    capped,
    { sortBy, originalQuery },
  );

  // Restore original imported-row identity so Compare Prices / PDP / affiliate
  // routing keep resolving the same `db-<product_id>` ids the UI already knows.
  const dbById = new Map(activeDb.map((item) => [item.id, item]));
  const mixed = assembled.map((item) => {
    const dbKey = `${item.storeSlug}-__db__`;
    if (item.id.startsWith(dbKey)) {
      const original = dbById.get(item.id.slice(dbKey.length));
      if (original) return original;
    }
    return item;
  });

  // /search page-1 composition seam: recompose ONLY the head of the balanced
  // pool so every provider that genuinely holds matching results appears
  // EARLY inside the first page (providers missing from page 1 get their best
  // genuine devices placed right behind the preserved global-relevance lead â€”
  // a truthful presence, bounded, never a forced equal share). A pure
  // permutation of the SAME item set â€” total, hasMore, zero-duplicate and
  // DB-leg exclusion are all computed from the unchanged pool, so pagination
  // semantics are untouched. Homepage / Compare Prices never pass the flag,
  // so their pools stay byte-identical.
  const composed =
    optimizeForDeviceIntent && sortBy !== "price" && !lock.hasLock
      ? composeSearchPageOne(mixed, trimmed)
      : mixed;

  // Condition-diversity guardrail (anti-eBay-monopoly): every page window of
  // the pool caps a single source's Refurbished/Used share at 40% (a dominant
  // source drops to â‰¤5 per page when its peers are thinner) and trims only
  // over-budget Refurbished/Used DISPLAY rows â€” catalogue/DB totals, relevance
  // tiers and pagination are untouched.
  //
  // The guardrail is applied to the cached pool, so every page sliced from it
  // inherits the invariant. It is a STABLE TRIM (newFirst: false): the ordered
  // pool â€” composition-seam device leads, live-vs-imported relevance, DB
  // supplement placement â€” is preserved exactly as assembled. A New-first
  // REGROUP is intentionally NOT applied here: it would move an imported "New"
  // device row above a live "Refurbished" exact-match device (breaking the
  // Bug 1/Bug 4 live-lead contiguity contract) and, per the same principle,
  // can never displace an accessory above a genuine device. Price mode keeps
  // its strict lowest-price order by the same rule (newFirst: false).
  const guarded = enforceConditionDiversity<SearchResultItem>(composed, {
    windowSize: SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
    newFirst: false,
    providerOf: (item) => item.storeSlug || item.store,
    conditionOf: (item) => classifyListingCondition(item.name, item.condition),
  });

  // Per-viewport single-source cap (anti-monopoly): while any peer provider is
  // present, no single source may hold more than 60% of a full page's seats â€”
  // surplus rows are relocated to the pool tail, so totals, hasMore and page
  // membership are untouched (pure permutation). The strict 1-1-1 balancer and
  // the condition-diversity guardrail already ran above; this is the final
  // absolute ceiling for a page in EVERY sort mode. Price mode keeps its own
  // 12-slot diversity window (diversifyTopViewport) AND the hard 60% viewport
  // cap â€” a marketplace that genuinely holds the cheapest inventory can never
  // monopolize more than 60% of a page window.
  const viewportCapped = lock.hasLock
    ? guarded
    : enforceViewportSingleSourceCap<SearchResultItem>(
        guarded,
        (item) => item.storeSlug || item.store,
      );

  const mixedHead = guarded.slice(0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE);
  const composedHead = composed.slice(0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE);
  const distinctStoreCount = new Set(
    viewportCapped.map((item) =>
      (item.storeSlug || item.store || "unknown").trim().toLowerCase(),
    ),
  ).size;
  const perStoreCap = lock.hasLock
    ? Math.max(viewportCapped.length, 1)
    : !deviceIntent && distinctStoreCount > 1
      ? Math.max(MAX_PRODUCTS_PER_STORE, SEARCH_BROAD_MAX_PRODUCTS_PER_STORE)
      : MAX_PRODUCTS_PER_STORE;
  const interleavedRaw = interleaveByStore(
    viewportCapped,
    (item) => item.storeSlug || item.store || "unknown",
    perStoreCap,
  )
    .map((item) => {
      const affiliateUrl = normalizeHttpsAffiliateUrl(item.affiliateUrl);
      return affiliateUrl && affiliateUrl !== item.affiliateUrl
        ? { ...item, affiliateUrl }
        : item;
    })
    .filter(
      (item) =>
        isUsableRemoteProductImageUrl(item.imageSrc) &&
        isValidProductDestinationUrl(item.affiliateUrl),
    );
  const interleaved = lock.hasLock
    ? interleavedRaw
        .filter((item) => passesBrandLockFilter(item.name, lock))
        .map((item, index) => ({ item, index }))
        .sort((a, b) => {
          if (sortBy === "price") return a.index - b.index;
          const diff =
            brandLockTitleRank(a.item.name, lock) -
            brandLockTitleRank(b.item.name, lock);
          return diff !== 0 ? diff : a.index - b.index;
        })
        .map(({ item }) => item)
    : interleavedRaw;

  const cappedHead = interleaved.slice(0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE);
  const summarize = (items: SearchResultItem[]): string =>
    [...new Set(items.map((i) => i.storeSlug || i.store))]
      .map(
        (slug) =>
          `${slug}:${items.filter((i) => i.storeSlug === slug || i.store === slug).length}`,
      )
      .join(",");
  console.log(
    `[search-seam] query="${trimmed}" device_only=${optimizeForDeviceIntent} sort=${sortBy} ` +
      `pool_mix=[${summarize(mixedHead)}] composed_mix=[${summarize(composedHead)}] ` +
      `capped_mix=[${summarize(cappedHead)}] ` +
      `pooled_len=${mixed.length} composed_len=${composed.length} guarded_len=${guarded.length} capped_len=${interleaved.length}`,
  );
  setFairSearchCache(cacheKey, {
    items: interleaved,
    expiresAt: Date.now() + FAIR_SEARCH_TTL_MS,
  });

  return interleaved;
}

/** One page of search results (offset/limit view over a cached, balanced pool). */
export type SearchPageResult = {
  items: SearchResultItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
};

/**
 * Pure slice of a balanced search pool into a page. Kept standalone so the
 * offset/limit/hasMore contract is unit-testable without live providers.
 */
export function sliceSearchPage(
  pool: SearchResultItem[],
  offset: number,
  limit: number
): SearchPageResult {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.floor(limit))
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;
  const items = pool.slice(safeOffset, safeOffset + safeLimit);
  return {
    items,
    total: pool.length,
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + safeLimit < pool.length,
  };
}

/**
 * Resolve which universe positions a paged request past the balanced pool is
 * asking for. The complete matching universe is ONE deterministic sequence:
 *
 *   positions [0, pool.length)           â†’ the balanced pool (live + db rows in
 *                                         device-first assemble order)
 *   positions [pool.length, total)       â†’ the discount-ordered DB leg MINUS
 *                                         the db rows the pool already emitted
 *
 * Returns exactly the pool rows the page still needs (`poolHead`), the tail
 * rank to start the DB leg at (`tailStart`, 0-based within the excluded
 * universe), how many tail rows the page has room for (`tailCount`), and the
 * set of `product_id`s to exclude from the DB leg so a window can never
 * re-serve a row an earlier page already showed. Pure + exported so the
 * universe-seam contract is unit-testable without live providers.
 */
export function resolvePooledPageSelection(
  pool: readonly SearchResultItem[],
  offset: number,
  limit: number,
): {
  poolHead: SearchResultItem[];
  tailStart: number;
  tailCount: number;
  excludeProductIds: string[];
} {
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.floor(limit))
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;

  // The pool occupies [0, pool.length); any position at or past it is a tail
  // rank into the excluded DB universe.
  const tailStart = Math.max(0, safeOffset - pool.length);
  const tailCount = Math.min(
    safeLimit,
    Math.max(0, safeOffset + safeLimit - pool.length),
  );
  const poolHead = pool.slice(
    safeOffset,
    Math.min(safeOffset + safeLimit, pool.length),
  );

  // Every db row the pool emitted belongs to universe positions
  // [0, pool.length) â€” exclude ALL of them (by set, wherever they sit in
  // discount order) so the tail cannot re-serve them.
  const excludeProductIds: string[] = [];
  for (const item of pool) {
    if (!item.id.startsWith("db-")) continue;
    const productId = item.id.slice("db-".length);
    if (productId) excludeProductIds.push(productId);
  }

  return { poolHead, tailStart, tailCount, excludeProductIds };
}

/**
 * Paged view over the unified search pool. The full balanced pool is fetched
 * (and cached, exactly as searchProducts does) and then sliced â€” so page 1,
 * page 2, â€¦ always describe the same stable sequence from one search.
 *
 * Truthful total: `total` and `hasMore` come from the exact Supabase match
 * count when the DB leg is live (a slow/failed count resolves 0), falling back
 * to the balanced pool length so the legacy pure-pool behaviour is preserved
 * when the database is unavailable.
 *
 * Beyond the 200-item pool window the pages keep running off the DB-index-level
 * paged leg (`getSearchResultsFromDatabasePaged`), so the complete catalog
 * (10,000+) is reachable page-by-page without loading it into memory and no
 * single provider monopolizes later pages. The tail index is a rank into the
 * pool-excluded DB universe (`resolvePooledPageSelection`), so every page is a
 * successive, duplicate/gap-free portion of the SAME complete matching
 * universe â€” the pool's db rows are excluded by SET (not skipped by count),
 * because the pool is not a discount-prefix and a count-skip re-serves rows
 * already shown.
 */
export async function searchProductsPaged(
  query: string,
  offset: number,
  limit: number = SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
  options?: {
    optimizeForDeviceIntent?: boolean;
    sortBy?: SearchSortMode;
    activeCurrency?: CurrencyCode;
    useFuzzyMatch?: boolean;
    originalQuery?: string;
  }
): Promise<SearchPageResult> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { items: [], total: 0, offset: 0, limit, hasMore: false };
  }
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.floor(limit))
    : SEARCH_ENGINE_DEFAULTS.PAGE_SIZE;

  // The balanced pool and the exact DB count race together so the truthful
  // total never adds latency to the pool fetch. Count resolves 0 on timeout /
  // failure / empty DB â†’ pool.length keeps the historical in-window behaviour.
  // On a DEVICE query the count resolves the guard-passing universe instead of
  // the raw 120K accessory-inclusive match count, so `total`/`hasMore` describe
  // the reachable genuine-device sequence (see database-catalog device legs).
  const deviceIntent =
    options?.optimizeForDeviceIntent === true &&
    analyzeSearchQueryIntent(trimmed).kind === "device";
  const searchCurrency = options?.activeCurrency ?? "USD";
  const useFuzzyMatch = options?.useFuzzyMatch === true;
  const originalQuery = options?.originalQuery?.trim();
  const lock = analyzeBrandSeriesLock(originalQuery, trimmed);
  const deviceLeg = deviceIntent && !lock.hasLock
    ? { query: trimmed, activeCurrency: searchCurrency, originalQuery }
    : undefined;

  const dbModule = import("@/lib/integration/database-catalog");
  const [pool, dbCountP] = await Promise.all([
    searchProducts(
      trimmed,
      SEARCH_ENGINE_DEFAULTS.MAX_DISPLAY_LIMIT,
      { ...options, useFuzzyMatch }
    ),
    dbModule.then((m) =>
      m.countSearchResultsFromDatabase(trimmed, {
        timeoutMs: providerFetchTimeoutMs,
        originalQuery,
        ...(deviceLeg ? { device: deviceLeg } : {}),
      }),
    ),
  ]);
  const dbCount = await dbCountP;
  const total = dbCount > 0 ? dbCount : pool.length;

  // The complete matching universe this pager serves is ONE deterministic
  // sequence, and page offset N is exactly universe position N:
  //
  //   positions [0, pool.length)            â†’ the balanced pool (live + db rows
  //                                            in device-first assemble order)
  //   positions [pool.length, total)        â†’ the discount-ordered DB leg,
  //                                            EXCLUDING the db rows the pool
  //                                            already emitted (by set, not by
  //                                            count â€” the pool is not a
  //                                            discount-prefix of the leg)
  //
  // A page fully inside the pool window is therefore a straight pool slice â€”
  // the pool head is the universe, not a separate capped universe. Only pages
  // reaching past the pool fetch the DB leg, at an EXCLUSION-filtered rank that
  // advances with the offset past the pool, so every page is a successive,
  // duplicate/gap-free portion of the SAME complete matching universe with a
  // truthful total. This keeps the architectural fix (no 200-row cap on
  // reachability, complete catalog paged by normal pagination, eBay untamed,
  // no provider quotas) while removing the count-skip hedge
  // (`dbConsumedInPool`) that repeated rows already shown by the pool.
  if (safeOffset + safeLimit <= pool.length) {
    const page = sliceSearchPage(pool, safeOffset, safeLimit);
    return {
      ...page,
      total,
      hasMore: safeOffset + safeLimit < total,
    };
  }

  // Page reaches past the balanced pool head: take the remaining pool positions
  // [safeOffset, pool.length) as-is (they belong first), then continue the
  // complete universe from the pool-excluded DB leg at rank
  // (safeOffset - pool.length). The DB leg already excludes the pool's db rows
  // by set (WHERE product_id NOT IN poolDbIds), so rank 0 is the true row after
  // the pool in discount order â€” a window can never re-serve a row an earlier
  // page already showed, nor skip a discount-head row the pool never placed.
  const selection = resolvePooledPageSelection(pool, safeOffset, safeLimit);

  const dbPage = await dbModule.then((m) =>
    m.getSearchResultsFromDatabasePaged(
      trimmed,
      selection.tailStart,
      selection.tailCount,
      {
        timeoutMs: providerFetchTimeoutMs,
        excludeProductIds: selection.excludeProductIds,
        originalQuery,
        ...(deviceLeg ? { device: deviceLeg } : {}),
      },
    ),
  );

  // Strict device guard on the DB tail too: `searchProducts` already filters
  // the pool's `dbAsRaw` leg, but the beyond-pool DB leg is fetched fresh here
  // and would otherwise re-import accessory/junk rows on a device query. The
  // device legs already guard their deep window, so this stays an idempotent
  // last-line filter for the non-device tail.
  const tailItems = lock.hasLock
    ? dbPage.items
        .filter((item) => passesBrandLockFilter(item.name, lock))
        .map((item, index) => ({ item, index }))
        .sort((a, b) => {
          if (options?.sortBy === "price") return a.index - b.index;
          const diff =
            brandLockTitleRank(a.item.name, lock) -
            brandLockTitleRank(b.item.name, lock);
          return diff !== 0 ? diff : a.index - b.index;
        })
        .map(({ item }) => item)
    : deviceIntent
      ? dbPage.items.filter((item) =>
          passesStrictDeviceGuard(
            item.name,
            item.price,
            trimmed,
            item.currency,
            searchCurrency,
          ),
        )
      : dbPage.items;

  // Prefer the truthful DB count; if only the paged leg succeeded, trust its
  // exact count; otherwise the pool length keeps the historical behaviour.
  const finalTotal =
    total > 0 ? total : dbPage.total > 0 ? dbPage.total : pool.length;

  const items = [...selection.poolHead, ...tailItems];

  return {
    items,
    total: finalTotal,
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + safeLimit < finalTotal,
  };
}

/** Keep cheapest-offer mapping available for non-search callers. */
export { unifiedToSearchResultItem };
