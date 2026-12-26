/**
 * Global, process-wide background task limiter.
 *
 * Background refreshes (live store syncs, compare warm-ups, search cache
 * rebuilds) must never pile up: unbounded fire-and-forget work is what pushes
 * a small Node process into the OOM killer and restarts the server. This module
 * runs at most MAX_CONCURRENT tasks, deduplicates identical keys, and drops
 * work when the queue is saturated instead of growing without bound.
 */

import { shouldSkipLiveFetch } from "@/lib/memory-guard";
import { isWebReadOnly } from "@/lib/sync/config";

const MAX_CONCURRENT_TASKS = 2;
const MAX_QUEUED_TASKS = 16;

type BackgroundTask = {
  key: string;
  run: () => Promise<unknown>;
};

const queue: BackgroundTask[] = [];
const activeKeys = new Set<string>();
const queuedKeys = new Set<string>();

let activeCount = 0;

function drain(): void {
  while (activeCount < MAX_CONCURRENT_TASKS && queue.length > 0) {
    const task = queue.shift();
    if (!task) break;
    queuedKeys.delete(task.key);
    if (shouldSkipLiveFetch()) {
      console.warn(`[background-task] dropped ${task.key}: memory-pressure`);
      continue;
    }
    activeKeys.add(task.key);
    activeCount += 1;

    Promise.resolve()
      .then(task.run)
      .catch((error) => {
        console.error(`[background-task] ${task.key} failed`, error);
      })
      .finally(() => {
        activeCount -= 1;
        activeKeys.delete(task.key);
        drain();
      });
  }
}

/**
 * Enqueue a background task. Returns false when the same key is already
 * running/queued or the queue is full — callers should treat refresh as
 * best-effort and never block on it.
 */
export function enqueueBackgroundTask(
  key: string,
  run: () => Promise<unknown>,
): boolean {
  if (isWebReadOnly()) return false;
  if (!key || activeKeys.has(key) || queuedKeys.has(key)) return false;
  if (queue.length >= MAX_QUEUED_TASKS) return false;

  queue.push({ key, run });
  queuedKeys.add(key);
  drain();
  return true;
}

export function getBackgroundTaskStats(): {
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueued: number;
} {
  return {
    active: activeCount,
    queued: queue.length,
    maxConcurrent: MAX_CONCURRENT_TASKS,
    maxQueued: MAX_QUEUED_TASKS,
  };
}

/** Test hook — drops queued work so suites start from a clean slate. */
export function clearBackgroundTasksForTests(): void {
  queue.length = 0;
  queuedKeys.clear();
}
