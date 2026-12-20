import { checkMemoryPressure } from "@/lib/memory-guard";

export const BACKGROUND_SYNC_LOCK_TIMEOUT_MS = 3_000;

type Waiter = {
  resolve: (acquired: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
};

let locked = false;
const waiters: Waiter[] = [];

export type BackgroundSyncLease<T> =
  | { acquired: true; value: T; rssMb: number }
  | { acquired: false; reason: "busy" | "memory-pressure"; rssMb: number };

function acquire(timeoutMs: number): Promise<boolean> {
  if (!locked) {
    locked = true;
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    const waiter: Waiter = {
      resolve,
      timer: setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) {
          waiters.splice(index, 1);
          resolve(false);
        }
      }, timeoutMs),
    };
    waiters.push(waiter);
  });
}

function release(): void {
  const waiter = waiters.shift();
  if (!waiter) {
    locked = false;
    return;
  }
  clearTimeout(waiter.timer);
  waiter.resolve(true);
}

export async function withBackgroundSyncLease<T>(
  run: () => Promise<T>,
  options: { timeoutMs?: number } = {},
): Promise<BackgroundSyncLease<T>> {
  const initial = checkMemoryPressure("sync-admission");
  if (initial.pressure) {
    return { acquired: false, reason: "memory-pressure", rssMb: initial.rssMb };
  }

  const acquired = await acquire(options.timeoutMs ?? BACKGROUND_SYNC_LOCK_TIMEOUT_MS);
  if (!acquired) {
    const current = checkMemoryPressure("sync-busy");
    return { acquired: false, reason: "busy", rssMb: current.rssMb };
  }

  try {
    const admitted = checkMemoryPressure("sync-started");
    if (admitted.pressure) {
      return { acquired: false, reason: "memory-pressure", rssMb: admitted.rssMb };
    }
    return { acquired: true, value: await run(), rssMb: admitted.rssMb };
  } finally {
    release();
  }
}
