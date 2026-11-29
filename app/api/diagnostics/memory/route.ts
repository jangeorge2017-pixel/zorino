import { NextResponse } from "next/server";
import v8 from "node:v8";
import {
  authorizeCronRequest,
  cronUnauthorizedResponse,
} from "@/lib/security/cron-auth";
import { getMemoryProbeState } from "@/lib/observability/memory-probe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  if (!authorizeCronRequest(request)) {
    return cronUnauthorizedResponse();
  }

  const reset = new URL(request.url).searchParams.get("reset") === "1";
  const memory = process.memoryUsage();
  const heap = v8.getHeapStatistics();

  return NextResponse.json({
    ok: true,
    now: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    node: process.version,
    memory: {
      rss: memory.rss,
      heapTotal: memory.heapTotal,
      heapUsed: memory.heapUsed,
      external: memory.external,
      arrayBuffers: memory.arrayBuffers,
    },
    heap: {
      heapSizeLimit: heap.heap_size_limit,
      totalHeapSize: heap.total_heap_size,
      usedHeapSize: heap.used_heap_size,
      totalAvailableSize: heap.total_available_size,
      mallocedMemory: heap.malloced_memory,
      peakMallocedMemory: heap.peak_malloced_memory,
    },
    probe: getMemoryProbeState(reset),
  });
}
