import type { ExternalDeal, ExternalProduct, SyncContext } from "@/lib/sync/types";
import { BaseConnector } from "@/lib/sync/connectors/base";
import {
  externalProductsToDeals,
  fetchStorefrontCatalog,
  hasStoreSearchAdapter,
  rawListingToExternalProduct,
} from "@/lib/sync/providers/shared/storefront-catalog";
import { scrapeTemuListings } from "@/lib/sync/providers/temu/scraper";
import {
  checkProviderCredentials,
  type ProviderAdapterMeta,
} from "@/lib/sync/providers/types";

const CREDENTIAL_KEYS = ["TEMU_API_URL"] as const;

const DEFAULT_TEMU_QUERIES = [
  "iPhone Case",
  "Smart Watch",
  "Wireless Earbuds",
  "LED Strip Lights",
  "Car Phone Holder",
  "Kitchen Organizer",
  "Backpack",
  "Portable Blender",
] as const;

function isGithubActions(): boolean {
  return (process.env.GITHUB_ACTIONS ?? "").trim().toLowerCase() === "true";
}

function isManualSyncCli(): boolean {
  if (["1", "true"].includes((process.env.SYNC_MANUAL ?? "").trim().toLowerCase())) return true;
  if (process.env.SYNC_SCRAPER_ENABLED === "1") return true;
  const argv = process.argv.join(" ").toLowerCase();
  return (
    argv.includes("sync-all-catalogs") ||
    argv.includes("run-sync-jobs") ||
    argv.includes("sync:catalogs")
  );
}

function directScraperAllowed(): boolean {
  return isGithubActions() || isManualSyncCli();
}

function hasApiUrl(): boolean {
  return Boolean(process.env.TEMU_API_URL?.trim());
}

function positiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function queryContext(ctx: SyncContext, query: string): SyncContext {
  return {
    ...ctx,
    jobConfig: {
      ...ctx.jobConfig,
      keywords: [query],
    },
  };
}

function addProduct(
  product: ExternalProduct,
  products: ExternalProduct[],
  seen: Set<string>,
  maxProducts: number,
): void {
  if (products.length >= maxProducts) return;
  if (!product.externalId || seen.has(product.externalId)) return;
  seen.add(product.externalId);
  products.push(product);
}

export class TemuProvider extends BaseConnector {
  id = "temu" as const;

  readonly meta: ProviderAdapterMeta = {
    id: "temu",
    name: "Temu",
    phase: "live",
    apiDocs: "https://www.temu.com",
  };

  isConfigured(): boolean {
    return hasApiUrl() || directScraperAllowed() || Boolean(process.env.TEMU_API_KEY?.trim());
  }

  getCredentials() {
    if (directScraperAllowed()) {
      return { envKeys: [...CREDENTIAL_KEYS], configured: true, missingKeys: [] };
    }
    return checkProviderCredentials([...CREDENTIAL_KEYS]);
  }

  async fetchProducts(ctx: SyncContext): Promise<ExternalProduct[]> {
    const useApi = hasApiUrl() && hasStoreSearchAdapter("temu");
    const useScraper = !hasApiUrl() || directScraperAllowed();
    if (!useApi && !useScraper) return [];

    const configuredQueries = ctx.jobConfig?.keywords?.filter(Boolean) ?? [];
    const queries = configuredQueries.length > 0 ? configuredQueries : [...DEFAULT_TEMU_QUERIES];
    const maxProducts = positiveIntEnv("SYNC_STORE_MAX_PRODUCTS", 3000);
    const products: ExternalProduct[] = [];
    const seen = new Set<string>();

    for (const query of queries) {
      if (products.length >= maxProducts) break;
      const scopedCtx = queryContext(ctx, query);

      if (useApi) {
        try {
          const apiProducts = await fetchStorefrontCatalog("temu", scopedCtx, {
            maxProducts: maxProducts - products.length,
            retries: 1,
          });
          for (const product of apiProducts) {
            addProduct(product, products, seen, maxProducts);
          }
          if (apiProducts.length > 0) continue;
        } catch {
          if (process.env.SYNC_DIAGNOSTICS === "1") {
            console.warn(`[temu-sync] API path failed for "${query}"; trying direct scraper`);
          }
        }
      }

      if (!useScraper) continue;
      const listings = await scrapeTemuListings([query]);
      for (const listing of listings) {
        const product = rawListingToExternalProduct("temu", listing, scopedCtx);
        if (product) addProduct(product, products, seen, maxProducts);
      }
    }

    return products;
  }

  async fetchDeals(ctx: SyncContext): Promise<ExternalDeal[]> {
    return externalProductsToDeals(await this.fetchProducts(ctx));
  }
}

export function createTemuProvider() {
  return new TemuProvider();
}
