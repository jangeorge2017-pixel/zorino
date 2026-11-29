export type CacheMetricSnapshot = {
  name: string;
  entries: number;
  detail?: Record<string, number>;
};

type CacheMetricProvider = () => CacheMetricSnapshot | null;

const providers = new Map<string, CacheMetricProvider>();

export function registerCacheMetrics(
  name: string,
  provider: CacheMetricProvider,
): void {
  providers.set(name, provider);
}

export function snapshotCacheMetrics(): CacheMetricSnapshot[] {
  const snapshots: CacheMetricSnapshot[] = [];
  for (const [name, provider] of providers) {
    try {
      const snapshot = provider();
      if (snapshot) snapshots.push(snapshot);
    } catch {
      snapshots.push({ name, entries: -1 });
    }
  }
  return snapshots.sort((a, b) => a.name.localeCompare(b.name));
}
