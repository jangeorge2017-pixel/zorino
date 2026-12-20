import type { ImportJobConfig } from "@/lib/sync/providers/shared/import-config";
import { ALIEXPRESS_API_URL, ALIEXPRESS_LOCALE } from "@/lib/integrations/aliexpress/config";
import { buildSignedParams } from "@/lib/integrations/aliexpress/auth";
import {
  logAliExpress,
  maskSecret,
  redactRequestForLog,
} from "@/lib/integrations/aliexpress/logger";
import type {
  AliExpressRawProduct,
  AliExpressValidationResult,
} from "@/lib/integrations/aliexpress/types";
import { extractPromotionLinks } from "@/lib/integrations/aliexpress/promotion-links";
import { isValidAliExpressDestinationUrl } from "@/lib/affiliate/product-url";
import { isWebSupabaseOnly } from "@/lib/sync/config";
import { fetchBounded } from "@/lib/utils/bounded-fetch";

/**
 * Hard total timeout (ms) for a single API call INCLUDING its retries + backoff.
 * One chunk in the cron micro-batch sweep performs exactly one API call; without
 * a total bound, 3 slow retries could hold the function window open past the
 * cron deadline and the resume cursor would never persist.
 */
export const ALIEXPRESS_CALL_TIMEOUT_MS = 8_000;

/** Per-request fetch timeout (ms) — also bounded by the call deadline above. */
export const ALIEXPRESS_REQUEST_TIMEOUT_MS = 6_000;

/** Explicit Open Platform fields required by ZORINO product cards + affiliate links. */
export const ALIEXPRESS_PRODUCT_FIELDS = [
  "product_id",
  "product_title",
  "product_main_image_url",
  "product_small_image_urls",
  "product_detail_url",
  "promotion_link",
  "target_sale_price",
  "target_original_price",
  "target_sale_price_currency",
  "sale_price",
  "original_price",
  "sale_price_currency",
  "discount",
  "evaluate_rate",
  "lastest_volume",
  "first_level_category_name",
  "shop_id",
  "shop_title",
  "shop_url",
  "ship_to_days",
].join(",");

type ApiEnvelope = {
  error_response?: {
    msg?: string;
    sub_msg?: string;
    code?: string;
    request_id?: string;
  };
};

function isAuthOrSignatureError(message: string, code?: string): boolean {
  const haystack = `${code ?? ""} ${message}`.toLowerCase();
  return (
    haystack.includes("sign") ||
    haystack.includes("signature") ||
    haystack.includes("invalid app") ||
    haystack.includes("appkey") ||
    haystack.includes("app_key") ||
    haystack.includes("auth") ||
    haystack.includes("permission") ||
    haystack.includes("isp.invalid") ||
    haystack.includes("isv.") ||
    code === "27" ||
    code === "25" ||
    code === "26"
  );
}

function extractProducts(
  productsNode: AliExpressRawProduct[] | { product?: AliExpressRawProduct[] } | undefined
): AliExpressRawProduct[] {
  if (!productsNode) return [];
  if (Array.isArray(productsNode)) return productsNode;
  if (Array.isArray(productsNode.product)) return productsNode.product;
  return [];
}

export class AliExpressAffiliateClient {
  constructor(
    private appKey: string,
    private appSecret: string,
    private trackingId?: string
  ) {
    logAliExpress("client constructed", {
      appKeyMasked: maskSecret(appKey),
      appSecretMasked: maskSecret(appSecret),
      hasTrackingId: Boolean(trackingId?.trim()),
      trackingIdMasked: maskSecret(trackingId),
      apiUrl: ALIEXPRESS_API_URL,
    });
  }

  async validateCredentials(): Promise<AliExpressValidationResult> {
    const testedAt = new Date().toISOString();
    try {
      const batch = await this.call<{
        aliexpress_affiliate_product_query_response?: {
          resp_result?: { result?: { products?: AliExpressRawProduct[] } };
          resp_code?: number;
          resp_msg?: string;
        };
      }>("aliexpress.affiliate.product.query", {
        keywords: "phone",
        page_no: "1",
        page_size: "1",
        target_currency: ALIEXPRESS_LOCALE.currency,
        target_language: ALIEXPRESS_LOCALE.language,
        ship_to_country: ALIEXPRESS_LOCALE.country,
        fields: ALIEXPRESS_PRODUCT_FIELDS,
        ...(this.trackingId ? { tracking_id: this.trackingId } : {}),
      });

      const resp = batch.aliexpress_affiliate_product_query_response;
      if (resp?.resp_code && resp.resp_code !== 200) {
        const message = resp.resp_msg ?? `API returned code ${resp.resp_code}`;
        logAliExpress("credential validation failed (resp_code)", {
          resp_code: resp.resp_code,
          resp_msg: resp.resp_msg,
        });
        return { ok: false, message, testedAt };
      }

      return {
        ok: true,
        message: "AliExpress affiliate API credentials are valid.",
        testedAt,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Validation failed";
      logAliExpress("credential validation error", { message });
      return { ok: false, message, testedAt };
    }
  }

  /** Keyword search for live product discovery (search page). */
  async searchByKeyword(
    keyword: string,
    options?: {
      pageSize?: number;
      pageNo?: number;
      currency?: string;
      shipToCountry?: string;
    }
  ): Promise<AliExpressRawProduct[]> {
    const pageSize = Math.min(Math.max(options?.pageSize ?? 24, 1), 50);
    const pageNo = options?.pageNo ?? 1;
    const currency = options?.currency?.trim() || ALIEXPRESS_LOCALE.currency;
    const shipToCountry = options?.shipToCountry?.trim() || ALIEXPRESS_LOCALE.country;

    // Exact user query — no rewrite, no default/demo keywords.
    const keywords = keyword.trim();
    logAliExpress("searchByKeyword start", {
      keywords,
      pageSize,
      pageNo,
      currency,
      shipToCountry,
      hasTrackingId: Boolean(this.trackingId?.trim()),
    });

    const batch = await this.call<{
      aliexpress_affiliate_product_query_response?: {
        resp_result?: {
          result?: {
            products?: AliExpressRawProduct[] | { product?: AliExpressRawProduct[] };
            current_record_count?: number | string;
            total_record_count?: number | string;
          };
          resp_code?: number;
          resp_msg?: string;
        };
        resp_code?: number;
        resp_msg?: string;
      };
    }>("aliexpress.affiliate.product.query", {
      keywords,
      page_no: String(pageNo),
      page_size: String(pageSize),
      target_currency: currency,
      target_language: ALIEXPRESS_LOCALE.language,
      ship_to_country: shipToCountry,
      fields: ALIEXPRESS_PRODUCT_FIELDS,
      ...(this.trackingId ? { tracking_id: this.trackingId } : {}),
    });

    const resp = batch.aliexpress_affiliate_product_query_response;
    const respCode = resp?.resp_code ?? resp?.resp_result?.resp_code;
    const respMsg = resp?.resp_msg ?? resp?.resp_result?.resp_msg;

    if (respCode != null && Number(respCode) !== 200) {
      const message = respMsg ?? `AliExpress API returned code ${respCode}`;
      logAliExpress("searchByKeyword business error", {
        resp_code: respCode,
        resp_msg: respMsg,
        fullResponse: batch,
      });
      if (isAuthOrSignatureError(message, String(respCode))) {
        logAliExpress("AUTHENTICATION / SIGNATURE ERROR", {
          resp_code: respCode,
          resp_msg: respMsg,
        });
      }
      throw new Error(message);
    }

    const productsNode = resp?.resp_result?.result?.products;
    const products = extractProducts(productsNode);

    logAliExpress("searchByKeyword success", {
      keyword,
      productCount: products.length,
      current_record_count: resp?.resp_result?.result?.current_record_count,
      total_record_count: resp?.resp_result?.result?.total_record_count,
    });

    return dedupeById(products);
  }

  async searchProducts(
    config: ImportJobConfig,
    currency: string
  ): Promise<AliExpressRawProduct[]> {
    const all: AliExpressRawProduct[] = [];
    const keywords = config.keywords ?? ["electronics"];
    const maxPages = config.maxPages ?? 2;
    const pageSize = config.pageSize ?? 20;

    for (const keyword of keywords) {
      for (let page = 1; page <= maxPages; page++) {
        const products = await this.searchByKeyword(keyword, {
          pageNo: page,
          pageSize,
          currency,
        });
        all.push(...products);
        if (products.length < pageSize) break;
      }
    }

    return dedupeById(all);
  }

  async getProductsByIds(ids: string[], _currency: string): Promise<AliExpressRawProduct[]> {
    if (ids.length === 0) return [];

    const batch = await this.call<{
      aliexpress_affiliate_productdetail_get_response?: {
        resp_result?: {
          result?: {
            products?: AliExpressRawProduct[] | { product?: AliExpressRawProduct[] };
          };
          resp_code?: number;
          resp_msg?: string;
        };
        resp_code?: number;
        resp_msg?: string;
      };
    }>("aliexpress.affiliate.productdetail.get", {
      product_ids: ids.slice(0, 50).join(","),
      target_currency: ALIEXPRESS_LOCALE.currency,
      target_language: ALIEXPRESS_LOCALE.language,
      ship_to_country: ALIEXPRESS_LOCALE.country,
      fields: ALIEXPRESS_PRODUCT_FIELDS,
      ...(this.trackingId ? { tracking_id: this.trackingId } : {}),
    });

    const resp = batch.aliexpress_affiliate_productdetail_get_response;
    const respCode = resp?.resp_code ?? resp?.resp_result?.resp_code;
    const respMsg = resp?.resp_msg ?? resp?.resp_result?.resp_msg;
    if (respCode != null && Number(respCode) !== 200) {
      const message = respMsg ?? `AliExpress productdetail code ${respCode}`;
      logAliExpress("getProductsByIds business error", {
        resp_code: respCode,
        resp_msg: respMsg,
        fullResponse: batch,
      });
      throw new Error(message);
    }

    return extractProducts(resp?.resp_result?.result?.products);
  }

  /** Generate tracked promotion links for product URLs (deep links only). */
  async generatePromotionLinks(sourceUrls: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    if (sourceUrls.length === 0) return result;

    const trackingId = this.trackingId?.trim();
    if (!trackingId) {
      logAliExpress("generatePromotionLinks skipped — ALIEXPRESS_TRACKING_ID missing");
      return result;
    }

    const batch = await this.call<{
      aliexpress_affiliate_link_generate_response?: {
        resp_result?: {
          result?: {
            promotion_links?: unknown;
          };
        };
      };
    }>("aliexpress.affiliate.link.generate", {
      promotion_link_type: "0",
      source_values: sourceUrls.slice(0, 50).join(","),
      tracking_id: trackingId,
    });

    // The API wraps promotion links in a NESTED object
    // (`result.promotion_links.promotion_link[]`) as well as the plain array
    // form. The old code iterated `promotion_links` as if it were always an
    // array, so object-shaped responses silently yielded nothing. Use the
    // robust extractor that handles array/object variants, then keep only
    // links that resolve to a real product page — never a homepage, category,
    // search or generic landing page.
    const links = extractPromotionLinks(
      batch.aliexpress_affiliate_link_generate_response?.resp_result?.result
        ?.promotion_links,
    );

    let kept = 0;
    let rejected = 0;
    for (const link of links) {
      if (!link.source_value || !link.promotion_link) continue;
      if (!isValidAliExpressDestinationUrl(link.promotion_link)) {
        rejected += 1;
        logAliExpress("generatePromotionLinks rejected non-product link", {
          promotion_link: link.promotion_link,
        });
        continue;
      }
      result.set(link.source_value, link.promotion_link);
      kept += 1;
    }

    logAliExpress("generatePromotionLinks result", {
      requested: sourceUrls.length,
      parsed: links.length,
      kept,
      rejected,
    });

    return result;
  }

  private async call<T>(method: string, bizParams: Record<string, string>): Promise<T> {
    if (isWebSupabaseOnly()) {
      throw new Error(`AliExpress connector disabled outside GitHub Actions: ${method}`);
    }

    const maxAttempts = 3;
    let lastError: Error | null = null;

    // One shared deadline bounds the WHOLE call including retries + backoff.
    // A single chunk in the cron sweep performs exactly one API call; if this
    // loop could take 3×timeout it would blow past the cron deadline and the
    // resume cursor would never persist. The controller is passed down to the
    // fetch so a slow retry chain aborts decisively at the deadline.
    const controller = new AbortController();
    const callDeadline = setTimeout(() => {
      controller.abort(new Error("AliExpress API call timeout — deadline exceeded"));
    }, ALIEXPRESS_CALL_TIMEOUT_MS);

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          return await this.callOnce<T>(method, bizParams, controller.signal);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          lastError = error instanceof Error ? error : new Error(message);
          const retryable = isRateLimitOrTransientError(message);
          logAliExpress("API call failed", {
            method,
            attempt,
            maxAttempts,
            retryable,
            message,
          });
          if (!retryable || attempt === maxAttempts) break;
          const delayMs = 400 * attempt * attempt;
          await sleep(delayMs);
        }
      }

      throw lastError ?? new Error(`AliExpress API call failed: ${method}`);
    } finally {
      clearTimeout(callDeadline);
    }
  }

  private async callOnce<T>(
    method: string,
    bizParams: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const params = buildSignedParams(method, this.appKey, this.appSecret, bizParams);
    const body = new URLSearchParams(params);

    logAliExpress("API REQUEST", {
      url: ALIEXPRESS_API_URL,
      httpMethod: "POST",
      method,
      params: redactRequestForLog(params),
    });

    let res: Response;
    let text: string;
    try {
      // Per-request guard; combined with (and bounded by) the shared call
      // deadline signal so neither retries nor a stalled body can overrun it.
      const requestController = new AbortController();
      const requestTimeoutMs = setTimeout(
        () => requestController.abort(new Error("AliExpress API request timeout")),
        ALIEXPRESS_REQUEST_TIMEOUT_MS,
      );
      const fetchSignal = signal
        ? AbortSignal.any([signal, requestController.signal])
        : requestController.signal;
      try {
        res = await fetchBounded(ALIEXPRESS_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
          body: body.toString(),
          signal: fetchSignal,
        });
        // Read the body under the same signal so a stalled body is bounded too.
        text = await res.text();
      } finally {
        clearTimeout(requestTimeoutMs);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logAliExpress("NETWORK ERROR calling AliExpress API", { message, method });
      throw new Error(`AliExpress network error: ${message}`);
    }

    return this.parseResponse<T>(method, res, text);
  }

  private parseResponse<T>(method: string, res: Response, text: string): T {
    logAliExpress("API RESPONSE", {
      method,
      httpStatus: res.status,
      httpStatusText: res.statusText,
      bodyLength: text.length,
    });

    if (res.status === 429 || res.status === 503) {
      throw new Error(`AliExpress rate limit / unavailable HTTP ${res.status}: ${text}`);
    }

    if (!res.ok) {
      const message = `AliExpress API HTTP ${res.status}: ${text}`;
      logAliExpress("HTTP ERROR", { message });
      if (isAuthOrSignatureError(message)) {
        logAliExpress("AUTHENTICATION / SIGNATURE ERROR (HTTP)", { message });
      }
      throw new Error(message);
    }

    let json: T & ApiEnvelope;
    try {
      json = JSON.parse(text) as T & ApiEnvelope;
    } catch {
      const message = `AliExpress API returned non-JSON body: ${text.slice(0, 500)}`;
      logAliExpress("PARSE ERROR", { message });
      throw new Error(message);
    }

    if (json.error_response) {
      const err = json.error_response;
      const message = [
        err.code ? `code=${err.code}` : null,
        err.msg,
        err.sub_msg,
        err.request_id ? `request_id=${err.request_id}` : null,
      ]
        .filter(Boolean)
        .join(" | ");

      logAliExpress("API error_response (exact)", {
        error_response: err,
        message,
        fullResponse: json,
      });

      if (isAuthOrSignatureError(message, err.code)) {
        logAliExpress("AUTHENTICATION / SIGNATURE ERROR", {
          code: err.code,
          msg: err.msg,
          sub_msg: err.sub_msg,
          request_id: err.request_id,
        });
      }

      throw new Error(message || "AliExpress API error_response");
    }

    return json;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitOrTransientError(message: string): boolean {
  const haystack = message.toLowerCase();
  return (
    haystack.includes("rate limit") ||
    haystack.includes("too many") ||
    haystack.includes("http 429") ||
    haystack.includes("http 503") ||
    haystack.includes("timeout") ||
    haystack.includes("network error") ||
    haystack.includes("econnreset") ||
    haystack.includes("etimedout") ||
    haystack.includes("flow limit") ||
    haystack.includes("isp.remote-service-timeout")
  );
}

function dedupeById(products: AliExpressRawProduct[]): AliExpressRawProduct[] {
  const seen = new Set<string>();
  return products.filter((p) => {
    const id = String(p.product_id ?? p.product_title ?? "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
