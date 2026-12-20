import { NextResponse } from "next/server";
import { authorizeCronRequest, cronUnauthorizedResponse } from "@/lib/security/cron-auth";
import { executeScheduledSync } from "@/services/sync";
import { executeTrendingRefresh, isTrendingRefreshDue } from "@/services/trending";
import {
  executeLowestPriceRefresh,
} from "@/services/lowest-prices";
import { runProviderStepsParallel } from "@/lib/cron/provider-steps";
import { runNotificationAlerts } from "@/services/notifications/alerts";
import { invalidateLowestPricesFromRoute, invalidateTrendingFromRoute } from "@/lib/revalidate";
import { invalidateSearchCachesAfterSync } from "@/lib/search/cache-invalidation";
import {
  createCronBudget,
  withBudgetCap,
  stepBudgetMs,
  CRON_BUDGET_MS,
  MIN_STEP_BUDGET_MS,
} from "@/lib/cron/budget";
import { finishCronRun, startCronRun } from "@/lib/cron/heartbeat";
import { isWebSupabaseOnly } from "@/lib/sync/config";
import { withBackgroundSyncLease } from "@/lib/sync/background-sync-mutex";

/**
 * Bundled maintenance cron — keeps Vercel Hobby plan within the 2-cron limit.
 *
 * Reliability contract (F1 remediation):
 *  - maxDuration is 60 (Hobby serverless cap). The previous maxDuration=300
 *    exceeded the cap and the platform killed the function mid-run daily,
 *    which is why nothing after the first slow step executed for weeks.
 *  - Every step runs inside a wall-clock budget (CRON_BUDGET_MS) and is
 *    skipped with an explicit `reason: "budget-exhausted"` marker instead of
 *    overrunning.
 *  - Light maintenance runs first; the historically wedging provider sync
 *    loop runs LAST, deadline-bounded, with stale 'running' rows swept to
 *    'failed' by a watchdog before it starts.
 *  - Admitad ingestion (the intended core ingestion job) always gets a real
 *    deadline derived from the remaining budget.
 *  - The whole invocation is wrapped in a durable cron_job_runs heartbeat so
 *    production executions are verifiable (see supabase/migrations/018).
 */
export const maxDuration = 60;

// Bounded per-feed work. Raise ADMITAD_MAX_FEEDS / ADMITAD_MAX_PRODUCTS_PER_FEED
// via env vars on Render if a run needs to cover more merchants in one pass.
const ADMITAD_CRON_MAX_FEEDS = Number(process.env.ADMITAD_MAX_FEEDS ?? 50);
const ADMITAD_CRON_MAX_PRODUCTS_PER_FEED = Number(
  process.env.ADMITAD_MAX_PRODUCTS_PER_FEED ?? 5000,
);
const ADMITAD_CRON_DEADLINE_CAP_MS = stepBudgetMs("CRON_ADMITAD_STEP_BUDGET_MS", 45_000);
const ADMITAD_BACKFILL_STEP_BUDGET_MS = stepBudgetMs(
  "CRON_ADMITAD_BACKFILL_STEP_BUDGET_MS",
  40_000,
);

// The sync_jobs step runs capped multi-minute import jobs. Without a bound it
// eats the whole invocation and starves the provider schedulers above it. Cap
// its deadline so the dedicated provider/import steps always get a share;
// override with CRON_SYNC_STEP_BUDGET_MS on Render.
const SYNC_STEP_BUDGET_MS = stepBudgetMs("CRON_SYNC_STEP_BUDGET_MS", 20_000);

async function runRefreshCron(request: Request) {
  if (!authorizeCronRequest(request)) {
    return cronUnauthorizedResponse();
  }

  if (isWebSupabaseOnly()) {
    return NextResponse.json({ skipped: "handled by GitHub Actions" });
  }

  const url = new URL(request.url);
  const force =
    url.searchParams.get("force") === "true" || request.headers.get("x-vercel-cron") === "1";
  const hourUtc = new Date().getUTCHours();
  const results: Record<string, unknown> = {};
  const searchCacheReasons: string[] = [];

  const budget = createCronBudget();
  const heartbeat = await startCronRun("/api/cron/refresh");
  let thrown: unknown = null;

  try {
    // ── 0. Homepage catalog-count maintenance ──────────────────────────────
    // Keeps the hero "Products" stat truthful (~69K+) by recomputing the real
    // catalog count OFF the render hot path whenever the maintained
    // `catalog_count` row is stale. Runs FIRST so it gets the full 60s budget
    // for the (slow, ~23s) exact-count query. When the row is fresh it returns
    // instantly via the fast path — no budget consumed.
    try {
      if (!budget.hasRoomFor(10_000)) {
        results.catalogCount = { skipped: true, reason: "budget-exhausted" };
      } else {
        const { getCatalogCountAgeMs, CATALOG_COUNT_FRESHNESS_MS } = await import(
          "@/lib/integration/catalog-count"
        );
        const ageMs = await getCatalogCountAgeMs();
        if (Number.isFinite(ageMs) && ageMs < CATALOG_COUNT_FRESHNESS_MS) {
          results.catalogCount = { skipped: true, reason: "fresh" };
        } else {
          const { getRealCatalogProductCount } = await import(
            "@/lib/integration/database-catalog"
          );
          const count = await getRealCatalogProductCount();
          results.catalogCount = { refreshed: true, count };
        }
      }
    } catch (err) {
      results.catalogCount = {
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // ── 1. Trending rankings (fast, due-gated) ────────────────────────────
    if (force || (await isTrendingRefreshDue())) {
      if (!budget.hasRoomFor(MIN_STEP_BUDGET_MS)) {
        results.trending = { skipped: true, reason: "budget-exhausted" };
      } else {
        try {
          const trending = await executeTrendingRefresh();
          results.trending = trending.error
            ? { error: trending.error }
            : { itemsRanked: trending.ranked ?? 0 };
          if (!trending.error) invalidateTrendingFromRoute();
        } catch (err) {
          results.trending = {
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    } else {
      results.trending = { skipped: true };
    }

    // ── 2. Lowest-prices cache refresh (due-gated internally) ─────────────
    if (!budget.hasRoomFor(MIN_STEP_BUDGET_MS)) {
      results.lowestPrices = { skipped: true, reason: "budget-exhausted" };
    } else {
      try {
        const lowest = await executeLowestPriceRefresh({
          force,
          triggeredBy: "cron",
        });
        results.lowestPrices =
          "error" in lowest && lowest.error
            ? { error: lowest.error }
            : { skipped: lowest.skipped, itemsComputed: lowest.itemsComputed };
        if (!lowest.skipped && !("error" in lowest && lowest.error)) {
          invalidateLowestPricesFromRoute();
          searchCacheReasons.push("lowest-prices");
        }
      } catch (err) {
        results.lowestPrices = {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // ── 3. Admitad multi-merchant ingestion (core ingestion job) ──────────
    // Bounded by its own internal per-feed deadlines AND the shared budget so
    // it can never wedge the invocation.
    if (!budget.hasRoomFor(10_000)) {
      results.admitadIngestion = { skipped: true, reason: "budget-exhausted" };
    } else {
      try {
        const deadlineMs = Math.max(
          10_000,
          Math.min(budget.remainingMs() - 5_000, ADMITAD_CRON_DEADLINE_CAP_MS),
        );
        const { runAdmitadIngestion } = await import("@/lib/integrations/admitad");
        const admitad = await runAdmitadIngestion({
          maxFeeds: ADMITAD_CRON_MAX_FEEDS,
          maxProductsPerFeed: ADMITAD_CRON_MAX_PRODUCTS_PER_FEED,
          deadlineMs,
        });
        results.admitadIngestion = {
          authenticated: admitad.authenticated,
          websitesFound: admitad.websitesFound,
          programsDiscovered: admitad.programsDiscovered,
          feedsWithProducts: admitad.feedsWithProducts,
          totalProducts: admitad.totalProducts,
          productsSaved: admitad.productsSaved,
          globalOffersSaved: admitad.globalOffersSaved,
          errors: admitad.errors.slice(0, 10),
          deadlineMs,
        };
        if (admitad.productsSaved > 0 || admitad.globalOffersSaved > 0) {
          searchCacheReasons.push("admitad-ingestion");
        }
      } catch (err) {
        results.admitadIngestion = {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // ── 4. Admitad image backfill (core canonical-DB fix) ──────────────────
    // The persisted catalog rows written before the image-parser fix carry an
    // empty image_url for most real merchants. Re-read the real merchant feeds
    // (fixed parser) and patch those rows with their genuine images so the
    // canonical DB — not just the live feed — shows every real merchant.
    if (!budget.hasRoomFor(10_000)) {
      results.admitadImageBackfill = { skipped: true, reason: "budget-exhausted" };
    } else {
      try {
        const deadlineMs = Math.max(
          10_000,
          Math.min(budget.remainingMs() - 5_000, ADMITAD_BACKFILL_STEP_BUDGET_MS),
        );
        const { backfillAdmitadImages } = await import(
          "@/services/admitad-image-backfill"
        );
        const backfill = await backfillAdmitadImages({
          maxFeeds: 20,
          maxProductsPerFeed: 800,
          timeoutPerFeedMs: 12_000,
          deadlineMs,
        });
        results.admitadImageBackfill = {
          feedsChecked: backfill.feedsChecked,
          offersWithImage: backfill.offersWithImage,
          rowsScanned: backfill.rowsScanned,
          rowsPatched: backfill.rowsPatched,
          errors: backfill.errors.slice(0, 10),
          deadlineMs,
        };
        if (backfill.rowsPatched > 0) {
          searchCacheReasons.push("admitad-image-backfill");
        }
      } catch (err) {
        results.admitadImageBackfill = {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // ── 5. Heavy provider steps — run CONCURRENTLY ────────────────────────
    // AliExpress / eBay / Amazon / phase-1 imports / catalog aggregates each
    // run under their own guard + wall-clock cap via the shared runner. Running
    // them sequentially let the first slow provider starve the rest; fanning
    // them out means a stalled provider (notably eBay, now strictly bounded)
    // can never block the others within the 60s serverless window.
    if (force || hourUtc % 6 === 0) {
      Object.assign(results, await runProviderStepsParallel(budget));
      searchCacheReasons.push("provider-steps");
    } else {
      results.aliexpress = { skipped: true };
      results.ebay = { skipped: true };
      results.amazon = { skipped: true };
      results.importPhase1 = { skipped: true };
      results.universalCatalog = { skipped: true };
      results.noon = { skipped: true };
      results.jumia = { skipped: true };
    }

    // ── 6. Due store-sync jobs LAST, deadline-bounded ─────────────────────
    // This was the historical wedge: unbounded sequential provider imports
    // ran FIRST and got the function killed before anything else could run.
    // The watchdog inside also sweeps runs orphaned by earlier kills.
    if (!budget.hasRoomFor(MIN_STEP_BUDGET_MS)) {
      results.sync = { skipped: true, reason: "budget-exhausted" };
    } else {
      try {
        const sync = await executeScheduledSync({
          deadlineAt: Math.min(budget.deadlineAt, Date.now() + SYNC_STEP_BUDGET_MS),
        });
        results.sync = sync.error
          ? { error: sync.error, results: sync.data }
          : {
              jobsRun: sync.data.length,
              deferred: sync.deferred ?? 0,
              backedOff: sync.backedOff ?? 0,
              sweptStaleRuns: sync.sweptStaleRuns ?? 0,
              timedOut: sync.timedOut ?? 0,
              skipped: sync.skipped ?? 0,
              results: sync.data,
            };
        if (!sync.error && sync.data.length > 0) {
          searchCacheReasons.push("scheduled-sync");
        }
      } catch (err) {
        results.sync = {
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    // ── 7. Notification alerts ─────────────────────────────────────────────
    if (force || hourUtc === 8) {
      if (!budget.hasRoomFor(MIN_STEP_BUDGET_MS)) {
        results.notifications = { skipped: true, reason: "budget-exhausted" };
      } else {
        try {
          const { value: alerts, timedOut } = await withBudgetCap(
            budget,
            20_000,
            "notification-alerts",
            runNotificationAlerts(),
          );
          if (timedOut) {
            results.notifications = { timedOut: true };
          } else {
            results.notifications = alerts;
          }
        } catch (err) {
          results.notifications = {
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }
    } else {
      results.notifications = { skipped: true };
    }
  } catch (err) {
    thrown = err;
  }

  if (!thrown && searchCacheReasons.length > 0) {
    await invalidateSearchCachesAfterSync(searchCacheReasons.join(","));
  }

  const durationMs = Date.now() - heartbeat.startedAt;
  const status = thrown ? "failed" : "succeeded";
  await finishCronRun(heartbeat, status, {
    scheduled: request.headers.get("x-vercel-cron") === "1",
    hourUtc,
    budgetMs: CRON_BUDGET_MS,
    budgetRemainingMs: budget.remainingMs(),
    durationMs,
    error: thrown instanceof Error ? thrown.message : undefined,
    results,
  });

  if (thrown) {
    return NextResponse.json(
      {
        success: false,
        error: thrown instanceof Error ? thrown.message : String(thrown),
        cronRunId: heartbeat.id,
        results,
      },
      { status: 500 },
    );
  }

  return NextResponse.json({
    success: true,
    cronRunId: heartbeat.id,
    durationMs,
    budgetRemainingMs: budget.remainingMs(),
    results,
  });
}

export async function GET(request: Request) {
  const lease = await withBackgroundSyncLease(() => runRefreshCron(request));
  if (!lease.acquired) {
    return NextResponse.json({
      success: true,
      skipped: true,
      reason: lease.reason,
      rssMb: lease.rssMb,
    });
  }
  return lease.value;
}

export async function POST(request: Request) {
  return GET(request);
}
