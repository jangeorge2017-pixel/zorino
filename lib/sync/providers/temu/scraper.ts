import { createRequire } from "node:module";
import {
  isUsableRemoteProductImageUrl,
  normalizeProductImageUrl,
} from "@/lib/images/product-image";
import type { RawProviderListing } from "@/lib/search/types";

const nodeRequire = createRequire(process.cwd() + "/package.json");
const STORE_URL = "https://www.temu.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

const SCRAPE_SCRIPT = String.raw`(() => {
  const candidates = [];
  const seen = new Set();

  const textOf = (value) => {
    if (typeof value === "string" || typeof value === "number") return String(value).trim();
    return "";
  };
  const pick = (record, keys) => {
    for (const key of keys) {
      const value = record[key];
      if (value !== undefined && value !== null && value !== "") return value;
    }
    return undefined;
  };
  const pushCandidate = (candidate) => {
    const id = textOf(candidate.id);
    if (!id || seen.has(id)) return;
    seen.add(id);
    candidates.push(candidate);
  };
  const extractBalanced = (source, marker) => {
    const markerIndex = source.indexOf(marker);
    if (markerIndex < 0) return null;
    const start = source.indexOf("{", markerIndex + marker.length);
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
      const char = source[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === "\"") {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(start, i + 1));
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  };
  const priceFromText = (value) => {
    const match = value.replace(/\s+/g, " ").match(/(?:EGP|LE|£|\$)?\s*([0-9][0-9,.]*)/i);
    return match && match[1] ? match[1].replace(/,/g, "") : "";
  };
  const collect = (value, depth) => {
    if (value == null || depth > 14 || candidates.length >= 500) return;
    if (Array.isArray(value)) {
      for (const child of value) collect(child, depth + 1);
      return;
    }
    if (typeof value !== "object") return;
    const record = value;
    const id = textOf(pick(record, ["goodsId", "goods_id", "productId", "product_id", "spuId", "id"]));
    const title = textOf(pick(record, ["goodsName", "goods_name", "title", "name", "productName"]));
    const priceInfo = record.priceInfo && typeof record.priceInfo === "object" ? record.priceInfo : record;
    const price = pick(priceInfo, ["price", "salePrice", "minOnSalePrice", "priceValue", "formattedPrice"]);
    if (id && title.length >= 5 && price !== undefined) {
      const originalPrice = pick(priceInfo, ["marketPrice", "originalPrice", "listPrice", "wasPrice"]);
      pushCandidate({
        id,
        title,
        price: textOf(price) || (typeof price === "number" ? price : ""),
        originalPrice: textOf(originalPrice) || undefined,
        imageUrl: textOf(pick(record, ["hdThumbUrl", "thumbUrl", "goodsImage", "imageUrl", "image", "src"])),
        productUrl: textOf(pick(record, ["linkUrl", "productUrl", "goodsUrl", "url", "href"])),
      });
    }
    for (const child of Object.values(record)) {
      if (child !== null && typeof child === "object") collect(child, depth + 1);
    }
  };

  collect(window.rawData, 0);
  if (typeof window.rawData === "string") {
    try {
      collect(JSON.parse(window.rawData), 0);
    } catch {}
  }

  const scripts = Array.from(document.querySelectorAll("script"));
  for (const script of scripts) {
    const source = script.textContent || "";
    if (!/goodsId|goods_id|goodsName|goods_name/.test(source)) continue;
    const trimmed = source.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        collect(JSON.parse(trimmed), 0);
      } catch {}
    }
    collect(extractBalanced(source, "window.rawData"), 0);
    collect(extractBalanced(source, "window.rawData ="), 0);
    collect(extractBalanced(source, "__NEXT_DATA__"), 0);
  }

  const cardNodes = Array.from(
    document.querySelectorAll("a[href*='goods_id='], a[href*='goods.html'], [data-goods-id], [goods-id]"),
  );
  for (const node of cardNodes.slice(0, 400)) {
    const anchor = node.tagName === "A" ? node : node.querySelector("a");
    const href = anchor ? anchor.getAttribute("href") || "" : "";
    const searchId = href ? new URL(href, location.origin).searchParams.get("goods_id") : null;
    const id = node.getAttribute("data-goods-id") || node.getAttribute("goods-id") || searchId || "";
    if (!id) continue;
    const container = node.parentElement && node.parentElement.parentElement ? node.parentElement.parentElement : node;
    const image = container.querySelector("img") || node.querySelector("img");
    const imageUrl = image
      ? image.getAttribute("src") ||
        image.getAttribute("data-src") ||
        image.getAttribute("data-lazy-src") ||
        (image.getAttribute("srcset") || "").split(" ")[0] ||
        ""
      : "";
    const title =
      image && image.getAttribute("alt") ||
      node.getAttribute("title") ||
      (container.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180);
    const priceText = Array.from(container.querySelectorAll("*"))
      .map((element) => (element.textContent || "").replace(/\s+/g, " ").trim())
      .find((text) => text.length > 0 && text.length < 80 && /\d/.test(text));
    pushCandidate({
      id,
      title,
      price: priceFromText(priceText || ""),
      imageUrl,
      productUrl: href,
    });
  }

  const title = document.title || "";
  const bodyText = (document.body && document.body.innerText || "").slice(0, 2500);
  const meaningfulLength = bodyText.replace(/[\s\u200b-\u200d\ufeff]/g, "").length;
  const challenge =
    /captcha|challenge|verify you are human|are you a robot|access denied|just a moment|unusual traffic|sign in|log in|login|تسجيل الدخول/i.test(title + " " + bodyText) ||
    /\/login\.html/i.test(location.href) ||
    meaningfulLength < 40;
  return { candidates, challenge, title };
})()`;

type ProxyLike = {
  server: string;
  username?: string;
  password?: string;
};

type RouteLike = {
  request(): { resourceType(): string };
  abort(): Promise<void>;
  continue(): Promise<void>;
};

type NavigationResponseLike = {
  status(): number;
  url(): string;
};

type PageLike = {
  addInitScript(script: string): Promise<void> | void;
  goto(url: string, options?: Record<string, unknown>): Promise<NavigationResponseLike | null>;
  route(
    pattern: string,
    handler: (route: RouteLike) => void | Promise<void>,
  ): Promise<void>;
  evaluate<T>(expression: string | (() => T)): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  close(): Promise<void>;
};

type ContextLike = {
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
};

type BrowserLike = {
  isConnected(): boolean;
  newContext(options?: Record<string, unknown>): Promise<ContextLike>;
  close(): Promise<void>;
};

type PlaywrightLike = {
  chromium: {
    launch(options?: Record<string, unknown>): Promise<BrowserLike>;
  };
};

type ScrapedCandidate = {
  id?: string;
  title?: string;
  price?: string | number;
  originalPrice?: string | number;
  imageUrl?: string;
  productUrl?: string;
};

type ScrapeResult = {
  candidates: ScrapedCandidate[];
  challenge: boolean;
  title: string;
};

export type TemuScrapeOutcome = {
  listings: RawProviderListing[];
  challenge: boolean;
  title: string;
};

function diagnosticsEnabled(): boolean {
  return process.env.SYNC_DIAGNOSTICS === "1";
}

function proxyEnvValue(): string {
  return (
    process.env.TEMU_PROXY_URL?.trim() ||
    process.env.SCRAPER_PROXY_URL?.trim() ||
    ""
  );
}

function buildProxy(): { proxy?: ProxyLike; raw: string } {
  const raw = proxyEnvValue();
  if (!raw) return { raw };

  try {
    const withProtocol = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
    const parsed = new URL(withProtocol);
    const server = `${parsed.protocol}//${parsed.host}`;
    const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    return {
      raw,
      proxy: {
        server,
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
      },
    };
  } catch {
    console.warn("[temu-scraper] proxy URL is invalid; continuing without proxy");
    return { raw };
  }
}

function redactProxy(message: string, proxy: string): string {
  if (!proxy) return message;
  return message.split(proxy).join("[proxy]").slice(0, 300);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function cleanText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function cleanTitle(value: unknown): string {
  return cleanText(value)
    .replace(/^(?:EGP|LE|£|\$)\s*/i, "")
    .replace(/\s*\|\s*Temu\s*$/i, "")
    .slice(0, 180)
    .trim();
}

function parseNumericPrice(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  const text = cleanText(value).replace(/[^\d.,]/g, "").replace(/,(?=\d{3}(\D|$))/g, "");
  const match = text.match(/\d+(?:\.\d{1,2})?/);
  const parsed = match ? Number(match[0]) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function absoluteUrl(value: unknown, fallback = ""): string {
  const text = cleanText(value);
  if (!text) return fallback;
  try {
    if (text.startsWith("//")) return `https:${text}`;
    return new URL(text, STORE_URL).toString();
  } catch {
    return fallback;
  }
}

function isTemuProductUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      /(^|\.)temu\.com$/i.test(parsed.hostname) &&
      /goods_id=|goods\.html|\/product\//i.test(`${parsed.pathname}${parsed.search}`)
    );
  } catch {
    return false;
  }
}

function computeDiscount(price: number, originalPrice: number): number {
  if (!Number.isFinite(originalPrice) || originalPrice <= price) return 0;
  return Math.max(0, Math.min(100, Math.round(((originalPrice - price) / originalPrice) * 100)));
}

function toRawListing(candidate: ScrapedCandidate): RawProviderListing | null {
  const externalId = cleanText(candidate.id).replace(/\s+/g, "");
  const title = cleanTitle(candidate.title);
  if (!externalId || title.length < 5) return null;
  if (/captcha|challenge|verify you are human|are you a robot/i.test(title)) return null;

  const price = parseNumericPrice(candidate.price);
  if (price <= 0) return null;

  const candidateUrl = absoluteUrl(candidate.productUrl);
  const productUrl = isTemuProductUrl(candidateUrl)
    ? candidateUrl
    : `${STORE_URL}/goods.html?goods_id=${encodeURIComponent(externalId)}`;
  if (!isTemuProductUrl(productUrl)) return null;

  const imageUrl = normalizeProductImageUrl(absoluteUrl(candidate.imageUrl));
  if (!isUsableRemoteProductImageUrl(imageUrl)) return null;

  const parsedOriginal = parseNumericPrice(candidate.originalPrice ?? candidate.price);
  const originalPrice = parsedOriginal > price ? parsedOriginal : price;

  return {
    providerId: "temu",
    externalId,
    title,
    imageUrl,
    price,
    originalPrice,
    discount: computeDiscount(price, originalPrice),
    currency: "EGP",
    storeName: "Temu",
    category: "",
    rating: 0,
    reviewCount: 0,
    inStock: true,
    productUrl,
    countryCode: "EG",
  };
}

async function scrapeSearchPage(
  query: string,
  signal?: AbortSignal,
): Promise<TemuScrapeOutcome> {
  await sleep(1500 + Math.random() * 2000, signal);
  if (signal?.aborted) {
    return { listings: [], challenge: false, title: "" };
  }

  const { proxy, raw } = buildProxy();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  const playwright = nodeRequire("playwright") as PlaywrightLike;
  const browser = await playwright.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    ...(proxy ? { proxy } : {}),
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-background-networking",
      "--disable-extensions",
      "--disable-blink-features=AutomationControlled",
    ],
  });

  let context: ContextLike | undefined;
  let page: PageLike | undefined;

  try {
    context = await browser.newContext({
      userAgent: USER_AGENT,
      locale: "en-US",
      timezoneId: "Africa/Cairo",
      viewport: { width: 1366, height: 768 },
      extraHTTPHeaders: {
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Upgrade-Insecure-Requests": "1",
        "Cache-Control": "no-cache",
        Referer: `${STORE_URL}/eg-en/`,
      },
    });
    page = await context.newPage();
    await page.addInitScript(`
      Object.defineProperty(navigator, "webdriver", { configurable: true, get: () => false });
      Object.defineProperty(Object.getPrototypeOf(navigator), "webdriver", { configurable: true, get: () => false });
      Object.defineProperty(navigator, "languages", { configurable: true, get: () => ["en-US", "en"] });
      Object.defineProperty(navigator, "plugins", { configurable: true, get: () => [] });
    `);
    await page.route("**/*", (route) => {
      const type = route.request().resourceType();
      if (type === "image" || type === "font" || type === "media") return route.abort();
      return route.continue();
    });

    const url = `${STORE_URL}/search_result.html?search_key=${encodeURIComponent(query)}`;
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 20_000,
    });
    await page.waitForTimeout(4000);
    await page.evaluate("window.scrollTo(0, 1200)");
    await page.waitForTimeout(1500);

    const result = await page.evaluate<ScrapeResult>(SCRAPE_SCRIPT);

    const listings = result.challenge
      ? []
      : result.candidates
        .map(toRawListing)
        .filter((listing): listing is RawProviderListing => listing !== null);

    if (result.challenge) {
      console.warn(
        `[temu-scraper] challenge page for "${query}" title="${result.title}" — skipping without writes`,
      );
    } else if (diagnosticsEnabled()) {
      console.log(
        `[temu-scraper] query="${query}" raw=${result.candidates.length} usable=${listings.length} status=${response?.status() ?? 0} challenge=${result.challenge}`,
      );
    }

    return { listings, challenge: result.challenge, title: result.title };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[temu-scraper] query="${query}" failed: ${redactProxy(message, raw)}`);
    return { listings: [], challenge: false, title: "" };
  } finally {
    await page?.close().catch(() => {});
    await context?.close().catch(() => {});
    if (browser.isConnected()) await browser.close().catch(() => {});
  }
}

export async function scrapeTemuListings(
  queries: string[],
  signal?: AbortSignal,
): Promise<RawProviderListing[]> {
  const listings: RawProviderListing[] = [];
  const seen = new Set<string>();

  for (const query of queries) {
    if (signal?.aborted) break;
    const outcome = await scrapeSearchPage(query, signal);
    for (const listing of outcome.listings) {
      if (seen.has(listing.externalId)) continue;
      seen.add(listing.externalId);
      listings.push(listing);
    }
  }

  return listings;
}
