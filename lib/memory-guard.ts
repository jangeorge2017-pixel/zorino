import { isWebSupabaseOnly } from "@/lib/sync/config";

export const MEMORY_PRESSURE_RSS_MB = 340;
export const MEMORY_CACHE_TTL_MS = 10 * 60 * 1000;
export const MEMORY_CACHE_MAX_ENTRIES = 150;
export const MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024;

type GlobalWithGc = typeof globalThis & { gc?: () => void };

export type MemoryGuardSnapshot = {
  rssMb: number;
  pressure: boolean;
  gcTriggered: boolean;
};

let lastPressureState = false;
let lastPressureLogAt = 0;

export function getRssMb(): number {
  if (typeof process === "undefined" || typeof process.memoryUsage !== "function") {
    return 0;
  }
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
}

export function maybeForceGc(): boolean {
  const gc = (globalThis as GlobalWithGc).gc;
  if (typeof gc !== "function") return false;
  try {
    gc();
    return true;
  } catch {
    return false;
  }
}

export function checkMemoryPressure(reason = ""): MemoryGuardSnapshot {
  const rssMb = getRssMb();
  const pressure = rssMb >= MEMORY_PRESSURE_RSS_MB;
  const gcTriggered = pressure ? maybeForceGc() : false;
  const now = Date.now();

  if (
    pressure !== lastPressureState ||
    (pressure && now - lastPressureLogAt >= 15_000)
  ) {
    console.warn(
      `[memory-guard] ${reason || "check"} rssMb=${rssMb} pressure=${pressure} gc=${gcTriggered}`,
    );
    lastPressureLogAt = now;
  }
  lastPressureState = pressure;

  return { rssMb, pressure, gcTriggered };
}

export function shouldSkipLiveFetch(): boolean {
  return isWebSupabaseOnly() || checkMemoryPressure("live-fetch").pressure;
}

export function logMemoryUsage(label: string): MemoryGuardSnapshot {
  const snapshot = checkMemoryPressure(label);
  if (process.env.ZORINO_LOG_RSS === "1") {
    console.log(`[memory-guard] ${label} rssMb=${snapshot.rssMb}`);
  }
  return snapshot;
}
