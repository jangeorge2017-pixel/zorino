import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { listCoupons, type AdmitadCoupon } from "./api";

type ServiceClient = SupabaseClient<any, "public", any>;

type StoreRow = {
  id: string;
  admitted_campaign_id: string | null;
  external_store_id: string | null;
  name: string;
  website: string | null;
  supported_currencies: string[] | null;
  supported_regions: string[] | null;
};

type CouponUpsert = {
  store_id: string;
  external_id: string;
  campaign_id: string;
  code: string;
  title: string;
  offer: string;
  description: string | null;
  category: string | null;
  coupon_type: string;
  affiliate_url: string | null;
  logo_url: string | null;
  discount: number;
  discount_type: "percentage" | "fixed";
  currency: string;
  country_code: string | null;
  source: "admitad";
  exclusive: boolean;
  used_times: number;
  verified: boolean;
  is_active: boolean;
  starts_at: string;
  ends_at: string;
};

export type AdmitadCouponSyncResult = {
  fetched: number;
  active: number;
  linked: number;
  staleCampaigns: number;
  createdStores: number;
  upserted: number;
  deactivated: number;
  expiredDeactivated: number;
  skipped: number;
};

const DEFAULT_END = "2099-12-31T23:59:59.000Z";
const MAX_END = new Date(DEFAULT_END).getTime();
const ISO_CURRENCY_RE =
  /\b(JPY|USD|EUR|GBP|INR|AED|SAR|BRL|CAD|AUD|SGD|MXN|PLN|CZK|TRY|RUB|KWD|QAR|OMR|JOD|PKR|EGP|IDR|UAH|ZAR|HKD|CHF)\b/i;

function cleanText(value: unknown): string {
  if (value == null) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

function parseDate(value: unknown): number | null {
  const text = cleanText(value);
  if (!text) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)
    ? text.replace(" ", "T")
    : text;
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? time : null;
}

function toIso(time: number | null): string | null {
  if (time == null || !Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}

function parseDiscount(raw: unknown): { value: number; type: "percentage" | "fixed" } {
  const text = cleanText(raw);
  if (!text) return { value: 0, type: "fixed" };
  const percent = text.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (percent) {
    return { value: Number(percent[1].replace(",", ".")), type: "percentage" };
  }
  const amount = text.match(/\d[\d\s.,]*/);
  if (!amount) return { value: 0, type: "fixed" };
  const normalized = amount[0]
    .replace(/\s+/g, "")
    .replace(/,(?=\d{3}\b)/g, "")
    .replace(",", ".");
  const value = Number(normalized);
  return { value: Number.isFinite(value) ? value : 0, type: "fixed" };
}

function campaignIdFor(coupon: AdmitadCoupon): string {
  return cleanText(
    coupon.campaign?.id ??
      coupon.advcampaign_id ??
      coupon.campaign_id,
  );
}

function campaignNameFor(coupon: AdmitadCoupon): string {
  return (
    cleanText(coupon.campaign?.name) ||
    cleanText(coupon.advcampaign_name) ||
    `Admitad campaign ${campaignIdFor(coupon)}`
  );
}

function regionsFor(coupon: AdmitadCoupon): string[] {
  const raw = coupon.regions;
  if (Array.isArray(raw)) return raw.map((region) => cleanText(region)).filter(Boolean);
  return cleanText(raw)
    .split(/[,;|]/)
    .map((region) => cleanText(region))
    .filter(Boolean);
}

function countryFor(coupon: AdmitadCoupon, allowed: Set<string>): string | null {
  for (const region of regionsFor(coupon)) {
    const code = region.toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && allowed.has(code)) return code;
  }
  return null;
}

function categoryFor(coupon: AdmitadCoupon): string | null {
  if (Array.isArray(coupon.categories)) {
    const names = coupon.categories.map((category) => cleanText(category.name)).filter(Boolean);
    return names.length > 0 ? names.join(", ") : null;
  }
  return cleanText(coupon.categories) || null;
}

function inferCurrency(coupon: AdmitadCoupon, store: StoreRow): string {
  const explicit = cleanText(coupon.currency).toUpperCase();
  if (/^[A-Z]{3}$/.test(explicit)) return explicit;

  const fromText = `${cleanText(coupon.name)} ${cleanText(coupon.discount)}`.match(ISO_CURRENCY_RE);
  if (fromText) return fromText[1].toUpperCase();

  const storeCurrencies = (store.supported_currencies ?? []).filter((code) => /^[A-Z]{3}$/.test(code));
  if (storeCurrencies.length === 1) return storeCurrencies[0];

  const fromSite = (() => {
    try {
      return new URL(cleanText(coupon.site)).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  if (fromSite.endsWith(".eg")) return "EGP";
  if (fromSite.endsWith(".ae")) return "AED";
  if (fromSite.endsWith(".sa")) return "SAR";
  if (fromSite.endsWith(".uk")) return "GBP";
  if (fromSite.endsWith(".de") || fromSite.endsWith(".fr") || fromSite.endsWith(".es")) return "EUR";
  return "USD";
}

function isActiveCoupon(coupon: AdmitadCoupon, now: number): boolean {
  const status = cleanText(coupon.status).toLowerCase();
  if (status && !["active", "running", "enabled"].includes(status)) return false;
  const startsAt = parseDate(coupon.date_start);
  const endsAt = parseDate(coupon.date_end);
  if (startsAt != null && startsAt > now) return false;
  if (endsAt != null && endsAt < now) return false;
  return true;
}

function getClient(): ServiceClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL/SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as ServiceClient;
}

function chunks<T>(items: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    output.push(items.slice(index, index + size));
  }
  return output;
}

async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= 3) break;
      const waitMs = 500 * 2 ** attempt;
      console.warn(`[admitad-coupons] ${label} failed (attempt ${attempt + 1}); retrying in ${waitMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function loadStores(client: ServiceClient): Promise<Map<string, StoreRow>> {
  const { data, error } = await client
    .from("stores")
    .select("id, admitted_campaign_id, external_store_id, name, website, supported_currencies, supported_regions")
    .eq("admitted_network", "admitad");
  if (error) throw new Error(`stores lookup failed: ${error.message}`);

  const stores = new Map<string, StoreRow>();
  for (const row of (data ?? []) as StoreRow[]) {
    if (row.admitted_campaign_id) stores.set(String(row.admitted_campaign_id), row);
    if (row.external_store_id) stores.set(String(row.external_store_id), row);
  }
  return stores;
}

async function createMissingStores(
  client: ServiceClient,
  coupons: readonly AdmitadCoupon[],
  stores: Map<string, StoreRow>,
): Promise<number> {
  const missing = new Map<string, { name: string; website: string; regions: string[]; currencies: string[] }>();
  for (const coupon of coupons) {
    const campaignId = campaignIdFor(coupon);
    if (!campaignId || stores.has(campaignId) || missing.has(campaignId)) continue;
    const website =
      cleanText(coupon.site) ||
      cleanText(coupon.gotolink) ||
      cleanText(coupon.promolink) ||
      "https://admitad.com";
    missing.set(campaignId, {
      name: campaignNameFor(coupon),
      website,
      regions: regionsFor(coupon).filter((region) => /^[A-Z]{2}$/i.test(region)),
      currencies: [inferCurrency(coupon, {} as StoreRow)],
    });
  }
  if (missing.size === 0) return 0;

  const rows = [...missing.entries()].map(([campaignId, store]) => ({
    name: store.name,
    slug: `admitad-${campaignId}`,
    website: store.website,
    integration_type: "partner",
    affiliate_program: "admitad",
    admitted_network: "admitad",
    admitted_campaign_id: campaignId,
    external_store_id: campaignId,
    supported_regions: store.regions,
    supported_currencies: store.currencies,
    is_active: true,
  }));

  let created = 0;
  for (const batch of chunks(rows, 100)) {
    try {
      const { data, error } = await withRetry("create stores", () =>
        Promise.resolve(
          client
            .from("stores")
            .upsert(batch, { onConflict: "slug" })
            .select("id, admitted_campaign_id, external_store_id, name, website, supported_currencies, supported_regions"),
        ),
      );
      if (error) throw new Error(error.message);
      for (const row of (data ?? []) as StoreRow[]) {
        if (row.admitted_campaign_id) stores.set(String(row.admitted_campaign_id), row);
        if (row.external_store_id) stores.set(String(row.external_store_id), row);
        created += 1;
      }
    } catch (error) {
      console.warn(`[admitad-coupons] store batch skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return created;
}

async function loadAllowedCountries(client: ServiceClient): Promise<Set<string>> {
  const { data, error } = await client.from("countries").select("code");
  if (error) {
    console.warn(`[admitad-coupons] countries lookup failed: ${error.message}`);
    return new Set();
  }
  return new Set(((data ?? []) as Array<{ code: string }>).map((row) => row.code));
}

function buildCouponRows(
  coupons: readonly AdmitadCoupon[],
  stores: Map<string, StoreRow>,
  allowedCountries: Set<string>,
): { rows: CouponUpsert[]; activeExternalIds: Set<string>; skipped: number } {
  const now = Date.now();
  const rows: CouponUpsert[] = [];
  const activeExternalIds = new Set<string>();
  let skipped = 0;

  for (const coupon of coupons) {
    const externalId = cleanText(coupon.id);
    const title = cleanText(coupon.name);
    const campaignId = campaignIdFor(coupon);
    const store = stores.get(campaignId);
    if (!externalId || !title || !campaignId || !store) {
      skipped += 1;
      continue;
    }
    const active = isActiveCoupon(coupon, now);
    if (!active) continue;

    const startsAt = parseDate(coupon.date_start) ?? now;
    const endsAt = Math.min(parseDate(coupon.date_end) ?? MAX_END, MAX_END);
    const { value, type } = parseDiscount(coupon.discount);
    const code = cleanText(coupon.promocode) || "NO CODE";
    const apiType = cleanText(coupon.species).toLowerCase();

    activeExternalIds.add(externalId);
    rows.push({
      store_id: store.id,
      external_id: externalId,
      campaign_id: campaignId,
      code,
      title,
      offer: title,
      description: cleanText(coupon.description) || null,
      category: categoryFor(coupon),
      coupon_type: apiType || "promocode",
      affiliate_url: cleanText(coupon.gotolink) || cleanText(coupon.promolink) || null,
      logo_url: cleanText(coupon.image) || cleanText(coupon.logo) || null,
      discount: value,
      discount_type: type,
      currency: inferCurrency(coupon, store),
      country_code: countryFor(coupon, allowedCountries),
      source: "admitad",
      exclusive:
        typeof coupon.exclusive === "boolean"
          ? coupon.exclusive
          : cleanText(coupon.exclusive).toLowerCase() === "true",
      used_times: 0,
      verified: true,
      is_active: true,
      starts_at: new Date(startsAt).toISOString(),
      ends_at: toIso(endsAt) ?? DEFAULT_END,
    });
  }

  return { rows, activeExternalIds, skipped };
}

async function upsertCoupons(
  client: ServiceClient,
  rows: readonly CouponUpsert[],
  batchSize: number,
): Promise<number> {
  let written = 0;
  for (const batch of chunks([...rows], batchSize)) {
    const { error } = await withRetry("upsert coupons", () =>
      Promise.resolve(client.from("coupons").upsert(batch, { onConflict: "external_id" })),
    );
    if (error) throw new Error(`coupons upsert failed: ${error.message}`);
    written += batch.length;
    process.stdout.write(`\r[admitad-coupons] upserted ${written}/${rows.length}`);
  }
  if (rows.length > 0) process.stdout.write("\n");
  return written;
}

async function deactivateStale(
  client: ServiceClient,
  activeExternalIds: ReadonlySet<string>,
  batchSize: number,
): Promise<number> {
  const { data, error } = await client
    .from("coupons")
    .select("id, external_id")
    .eq("source", "admitad")
    .eq("is_active", true);
  if (error) throw new Error(`coupons scan failed: ${error.message}`);

  const staleIds = ((data ?? []) as Array<{ id: string; external_id: string | null }>)
    .filter((coupon) => !coupon.external_id || !activeExternalIds.has(coupon.external_id))
    .map((coupon) => coupon.id);
  let deactivated = 0;
  for (const batch of chunks(staleIds, batchSize)) {
    const { error: updateError } = await withRetry("deactivate stale coupons", () =>
      Promise.resolve(
        client
          .from("coupons")
          .update({ is_active: false, verified: false })
          .in("id", batch),
      ),
    );
    if (updateError) throw new Error(`coupons deactivate failed: ${updateError.message}`);
    deactivated += batch.length;
  }
  return deactivated;
}

async function deactivateExpired(client: ServiceClient): Promise<number> {
  const { data, error } = await client
    .from("coupons")
    .select("id")
    .eq("is_active", true)
    .lt("ends_at", new Date().toISOString());
  if (error) throw new Error(`expired coupons scan failed: ${error.message}`);
  const ids = ((data ?? []) as Array<{ id: string }>).map((coupon) => coupon.id);
  if (ids.length === 0) return 0;
  const { error: updateError } = await withRetry("deactivate expired coupons", () =>
    Promise.resolve(client.from("coupons").update({ is_active: false, verified: false }).in("id", ids)),
  );
  if (updateError) throw new Error(`expired coupons deactivate failed: ${updateError.message}`);
  return ids.length;
}

export async function syncAdmitadCoupons(options?: {
  dryRun?: boolean;
  batchSize?: number;
}): Promise<AdmitadCouponSyncResult> {
  const batchSize = Math.max(1, Math.min(200, Math.floor(options?.batchSize ?? 100)));
  const dryRun = options?.dryRun === true;
  const coupons = await listCoupons();
  const activeCoupons = coupons.filter((coupon) => isActiveCoupon(coupon, Date.now()));

  if (dryRun) {
    return {
      fetched: coupons.length,
      active: activeCoupons.length,
      linked: 0,
      staleCampaigns: 0,
      createdStores: 0,
      upserted: 0,
      deactivated: 0,
      expiredDeactivated: 0,
      skipped: 0,
    };
  }

  const client = getClient();
  const stores = await loadStores(client);
  const createdStores = await createMissingStores(client, activeCoupons, stores);
  const allowedCountries = await loadAllowedCountries(client);
  const { rows, activeExternalIds, skipped } = buildCouponRows(activeCoupons, stores, allowedCountries);
  const linkedCampaigns = new Set(rows.map((coupon) => coupon.campaign_id)).size;

  const upserted = await upsertCoupons(client, rows, batchSize);
  const deactivated =
    coupons.length > 0 ? await deactivateStale(client, activeExternalIds, batchSize) : 0;
  const expiredDeactivated = await deactivateExpired(client);

  return {
    fetched: coupons.length,
    active: activeCoupons.length,
    linked: linkedCampaigns,
    staleCampaigns: skipped,
    createdStores,
    upserted,
    deactivated,
    expiredDeactivated,
    skipped,
  };
}
