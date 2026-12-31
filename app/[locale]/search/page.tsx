import SearchPageClient from "@/components/SearchPageClient";
import { getSearchFilters, getSearchResultsPage } from "@/lib/data/homepage";
import { generateMetadata as buildSeoMetadata } from "@/lib/seo/metadata";
import { SEARCH_ENGINE_DEFAULTS } from "@/lib/search/types";
import { getServerIntlPreferences } from "@/lib/international/preferences";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type SearchPageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string; sort?: string }>;
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return buildSeoMetadata({
    title: "Search",
    description: "Search products, deals, and stores across marketplaces",
    pathname: "/search",
    locale: locale === "ar" ? "ar" : "en",
    noIndex: true,
  });
}

const SEARCH_PAGE_TIMEOUT_MS = 12000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T, label: string): Promise<{ value: T; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ value: T; timedOut: boolean }>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[search-page] timeout after ${ms}ms:`, label);
      resolve({ value: fallback, timedOut: true });
    }, ms);
  });
  const wrapped = promise.then((value) => ({ value, timedOut: false }));
  return Promise.race([wrapped.finally(() => { if (timer) clearTimeout(timer); }), timeout]);
}

async function getDbOnlyFallbackPage(
  trimmed: string,
  sort: "relevance" | "price",
): Promise<Awaited<ReturnType<typeof getSearchResultsPage>>> {
  const empty = { items: [], total: 0, offset: 0, limit: SEARCH_ENGINE_DEFAULTS.PAGE_SIZE, hasMore: false };
  try {
    const { translateSearchQuery } = await import("@/lib/search/query-translation");
    const { getSearchResultsFromDatabase } = await import("@/lib/integration/database-catalog");
    const t = await translateSearchQuery(trimmed);
    const searchQuery = t.searchQuery || t.translatedQuery || trimmed;
    const rows = await getSearchResultsFromDatabase(searchQuery, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE * 2, {
      timeoutMs: 8000,
      useFuzzyMatch: false,
      originalQuery: t.originalQuery || trimmed,
    });
    const items = sort === "price" ? [...rows].sort((a, b) => a.price - b.price) : rows;
    const pageItems = items.slice(0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE);
    return {
      items: pageItems,
      total: items.length,
      offset: 0,
      limit: SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
      hasMore: items.length > SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
    };
  } catch (error) {
    const e = error as { message?: string };
    console.error("[search-page] db-only fallback failed:", e?.message);
    return empty;
  }
}

export default async function SearchPage({ params, searchParams }: SearchPageProps) {
  const started = Date.now();
  const { q = "", sort: sortRaw = "" } = await searchParams;
  const { locale } = await params;
  const trimmed = q.trim();
  const sort = sortRaw === "price" || sortRaw === "price_low" ? "price" : "relevance";
  // Resolve the visitor's ACTIVE currency (cookie > geo header > locale default)
  // so the strict device floor and the display seam both speak the visitor's
  // currency — US vs EGP 7500 floors, and rendered prices, never raw EGP
  // digits judged against a USD baseline.
  const { currencyCode } = await getServerIntlPreferences(locale === "ar" ? "ar" : "en");
  const emptyPage: Awaited<ReturnType<typeof getSearchResultsPage>> = {
    items: [],
    total: 0,
    offset: 0,
    limit: SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
    hasMore: false,
  };

  let firstPage = emptyPage;
  let timedOut = false;
  let normalizedQ = trimmed;
  try {
    const { translateSearchQuery } = await import("@/lib/search/query-translation");
    const t = await translateSearchQuery(trimmed);
    normalizedQ = t.searchQuery || t.translatedQuery || trimmed;

    const main = await withTimeout(
      getSearchResultsPage(trimmed, 0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE, sort, currencyCode),
      SEARCH_PAGE_TIMEOUT_MS,
      emptyPage,
      "getSearchResultsPage",
    );
    firstPage = main.value;
    timedOut = main.timedOut;
  } catch (error) {
    const e = error as { message?: string; digest?: string; stack?: string };
    console.error("[search-page] failed to load results:", { message: e?.message, digest: e?.digest, stack: e?.stack });
    firstPage = emptyPage;
  }

  if (trimmed && firstPage.items.length === 0) {
    const fallback = await getDbOnlyFallbackPage(trimmed, sort);
    if (fallback.items.length > 0) {
      firstPage = fallback;
    }
  }

  console.info("[search-page]", {
    rawQ: trimmed,
    normalizedQ,
    rowCount: firstPage.items.length,
    elapsedMs: Date.now() - started,
    timedOut,
  });

  let filters: Awaited<ReturnType<typeof getSearchFilters>> = {
    categories: [],
    stores: [],
  };
  try {
    const filterRes = await withTimeout(
      getSearchFilters(firstPage.items),
      1000,
      { categories: [], stores: [] },
      "getSearchFilters",
    );
    filters = filterRes.value;
  } catch (error) {
    const e = error as { message?: string; digest?: string; stack?: string };
    console.error("[search-page] failed to derive filters:", { message: e?.message, digest: e?.digest, stack: e?.stack });
  }

  return (
    <SearchPageClient
      initialQuery={trimmed}
      initialResults={firstPage.items}
      total={firstPage.total}
      hasMore={firstPage.hasMore}
      categories={filters.categories}
      stores={filters.stores}
      initialSortBy={sort === "price" ? "price_low" : "relevance"}
    />
  );
}

