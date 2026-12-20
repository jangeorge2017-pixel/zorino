import {
  MAX_HTTP_RESPONSE_BYTES,
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
} from "@/lib/memory-guard";
import type { AdmitadFeedOffer } from "./types";
import { getAllAdmitadFeeds, FEED_CACHE_TTL_MS } from "./config";

type CachedFeed = {
  offers: AdmitadFeedOffer[];
  fetchedAt: number;
};

const feedCache = new Map<string, CachedFeed>();
const FEED_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;
const EFFECTIVE_FEED_TTL_MS = Math.min(FEED_CACHE_TTL_MS, MEMORY_CACHE_TTL_MS);

function setCachedFeed(slug: string, feed: CachedFeed): void {
  if (!feedCache.has(slug) && feedCache.size >= FEED_CACHE_MAX_ENTRIES) {
    const oldestSlug = feedCache.keys().next().value;
    if (oldestSlug !== undefined) feedCache.delete(oldestSlug);
  }
  feedCache.set(slug, feed);
}

/** Test-only override for the per-feed downloader (deterministic, no network). */
let feedFetchOverride:
  | ((
      feedUrl: string,
      opts: { timeoutMs?: number; maxOffers?: number },
    ) => Promise<AdmitadFeedOffer[]>)
  | null = null;

export function setAdmitadFeedFetchForTests(
  impl:
    | ((
        feedUrl: string,
        opts: { timeoutMs?: number; maxOffers?: number },
      ) => Promise<AdmitadFeedOffer[]>)
    | null,
): void {
  feedFetchOverride = impl;
}

/** Reset the feed-fetcher caches and test seams (test-only). */
export function resetAdmitadFeedFetcherForTests(): void {
  feedCache.clear();
  feedFetchOverride = null;
}

/** Current per-feed downloader — the live fetch or the deterministic override. */
function downloadFeed(
  feedUrl: string,
  opts: { timeoutMs?: number; maxOffers?: number },
): Promise<AdmitadFeedOffer[]> {
  const impl = feedFetchOverride ?? fetchFeedOffersFromUrl;
  return impl(feedUrl, opts);
}

/** Check if any feed has been loaded into memory (non-blocking). */
export function isAdmitadFeedReady(): boolean {
  for (const cached of feedCache.values()) {
    if (Date.now() - cached.fetchedAt < EFFECTIVE_FEED_TTL_MS) {
      return true;
    }
  }
  return false;
}

/** Default bounds for the live catalog/search path (overridable via env).
 *  One feed per real Admitad merchant program (best effort within the
 *  deadline) so the live feed surfaces EVERY real merchant, not just a small
 *  first slice — without this the homepage/search collapse to a few stores. */
const DEFAULT_MAX_FEEDS = Number(process.env.ADMITAD_CATALOG_MAX_FEEDS ?? 100);
const DEFAULT_MAX_PRODUCTS_PER_FEED = Number(
  process.env.ADMITAD_CATALOG_MAX_PRODUCTS_PER_FEED ?? 300,
);
const DEFAULT_TIMEOUT_PER_FEED_MS = 20_000;
const DEFAULT_DEADLINE_MS = 25_000;

export type FeedFetchOptions = {
  maxFeeds?: number;
  maxProductsPerFeed?: number;
  timeoutPerFeedMs?: number;
  deadlineMs?: number;
};

/** Match a single element value, tolerating optional "g:" prefix, CDATA
 *  wrappers, and whitespace/newlines inside the value (common in real feeds). */
function extractTagValue(xml: string, tag: string): string | null {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    // Google's additional_image_link can carry several space-separated URLs —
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
    id = offerMatch[1];
    name = extractTag(xml, "name");
    priceStr = extractTag(xml, "price");
    oldpriceStr = extractTag(xml, "oldprice");
    currencyId = extractTag(xml, "currencyId");
    url = extractTag(xml, "url");
    vendor = extractTag(xml, "vendor");
    description = extractTag(xml, "description");
    modified_time = extractTag(xml, "modified_time");
    // Feeds vary between <g:image_link>, <image>, <picture>, <photo> and
    // <g:additional_image_link> (see extractOfferImage). Recover the first
    // real image the feed provides — never fabricate one.
    image = extractOfferImage(xml, description ?? "");
  } else {
    id = extractTag(xml, "id");
    name = extractTag(xml, "title");
    priceStr = extractTag(xml, "price");
    url = extractTag(xml, "link");
    description = extractTag(xml, "description");
    image = extractOfferImage(xml, description ?? "");
    const priceMatch = priceStr?.match(/([A-Z]{3})$/);
    currencyId = priceMatch ? priceMatch[1] : "USD";
  }

  if (!id || !name || !priceStr) return null;
  const price = parsePriceValue(priceStr);
  if (!price) return null;
  const oldprice = oldpriceStr && oldpriceStr !== "None" ? parsePriceValue(oldpriceStr) : null;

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

/**
 * Streaming XML fetch with EARLY EXIT: stops reading (and downloading) as soon
 * as maxOffers offers have been parsed, and returns partial data when the
 * request times out mid-stream. Partial data is still real provider data.
 */
export async function fetchFeedOffersFromUrl(
  feedUrl: string,
  opts: { timeoutMs?: number; maxOffers?: number } = {},
): Promise<AdmitadFeedOffer[]> {
  const { timeoutMs = 30_000, maxOffers = Infinity } = opts;

  const response = await fetch(feedUrl, {
    headers: { "User-Agent": "ZorinoBot/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`Admitad feed HTTP ${response.status}`);
  }
  if (!response.body) {
    throw new Error("Admitad feed: response body is null");
  }

  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_HTTP_RESPONSE_BYTES) {
    throw new Error(`Admitad feed too large (${declaredLength} bytes)`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const offers = new Map<string, AdmitadFeedOffer>();
  let buffer = "";
  let bytes = 0;

  const consumeBuffer = () => {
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
      `[admitad] feed stream interrupted after ${offers.size} offers:`,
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

/**
 * Bounded multi-feed fetch shared by the live catalog pre-warm and the search
 * connector. Uses ONLY discovered merchant-program feeds (real program data).
 * Each feed is capped at maxProductsPerFeed and the whole run respects a wall
 * clock deadline so pages stay responsive even on a cold cache.
 */
export async function fetchAdmitadFeedProducts(
  options: FeedFetchOptions = {},
): Promise<
  { offers: AdmitadFeedOffer[]; feedName: string; feedSlug: string }[]
> {
  const maxFeeds = options.maxFeeds ?? DEFAULT_MAX_FEEDS;
  const maxProductsPerFeed =
    options.maxProductsPerFeed ?? DEFAULT_MAX_PRODUCTS_PER_FEED;
  const timeoutPerFeedMs = options.timeoutPerFeedMs ?? DEFAULT_TIMEOUT_PER_FEED_MS;
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;

  // Real-data only: discovered merchant programs exclusively. When discovery
  // is unavailable this returns [] and the DB catalog still supplies items.
  const feeds = await getAllAdmitadFeeds();
  const candidates = feeds.slice(0, maxFeeds);

  // Fix 11: parallel multi-feed fan-out. The feeds used to be downloaded
  // serially, so a cold cache paid the full serial ~N feed-download time and
  // regularly lost the caller's deadline race (Search 8s fan-out, homepage 5s
  // catalog budget, PDP 8s) — leaving Admitad absent from cold results. Now
  // every feed download starts concurrently, each bounded by the SAME per-feed
  // timeout and the shared wall-clock deadline, so the whole run can never
  // exceed `deadlineMs`. Results keep the feed order, cached feeds resolve
  // instantly, and a failed feed is skipped — failure isolation preserved.
  const perFeedTimeoutMs = Math.min(timeoutPerFeedMs, deadlineMs);
  const results: (
    | { offers: AdmitadFeedOffer[]; feedName: string; feedSlug: string }
    | null
  )[] = new Array(candidates.length).fill(null);

  await Promise.all(
    candidates.map(async (feed, index) => {
      const cached = feedCache.get(feed.slug);
      if (cached && Date.now() - cached.fetchedAt < EFFECTIVE_FEED_TTL_MS) {
        results[index] = {
          offers: cached.offers,
          feedName: feed.name,
          feedSlug: feed.slug,
        };
        return;
      }

      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

      try {
        console.log(
          `[admitad] fetching feed "${feed.name}" from URL (budget ${maxProductsPerFeed})...`,
        );
        // Hard per-feed wall-clock guard: even if the underlying downloader
        // stalls, the whole run can never exceed the shared deadline. The
        // timer is cleared on settle so a fast run doesn't leave a pending
        // timer keeping a serverless function alive past its response.
        const capped = await Promise.race([
          downloadFeed(feed.feedUrl, {
            timeoutMs: perFeedTimeoutMs,
            maxOffers: maxProductsPerFeed,
          }),
          new Promise<never>((_resolve, reject) => {
            deadlineTimer = setTimeout(
              () =>
                reject(
                  new Error(
                    `Admitad feed "${feed.name}" exceeded ${perFeedTimeoutMs}ms budget`,
                  ),
                ),
              perFeedTimeoutMs,
            );
          }),
        ]);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        console.log(`[admitad] feed "${feed.name}": ${capped.length} products`);

        setCachedFeed(feed.slug, { offers: capped, fetchedAt: Date.now() });
        results[index] = {
          offers: capped,
          feedName: feed.name,
          feedSlug: feed.slug,
        };
      } catch (error) {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        console.error(
          `[admitad] feed "${feed.name}" fetch failed:`,
          error instanceof Error ? error.message : error,
        );
        // Real-data only: never fall back to mock products. A failed feed is
        // skipped; remaining feeds and the database catalog still supply items.
      }
    }),
  );

  // Stable output order (feed order), skipping failed/nulled slots.
  return results.filter(
    (r): r is { offers: AdmitadFeedOffer[]; feedName: string; feedSlug: string } =>
      r !== null,
  );
}
