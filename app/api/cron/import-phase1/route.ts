import { NextResponse } from "next/server";
import { authorizeCronRequest, cronUnauthorizedResponse } from "@/lib/security/cron-auth";
import { triggerPhase1Imports } from "@/services/sync";
import { isWebSupabaseOnly } from "@/lib/sync/config";
import { withBackgroundSyncLease } from "@/lib/sync/background-sync-mutex";

/** Run Phase 1 product imports (AliExpress, eBay, CJdropshipping). */
async function runPhase1ImportCron(request: Request) {
  if (!authorizeCronRequest(request)) {
    return cronUnauthorizedResponse();
  }

  if (isWebSupabaseOnly()) {
    return NextResponse.json({ skipped: "handled by GitHub Actions" });
  }

  const { data, error } = await triggerPhase1Imports();

  if (error) {
    return NextResponse.json({ success: false, error, results: data }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    providersRun: data.length,
    results: data,
  });
}

export async function POST(request: Request) {
  const lease = await withBackgroundSyncLease(() => runPhase1ImportCron(request));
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

export async function GET(request: Request) {
  return POST(request);
}
