/**
 * Admitad Publisher API-driven product ingestion.
 *
 * Flow:
 *   1. Authenticate via OAuth (client credentials)
 *   2. Discover connected ad-spaces (websites)
 *   3. Discover programs with product feeds for each website
 *   4. Fetch ALL products from discovered XML feeds (streaming, paginated)
 *   5. Normalize into Zorino's NormalizedCatalogItem schema
 *   6. Save/update into Supabase (products + prices + lowest_prices_today)
 *
 * Deduplication: by feed offer ID (external product id).
 * Rate-limit: built into api.ts (sliding window, 90 req/min).
 * Token refresh: built into auth.ts (auto-refresh before expiry).
 */

import { MAX_HTTP_RESPONSE_BYTES } from "@/lib/memory-guard";
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import type { AdmitadFeedOffer } from "./types";
import type { NormalizedCatalogItem, ProviderOffer } from "@/lib/integration/catalog-types";
import {
  listWebsites,
  listCampaignsForWebsite,
} from "./api";
import { getAccessToken } from "./auth";
import {
  initializeMultiMerchantDiscovery,
  ADMITAD_FEEDS,
  ADMITAD_PROVIDER_ID,
} from "./config";
import { admitadFeedToRawOffer } from "./adapter";
import type { AdmitadMerchantProgram } from "./merchant-discovery";
import {
  CATALOG_COUNTRIES,
  CATALOG_CURRENCIES,
  resolveCatalogCountryForOffer,
} from "@/lib/integration/catalog-scope";

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------------------
// Feed XML streaming parser (reuses logic from feed-fetcher.ts)
// ---------------------------------------------------------------------------

/** Match a single element value, tolerating optional "g:" prefix, CDATA
 *  wrappers, and whitespace/newlines inside the value (common in real feeds). */
function extractTagValue(xml: string, tag: string): string | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Prefer CDATA-wrapped value, then a plain text value that may span lines.
  const cdata = xml.match(
    new RegExp(`<(?:g:)?${escaped}(?:[^>]*)>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</(?:g:)?${escaped}>`),
  );
  if (cdata) return cdata[1].trim();
  const plain = xml.match(
    new RegExp(`<(?:g:)?${escaped}(?:[^>]*)>([^<]*)</(?:g:)?${escaped}>`),
  );
  if (plain) return plain[1].trim();
  return null;
}

function extractTag(xml: string, tag: string): string | null {
  // Try g: namespace first (Google Merchant format), then plain tag.
  return extractTagValue(xml, `g:${tag}`) ?? extractTagValue(xml, tag);
}

/** Pull the first image URL out of a raw description's embedded <img>. */
function imageFromDescription(description: string): string | null {
  if (!description) return null;
  const m = description.match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? m[1].trim() : null;
}

/**
 * Extract a product image from a parsed offer element, trying every standard
 * Admitad feed image tag: Google Merchant (image_link, additional_image_link),
 * plain (image, picture, photo), then any <img> embedded in the description.
 * Returns "" when the feed genuinely carries no image (never fabricates one).
 */
function extractOfferImage(xml: string, description: string): string {
  const candidates = [
    extractTag(xml, "image_link"),
    extractTag(xml, "image"),
    extractTag(xml, "picture"),
    extractTag(xml, "photo"),
    // Google's additional_image_link can carry several space-separated URLs â€”
    // take the first one.
    extractTag(xml, "additional_image_link")?.split(/\s+/)[0],
    imageFromDescription(description),
  ];
  for (const c of candidates) {
    if (c && /^https?:\/\//i.test(c)) return c;
  }
  return "";
}

function parsePriceValue(raw: string): number | null {
  if (!raw) return null;
  // "5.82 USD" â†’ 5.82
  const num = parseFloat(raw.replace(/[^\d.]/g, ""));
  return isNaN(num) || num <= 0 ? null : num;
}

function parseOfferElement(xml: string): AdmitadFeedOffer | null {
  let id: string | null = null;
  let name: string | null = null;
  let priceStr: string | null = null;
  let oldpriceStr: string | null = null;
  let currencyId: string | null = null;
  let url: string | null = null;
  let image: string | null = null;
  let vendor: string | null = null;
  let description: string | null = null;
  let modified_time: string | null = null;

  const offerMatch = xml.match(/<offer\s+id="(\d+)"/);
  if (offerMatch) {
    // Admitad legacy <offer> format
    id = offerMatch[1];
    name = extractTag(xml, "name");
    priceStr = extractTag(xml, "price");
    oldpriceStr = extractTag(xml, "oldprice");
    currencyId = extractTag(xml, "currencyId");
    url = extractTag(xml, "url");
    vendor = extractTag(xml, "vendor");
    description = extractTag(xml, "description");
    // Feeds vary between <g:image_link>, <image>, <picture>, <photo> and
    // <g:additional_image_link> (see extractOfferImage). Recover the first
    // real image the feed provides â€” never fabricate one.
    image = extractOfferImage(xml, description ?? "");
    modified_time = extractTag(xml, "modified_time");
  } else {
    // Google Merchant / Atom <entry> format
    id = extractTag(xml, "id");
    name = extractTag(xml, "title");
    priceStr = extractTag(xml, "price");
    url = extractTag(xml, "link");
    description = extractTag(xml, "description");
    vendor = null;
    image = extractOfferImage(xml, description ?? "");
    oldpriceStr = null;
    modified_time = null;
    // Parse currency from price string like "5.82 USD"
    const priceMatch = priceStr?.match(/([A-Z]{3})$/);
    currencyId = priceMatch ? priceMatch[1] : "USD";
  }

  if (!id || !name || !priceStr) return null;

  const price = parsePriceValue(priceStr);
  if (!price) return null;

  const oldprice =
    oldpriceStr && oldpriceStr !== "None" ? parsePriceValue(oldpriceStr) : null;

  return {
    id,
    name: decodeXmlEntities(name),
    price,
    oldprice: oldprice && !isNaN(oldprice) ? oldprice : null,
    currencyId: currencyId || "USD",
    description: description ? decodeXmlEntities(description) : "",
    vendor: vendor && vendor !== "None" ? decodeXmlEntities(vendor) : "",
    url: url ? decodeXmlEntities(url) : "",
    image: image ? decodeXmlEntities(image) : "",
    modified_time: modified_time || "",
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function fetchFeedStreaming(
  feedUrl: string,
  opts: { timeoutMs?: number; maxOffers?: number } = {},
): Promise<AdmitadFeedOffer[]> {
  const { timeoutMs = 180_000, maxOffers = Infinity } = opts;
  const resp = await fetch(feedUrl, {
    headers: { "User-Agent": "ZorinoBot/2.0-admitad-api" },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!resp.ok) throw new Error(`Feed HTTP ${resp.status}`);
  if (!resp.body) throw new Error("Feed response body is null");

  const declaredLength = Number(resp.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_HTTP_RESPONSE_BYTES) {
    throw new Error(`Admitad feed too large (${declaredLength} bytes)`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  const offers = new Map<string, AdmitadFeedOffer>();
  let buffer = "";
  let bytes = 0;

  const consumeBuffer = () => {
    // Match <offer id="N"...>...</offer> (with optional extra attrs like
    // available="true") and <entry>...</entry> (Google Merchant)
    const offerRegex = /<(?:offer\s+id="\d+"[^>]*|entry)>[\s\S]*?<\/(?:offer|entry)>/g;
    let match;
    while ((match = offerRegex.exec(buffer)) !== null) {
      const offer = parseOfferElement(match[0]);
      if (offer && !offers.has(offer.id)) {
        offers.set(offer.id, offer);
      }
    }
    const lastIncomplete = Math.max(
      buffer.lastIndexOf("<offer"),
      buffer.lastIndexOf("<entry"),
    );
    buffer = lastIncomplete > 0 ? buffer.slice(lastIncomplete) : "";
  };

  try {
    for (;;) {
      // Early exit: stop downloading once the per-feed budget is parsed.
      if (offers.size >= maxOffers) break;
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_HTTP_RESPONSE_BYTES) break;
      buffer += decoder.decode(value, { stream: true });
      consumeBuffer();
    }
  } catch (err) {
    console.warn(
      `[admitad-ingest] feed stream interrupted after ${offers.size} offers:`,
      err instanceof Error ? err.message : err,
    );
  } finally {
    try {
      await reader.cancel();
    } catch {
      // reader already closed
    }
  }

  return Array.from(offers.values()).slice(0, maxOffers);
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

function feedOfferToCatalogItem(
  offer: AdmitadFeedOffer,
  campaignId: number,
  campaignName: string,
  gotolink: string,
  countryCode: string,
): NormalizedCatalogItem | null {
  // Real links only: prefer the feed offer URL; fall back to the program's
  // standard affiliate (gotolink) URL reported by the API. Skip offers that
  // have neither â€” never fabricate a destination.
  const destinationUrl = offer.url || gotolink || "";
  if (!destinationUrl) return null;

  // Phase 5: the offer now enters the canonical spine through the UNIFORM
  // indirect adapter. identity/price/link fields below are read from the
  // adapter's RawOffer, keeping the emitted DB rows byte-identical.
  const raw = admitadFeedToRawOffer(offer, {
    merchantName: campaignName,
    sourceRef: `ingest:${campaignId}:${offer.id}`,
    urlOverride: destinationUrl,
    countryCode,
  });

  const storeSlug = campaignName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

  const discount =
    offer.oldprice && offer.oldprice > offer.price
      ? Math.round(((offer.oldprice - offer.price) / offer.oldprice) * 100)
      : 0;

  const offer_: ProviderOffer = {
    providerId: ADMITAD_PROVIDER_ID,
    storeSlug,
    storeName: campaignName,
    externalId: raw.externalOfferId ?? offer.id,
    price: offer.price,
    originalPrice: offer.oldprice ?? offer.price,
    currency: offer.currencyId,
    countryCode,
    affiliateUrl: raw.affiliateUrl ?? destinationUrl,
    productUrl: raw.productUrl ?? destinationUrl,
    inStock: true,
  };

  return {
    id: `admitad-${campaignId}-${offer.id}`,
    slug: `admitad-${campaignId}-${offer.id}`,
    title: raw.title ?? offer.name,
    imageUrl: offer.image || "",
    emoji: "ðŸ›ï¸",
    categorySlug: "general",
    rating: 0,
    reviewCount: 0,
    countryCode,
    currency: raw.currency ?? offer.currencyId,
    price: raw.price ?? offer.price,
    originalPrice: offer.oldprice ?? offer.price,
    discount,
    discountType: "percentage",
    providerIds: [ADMITAD_PROVIDER_ID],
    offers: [offer_],
    fetchedAt: new Date().toISOString(),
  };
}

import { saveCatalogItemsAs } from "@/lib/integration/catalog-saver";

// ---------------------------------------------------------------------------
// Supabase persistence
// ---------------------------------------------------------------------------

/**
 * Admitad persists through the shared catalog saver with the provider's own
 * store identity. Writes are identical to the previous file-private routine:
 * stores â†’ products â†’ prices â†’ lowest_prices_today (provider = "admitad").
 */
async function saveCatalogItems(items: NormalizedCatalogItem[]): Promise<number> {
  return saveCatalogItemsAs(items, {
    providerId: ADMITAD_PROVIDER_ID,
    batchSize: 100,
    store: {
      slug: "admitad",
      name: "Admitad (Alibaba)",
      nameAr: "Ø£Ø¯Ù…ÙŠØªØ§Ø¯ (Ø¹Ù„ÙŠ Ø¨Ø§Ø¨Ø§)",
      website: "https://admitad.com",
      integrationType: "partner",
      logoUrl: "/stores/alibaba.svg",
      logoInitial: "Ad",
      supportedRegions: [...CATALOG_COUNTRIES],
      supportedCurrencies: [...CATALOG_CURRENCIES],
    },
  });
}

// ---------------------------------------------------------------------------
// Main ingestion pipeline
// ---------------------------------------------------------------------------

export type IngestionResult = {
  authenticated: boolean;
  websitesFound: number;
  programsDiscovered: number;
  feedsWithProducts: number;
  totalProducts: number;
  productsSaved: number;
  /** Real merchant offers mirrored into products + product_offers. */
  globalOffersSaved: number;
  errors: string[];
};

export type AdmitadIngestionOptions = {
  maxFeeds?: number;
  maxProductsPerFeed?: number;
  dryRun?: boolean;
  deadlineMs?: number;
  fullSweep?: boolean;
  feedTimeoutMs?: number;
  feedConcurrency?: number;
};

/** Module-level lock: prevents overlapping ingestion runs in one instance. */
let ingestionRunInProgress = false;

export async function runAdmitadIngestion(
  options: AdmitadIngestionOptions = {},
): Promise<IngestionResult> {
  if (ingestionRunInProgress) {
    return {
      authenticated: false,
      websitesFound: 0,
      programsDiscovered: 0,
      feedsWithProducts: 0,
      totalProducts: 0,
      productsSaved: 0,
      globalOffersSaved: 0,
      errors: ["another ingestion run already in progress"],
    };
  }
  ingestionRunInProgress = true;
  try {
    return await runAdmitadIngestionLocked(options);
  } finally {
    ingestionRunInProgress = false;
  }
}

async function runAdmitadIngestionLocked(
  options: AdmitadIngestionOptions = {},
): Promise<IngestionResult> {
  const {
    maxFeeds = Infinity,
    maxProductsPerFeed = 5000,
    dryRun = false,
    deadlineMs = 240_000,
    fullSweep = false,
    feedTimeoutMs = 180_000,
    feedConcurrency = 1,
  } = options;
  const ingestStartedAt = Date.now();
  const result: IngestionResult = {
    authenticated: false,
    websitesFound: 0,
    programsDiscovered: 0,
    feedsWithProducts: 0,
    totalProducts: 0,
    productsSaved: 0,
    globalOffersSaved: 0,
    errors: [],
  };

  // 1. Authenticate
  console.log("[admitad-ingest] Step 1: Authenticating...");
  try {
    await getAccessToken();
    result.authenticated = true;
  } catch (err) {
    result.errors.push(
      `Auth failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return result;
  }
  console.log("[admitad-ingest] Authentication successful");

  // Initialize the shared multi-merchant discovery registry so ingestion uses
  // the SAME discovered-program set as the live catalog and search connector.
  try {
    await initializeMultiMerchantDiscovery();
  } catch (err) {
    result.errors.push(
      `Discovery init failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 2. Discover websites
  console.log("[admitad-ingest] Step 2: Discovering websites...");
  let websites;
  try {
    websites = await listWebsites();
    result.websitesFound = websites.length;
  } catch (err) {
    result.errors.push(
      `Websites discovery failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return result;
  }

  if (websites.length === 0) {
    result.errors.push("No websites/ad-spaces found for this account");
    return result;
  }
  console.log(`[admitad-ingest] Found ${websites.length} websites`);

  // 3. Build feed candidates from the shared discovery registry (initialized
  // above) â€” the SAME source used by the live catalog and search connector.
  // NOTE: do NOT use the /advcampaigns/website/{id}?has_tool=products filter
  // here; that catalog query is extremely slow and burns the whole function
  // window in retries. The registry lookup is cached and instant.
  console.log("[admitad-ingest] Step 3: Collecting product feeds from discovery registry...");
  type FeedCandidate = {
    campaignId: number;
    campaignName: string;
    gotolink: string;
    feedName: string;
    feedUrl: string;
    /**
     * Real market country for offers from this feed, resolved from the
     * merchant program's declared GEO target / currency (never hardcoded).
     */
    countryCode: string;
  };
  const allFeeds: FeedCandidate[] = [];
  const seenFeedUrls = new Set<string>();
  let merchantPrograms: AdmitadMerchantProgram[] = [];

  const addCandidate = (candidate: FeedCandidate) => {
    if (!candidate.feedUrl || seenFeedUrls.has(candidate.feedUrl)) return;
    seenFeedUrls.add(candidate.feedUrl);
    allFeeds.push(candidate);
  };

  try {
    const { getAdmitadPrograms } = await import("./merchant-discovery");
    merchantPrograms = await getAdmitadPrograms();
    result.programsDiscovered = merchantPrograms.length;

    // Breadth-first: one feed per merchant first, then extra multi-GEO feeds,
    // so a bounded maxFeeds budget covers as many distinct merchants as possible.
    for (const p of merchantPrograms) {
      const urls = (p.feedUrls.length > 0 ? p.feedUrls : p.feedUrl ? [p.feedUrl] : [])
        .map((u) => u?.replace("http://", "https://"))
        .filter((u): u is string => Boolean(u));
      if (urls[0]) {
        addCandidate({
          campaignId: p.campaignId,
          campaignName: p.merchantName,
          gotolink: p.gotolink ?? "",
          feedName: p.merchantName,
          feedUrl: urls[0],
          countryCode: resolveCatalogCountryForOffer({
            geoRestrictions: p.geoRestrictions,
            currency: p.currency,
          }),
        });
      }
    }
    for (const p of merchantPrograms) {
      const urls = (p.feedUrls.length > 0 ? p.feedUrls : p.feedUrl ? [p.feedUrl] : [])
        .map((u) => u?.replace("http://", "https://"))
        .filter((u): u is string => Boolean(u));
      for (const url of urls.slice(1)) {
        addCandidate({
          campaignId: p.campaignId,
          campaignName: p.merchantName,
          gotolink: p.gotolink ?? "",
          feedName: p.merchantName,
          feedUrl: url,
          countryCode: resolveCatalogCountryForOffer({
            geoRestrictions: p.geoRestrictions,
            currency: p.currency,
          }),
        });
      }
    }
    console.log(
      `[admitad-ingest] registry supplied ${allFeeds.length} feeds from ${merchantPrograms.length} active merchant programs`,
    );
  } catch (err) {
    result.errors.push(
      `Registry lookup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (allFeeds.length === 0) {
    // Fallback: direct UNFILTERED campaign listing (proven fast, ~2 requests).
    for (const website of websites) {
      try {
        const campaigns = await listCampaignsForWebsite(website.id);
        result.programsDiscovered += campaigns.length;

        for (const campaign of campaigns) {
          if (!campaign.feeds_info?.length) continue;
          for (const feed of campaign.feeds_info) {
            const feedUrl = feed.xml_link?.replace("http://", "https://");
            if (!feedUrl) continue;
            addCandidate({
              campaignId: campaign.id,
              campaignName: campaign.name,
              gotolink: campaign.gotolink || "",
              feedName: feed.name || campaign.name,
              feedUrl,
              countryCode: resolveCatalogCountryForOffer({
                geoRestrictions: (campaign.regions ?? []).map((r) => r.region),
                currency: campaign.currency,
              }),
            });
          }
        }
      } catch (err) {
        result.errors.push(
          `Programs for website ${website.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // Exclude the legacy static env feed(s): ADMITAD_FEED_URL serves a stale
  // hand-seeded product list, not real program data. Real products come
  // exclusively from Publisher-API-discovered campaigns.
  const legacyEnvUrls = new Set(ADMITAD_FEEDS.map((f) => f.feedUrl));
  const beforeExclusion = allFeeds.length;
  const candidateFeeds = allFeeds.filter((f) => !legacyEnvUrls.has(f.feedUrl));
  if (candidateFeeds.length < beforeExclusion) {
    console.log(
      `[admitad-ingest] excluded ${beforeExclusion - candidateFeeds.length} legacy static env feed(s) (stale seed list)`,
    );
  }

  console.log(
    `[admitad-ingest] Found ${candidateFeeds.length} feeds across ${result.programsDiscovered} programs`,
  );

  if (candidateFeeds.length === 0) {
    result.errors.push("No product feeds discovered from any connected program");
    return result;
  }

  // 4. Fetch products from each feed (bounded: per-feed cap + global deadline)
  console.log("[admitad-ingest] Step 4: Fetching products from feeds...");
  const allItems: NormalizedCatalogItem[] = [];
  const seenOfferIds = new Set<string>();

  const { readAdmitadFeedCursor, advanceAdmitadFeedCursor, rotateFeeds } =
    await import("./feed-rotation");
  const feedOffset = fullSweep ? 0 : await readAdmitadFeedCursor();
  const feedsToFetch = fullSweep
    ? candidateFeeds
    : rotateFeeds(candidateFeeds, feedOffset, maxFeeds);
  console.log(
    `[admitad-ingest] ${fullSweep ? "full sweep" : `feed rotation offset=${feedOffset}`} of ${candidateFeeds.length} → fetching ${feedsToFetch.length} feed(s)`,
  );

  type FeedToIngest = (typeof feedsToFetch)[number];

  const ingestFeed = async (candidate: FeedToIngest, fi: number): Promise<void> => {
    if (fi > 0 && Date.now() - ingestStartedAt > deadlineMs) return;

    console.log(
      `[admitad-ingest] Feed ${fi + 1}/${feedsToFetch.length}: "${candidate.feedName}" from "${candidate.campaignName}"...`,
    );

    try {
      const offers = await fetchFeedStreaming(candidate.feedUrl, {
        timeoutMs: feedTimeoutMs,
        maxOffers: Math.min(maxProductsPerFeed + 50, maxProductsPerFeed * 2),
      });
      if (offers.length > 0) result.feedsWithProducts++;

      let feedCount = 0;
      for (const offer of offers.slice(0, maxProductsPerFeed)) {
        const offerKey = `${candidate.campaignId}:${offer.id}`;
        if (seenOfferIds.has(offerKey)) continue;

        const item = feedOfferToCatalogItem(
          offer,
          candidate.campaignId,
          candidate.campaignName,
          candidate.gotolink,
          candidate.countryCode,
        );
        if (!item) continue;

        seenOfferIds.add(offerKey);
        allItems.push(item);
        feedCount++;
      }

      result.totalProducts += feedCount;
      console.log(
        `[admitad-ingest] Feed "${candidate.feedName}": ${feedCount} unique products (${Date.now() - ingestStartedAt}ms elapsed)`,
      );
    } catch (err) {
      result.errors.push(
        `Feed "${candidate.feedName}" fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  if (fullSweep) {
    await mapWithConcurrency(feedsToFetch, feedConcurrency, ingestFeed);
    if (Date.now() - ingestStartedAt > deadlineMs) {
      result.errors.push(
        `Deadline ${deadlineMs}ms reached during full sweep after ${feedsToFetch.length} feed(s)`,
      );
    }
  } else {
    for (let fi = 0; fi < feedsToFetch.length; fi++) {
      const candidate = feedsToFetch[fi]!;
      if (fi > 0 && Date.now() - ingestStartedAt > deadlineMs) {
        result.errors.push(
          `Deadline ${deadlineMs}ms reached — stopping after ${fi}/${feedsToFetch.length} feeds`,
        );
        break;
      }
      await ingestFeed(candidate, fi);
    }
  }

  console.log(`[admitad-ingest] Total unique products: ${result.totalProducts}`);

  // Advance the rotation cursor by the window we just attempted so the NEXT
  // run covers the following merchants. Best-effort; never blocks the save.
  if (!dryRun && !fullSweep) {
    await advanceAdmitadFeedCursor(feedsToFetch.length);
  }

  // 5. Save to database
  if (dryRun) {
    console.log("[admitad-ingest] DRY RUN â€” skipping DB save");
    result.productsSaved = result.totalProducts;
    return result;
  }

  console.log("[admitad-ingest] Step 5: Saving to database...");
  try {
    result.productsSaved = await saveCatalogItems(allItems);
    console.log(`[admitad-ingest] Saved ${result.productsSaved} products to database`);
  } catch (err) {
    result.errors.push(
      `DB save failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Mirror the same real merchant offers into the global multi-store schema
  // (products.global_sku + product_offers). Additive and deadline-bounded so
  // it can never extend the ingestion run past its cron budget.
  if (allItems.length > 0) {
    try {
      const { createSupabaseServiceClient } = await import("@/lib/supabase/server");
      const supabase = createSupabaseServiceClient();
      if (!supabase) throw new Error("Supabase service client unavailable");
      const { syncAdmitadItemsToGlobalSchema } = await import("./global-catalog");
      const global = await syncAdmitadItemsToGlobalSchema(supabase, allItems, {
        deadlineAt: Math.min(ingestStartedAt + deadlineMs, Date.now() + 10_000),
      });
      result.globalOffersSaved = global.offersUpserted;
      if (global.failed > 0 || global.skipped > 0) {
        result.errors.push(
          `Global schema: ${global.offersUpserted} offers, ${global.skipped} skipped, ${global.failed} failed (${global.stoppedReason})`,
        );
      }
      console.log(
        `[admitad-ingest] Global schema: ${global.offersUpserted} merchant offers (${global.failed} failed, ${global.skipped} skipped, ${global.stoppedReason})`,
      );
    } catch (err) {
      result.errors.push(
        `Global schema save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Surface all active discovered Admitad merchant programs as real `stores`
  // rows (name/site/geo/currency from the Admitad Publisher API), even when a
  // specific run yields no products for some campaigns.
  if (merchantPrograms.length > 0) {
    try {
      const { syncMerchantStores } = await import("./merchant-stores");
      const merchantsSynced = await syncMerchantStores(allItems, merchantPrograms);
      console.log(`[admitad-ingest] Synced ${merchantsSynced} real merchant stores`);
    } catch (err) {
      result.errors.push(
        `Merchant store sync failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}
