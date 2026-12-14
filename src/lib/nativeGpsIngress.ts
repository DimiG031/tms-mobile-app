import { requireOptionalNativeModule } from "expo-modules-core";
import { gpsMeasurement } from "@/lib/gpsMeasurement";
import { api } from "@/lib/api";
import { config } from "@/lib/config";
import { offlineOwner } from "@/lib/offline-owner";
import { readSession, getSessionRevision, assertSessionRevision } from "@/lib/secure-store";

type Target = { owner: string; tourId: string; vehicleId: string; generation: string; startedAt: number; committed: boolean };
type Native = { tmsGpsQuarantineAsync?: (raw: string) => Promise<void>; tmsGpsConfigureAsync?: (value: string) => Promise<void>; tmsGpsAcknowledgeAsync?: (id: string, owner: string) => Promise<void> };
export const nativeGpsIngress = {
  enabled: typeof process !== "undefined" && process.env.EXPO_PUBLIC_GPS_NATIVE_INGRESS === "1",
  async configure(target: Target | null): Promise<void> {
    const native = requireOptionalNativeModule<Native>("ExpoLocation");
    if (!native?.tmsGpsConfigureAsync) throw new Error("Native GPS ingress rebuild required");
    await native.tmsGpsConfigureAsync(target ? JSON.stringify(target) : "");
  },
  async quarantine(value: unknown): Promise<void> {
    const native = requireOptionalNativeModule<Native>("ExpoLocation");
    if (!native?.tmsGpsQuarantineAsync) throw new Error("Native GPS quarantine rebuild required");
    await native.tmsGpsQuarantineAsync(JSON.stringify(value));
  },
  async receive(raw: string): Promise<void> {
    return handoffLock(async () => {
      const native = requireOptionalNativeModule<Native>("ExpoLocation");
      if (!native?.tmsGpsAcknowledgeAsync) throw new Error("Native GPS acknowledgement unavailable");
      const revision = getSessionRevision();
      const session = await readSession();
      assertSessionRevision(revision);
      const owner = offlineOwner(session, config.apiUrl);
      if (!session?.token || !owner) throw new Error("GPS ingress requires its original owner");
      const records: unknown = JSON.parse(raw);
      if (!Array.isArray(records) || records.length > 20) throw new Error("Invalid GPS ingress batch");
      for (const value of records) {
        assertSessionRevision(revision);
        if (!value || typeof value !== "object") throw new Error("Invalid GPS ingress record");
        const row = value as Record<string, unknown>;
        if (row.owner !== owner) throw new Error("GPS ingress owner changed");
        if (typeof row.id !== "string" || !/^[a-f0-9]{64}$/.test(row.id) || typeof row.tourId !== "string" || !row.tourId || typeof row.vehicleId !== "string" || !row.vehicleId || typeof row.generation !== "string" || !row.generation) throw new Error("Invalid GPS ingress identity");
        const fix = row.location as Parameters<typeof gpsMeasurement>[0];
        if (!fix || typeof fix !== "object" || !fix.coords || typeof fix.coords !== "object") throw new Error("Invalid GPS ingress location");
        const payload = gpsMeasurement(fix, row.vehicleId, row.tourId);
        if (!payload) throw new Error("Invalid GPS ingress measurement");
        // Only durable local handoff, not HTTP completion, allows removal from native storage.
        await api.storeGpsIngressForOwner({ ...payload, measurementId: row.id }, owner);
        assertSessionRevision(revision);
        await native.tmsGpsAcknowledgeAsync(row.id, owner);
      }
    });
  }
};
let tail: Promise<unknown> = Promise.resolve();
function handoffLock<T>(work: () => Promise<T>): Promise<T> {
  const result = tail.then(work);
  tail = result.catch(() => undefined);
  return result;
}

// A build that opts out also disarms a previously installed candidate, retaining its journal.
if (!nativeGpsIngress.enabled) {
  try {
    const native = requireOptionalNativeModule<Native>("ExpoLocation");
    void native?.tmsGpsConfigureAsync?.("").catch(() => undefined);
  } catch { /* Older APK has no candidate methods. */ }
}
