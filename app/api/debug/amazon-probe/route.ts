import { NextResponse } from "next/server";
import crypto from "node:crypto";
import {
  isAmazonDirectEnabled,
  isAmazonConfigured,
  getAmazonCredentialStatus,
} from "@/lib/integrations/amazon";
import { isAmazonScraperAvailable } from "@/lib/integrations/amazon-scraper";
import {
  fetchAmazonProductScraper,
  fetchAmazonSearchScraper,
} from "@/lib/integrations/amazon-scraper";
import { hydrateIntegrationCredentials } from "@/lib/integration/credentials";
import { amazonSearchConnector } from "@/lib/search/connectors/amazon";
import { isWebSupabaseOnly } from "@/lib/sync/config";

export async function GET(request: Request) {
  if (isWebSupabaseOnly()) {
    return NextResponse.json({
      ok: true,
      mode: "web-supabase-only",
      skipped: "Live provider probing runs in GitHub Actions; web service serves Supabase reads only.",
    });
  }

  const url = new URL(request.url);
  const expectedToken = process.env.AMAZON_PROBE_TOKEN;
  const providedToken = request.headers.get("x-amazon-probe-token") ?? "";
  const expected = Buffer.from(expectedToken ?? "");
  const provided = Buffer.from(providedToken);
  if (
    !expectedToken ||
    expected.length !== provided.length ||
    !crypto.timingSafeEqual(expected, provided)
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await hydrateIntegrationCredentials();

  const query = (url.searchParams.get("q")?.trim() || "iPhone 15").slice(0, 120);

  const status = {
    directEnabled: isAmazonDirectEnabled(),
    amazonConfigured: isAmazonConfigured(),
    amazonStatus: getAmazonCredentialStatus(),
    scraper: {
      available: isAmazonScraperAvailable(),
      engine: process.env.AMAZON_SCRAPER_ENGINE ?? "http",
      disabled: process.env.AMAZON_SCRAPER_DISABLED ?? "0",
    },
    envPresent: {
      AMAZON_DIRECT_ENABLE: Boolean(process.env.AMAZON_DIRECT_ENABLE),
      AMAZON_CREATORS_CLIENT_ID: Boolean(process.env.AMAZON_CREATORS_CLIENT_ID),
      AMAZON_CREATORS_CLIENT_SECRET: Boolean(process.env.AMAZON_CREATORS_CLIENT_SECRET),
    },
  };

  const results: Record<string, unknown> = { status };

  try {
    const listings = await amazonSearchConnector.search(query, { targetFetch: 10, maxPages: 1 });
    results.searchResults = {
      count: listings.length,
      items: listings.slice(0, 10).map((l) => ({
        provider: l.providerId,
        title: l.title,
        price: l.price,
        currency: l.currency,
        image: l.imageUrl.slice(0, 120),
        url: l.productUrl,
      })),
    };
  } catch (err) {
    results.searchResults = { error: "Probe failed" };
  }

  try {
    const scraperSearch = await fetchAmazonSearchScraper(query, "amazon-storefront");
    results.scraperSearch = {
      count: scraperSearch.length,
      items: scraperSearch.slice(0, 10).map((p) => ({
        asin: p.asin,
        title: p.title,
        price: p.price,
        currency: p.currency,
      })),
    };
  } catch (err) {
    results.scraperSearch = { error: "Probe failed" };
  }

  try {
    const scraperSearchEg = await fetchAmazonSearchScraper(query, "amazon-eg");
    results.scraperSearchEg = {
      count: scraperSearchEg.length,
      items: scraperSearchEg.slice(0, 10).map((p) => ({
        asin: p.asin,
        title: p.title,
        price: p.price,
        currency: p.currency,
      })),
    };
  } catch (err) {
    results.scraperSearchEg = { error: "Probe failed" };
  }

  // Datacenter-IP diagnostic: does Amazon even serve its homepage to this
  // function's egress IP, and does a cookie-warmed follow-up search differ?
  results.egress = await (async () => {
    try {
      const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36`;
      const home = await fetch("https://www.amazon.com/", {
        headers: { "User-Agent": ua, "Accept-Language": "en-US,en;q=0.9" },
        redirect: "follow",
        signal: AbortSignal.timeout(30_000),
      });
      const cookieHeader = home.headers.getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const cookieWarmed = await fetch(
        "https://www.amazon.com/s?k=iphone+15&ref=nb_sb_noss",
        {
          headers: {
            "User-Agent": ua,
            "Accept-Language": "en-US,en;q=0.9",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          redirect: "follow",
          signal: AbortSignal.timeout(30_000),
        },
      );
      const warmed = await cookieWarmed.text();
      return {
        homeStatus: home.status,
        cookieCount: cookieHeader.split(";").filter(Boolean).length,
        warmedStatus: cookieWarmed.status,
        warmedLen: warmed.length,
        warmedTitle: warmed.match(/<title>([^<]*)<\/title>/)?.[1] ?? "",
        warmedHasResults: warmed.includes("s-search-result"),
      };
    } catch (err) {
      return { error: "Probe failed" };
    }
  })();

  try {
    const scraperProduct = await fetchAmazonProductScraper("B0CMSYHFCF", "amazon-storefront");
    results.scraperProduct = scraperProduct
      ? { ok: true, title: scraperProduct.title, price: scraperProduct.price, inStock: scraperProduct.inStock }
      : { ok: false, reason: "null/empty" };
  } catch (err) {
    results.scraperProduct = { error: "Probe failed" };
  }

  return NextResponse.json(results);
}