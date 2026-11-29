import v8 from "node:v8";
import { performance } from "node:perf_hooks";
import {
  snapshotCacheMetrics,
  type CacheMetricSnapshot,
} from "./cache-metrics";

export type MemorySample = {
  at: string;
  uptimeSec: number;
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  heapSizeLimit: number;
  eventLoopUtilization: number;
  caches: Record<string, number>;
};

export type MemoryPeak = {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  at: string | null;
};

export type MemoryProbeState = {
  enabled: boolean;
  startedAt: string | null;
  intervalMs: number;
  samples: number;
  peak: MemoryPeak;
  last: MemorySample | null;
  caches: CacheMetricSnapshot[];
};

const DEFAULT_INTERVAL_MS = 1_000;
const MIN_INTERVAL_MS = 250;
const MAX_INTERVAL_MS = 60_000;

let timer: NodeJS.Timeout | null = null;
let startedAt: string | null = null;
let intervalMs = DEFAULT_INTERVAL_MS;
let samples = 0;
let peak = emptyPeak();
let last: MemorySample | null = null;

function emptyPeak(): MemoryPeak {
  return {
    rss: 0,
    heapTotal: 0,
    heapUsed: 0,
    external: 0,
    arrayBuffers: 0,
    at: null,
  };
}

function resolveIntervalMs(): number {
  const raw = Number(process.env.ZORINO_MEM_PROBE_INTERVAL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_INTERVAL_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(raw)));
}

function cacheEntryCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const snapshot of snapshotCacheMetrics()) {
    counts[snapshot.name] = snapshot.entries;
  }
  return counts;
}

function updatePeak(sample: MemorySample): void {
  if (sample.rss >= peak.rss) {
    peak.rss = sample.rss;
    peak.heapTotal = sample.heapTotal;
    peak.heapUsed = sample.heapUsed;
    peak.external = sample.external;
    peak.arrayBuffers = sample.arrayBuffers;
    peak.at = sample.at;
  }
}

export function isMemoryProbeEnabled(): boolean {
  return process.env.ZORINO_MEM_PROBE === "1";
}

export function captureMemorySample(): MemorySample {
  const memory = process.memoryUsage();
  const heap = v8.getHeapStatistics();
  return {
    at: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    rss: memory.rss,
    heapTotal: memory.heapTotal,
    heapUsed: memory.heapUsed,
    external: memory.external,
    arrayBuffers: memory.arrayBuffers,
    heapSizeLimit: heap.heap_size_limit,
    eventLoopUtilization: Number(
      performance.eventLoopUtilization().utilization.toFixed(4),
    ),
    caches: cacheEntryCounts(),
  };
}

export function startMemoryProbe(): void {
  if (!isMemoryProbeEnabled() || timer) return;

  intervalMs = resolveIntervalMs();
  startedAt = new Date().toISOString();

  const sample = () => {
    const current = captureMemorySample();
    samples += 1;
    last = current;
    updatePeak(current);

    if (process.env.ZORINO_MEM_PROBE_LOG !== "0") {
      console.log(`[mem-probe] ${JSON.stringify(current)}`);
    }
  };

  sample();
  timer = setInterval(sample, intervalMs);
  timer.unref();
}

export function stopMemoryProbe(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export function getMemoryProbeState(reset = false): MemoryProbeState {
  const state: MemoryProbeState = {
    enabled: isMemoryProbeEnabled(),
    startedAt,
    intervalMs,
    samples,
    peak: { ...peak },
    last: last ? { ...last } : null,
    caches: snapshotCacheMetrics(),
  };

  if (reset) {
    samples = 0;
    peak = emptyPeak();
    last = null;
    startedAt = new Date().toISOString();
  }

  return state;
}
