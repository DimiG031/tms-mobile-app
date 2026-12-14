import type { OfflineWriteItem } from "@/lib/offline-queue";
import { gpsQueueSnapshot } from "@/lib/gpsQueueSnapshot";

/** Input is scoped by inspectOfflineWriteQueue; output contains no payloads or identities. */
export function gpsQueueInspection(items: readonly OfflineWriteItem[], now = Date.now()) {
  const gps = items.filter(item => item.method === "POST" && item.path === "/api/gps-logs");
  const blocked = gps.filter(item => item.blocked === true);
  const deferred = gps.filter(item => !item.blocked && typeof item.nextAttemptAt === "number" &&
    Number.isFinite(item.nextAttemptAt) && item.nextAttemptAt > now);
  const nextRetry = deferred.reduce((min, item) => Math.min(min, item.nextAttemptAt!), Infinity);
  const failureStatuses = [...new Set(blocked.map(item => item.failureStatus)
    .filter((status): status is number => typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599))].sort();
  return { ...gpsQueueSnapshot(items), gpsBlocked: blocked.length, gpsDeferred: deferred.length,
    nextRetryAt: Number.isFinite(nextRetry) && Number.isFinite(new Date(nextRetry).getTime()) ? new Date(nextRetry).toISOString() : undefined,
    failureStatuses };
}
