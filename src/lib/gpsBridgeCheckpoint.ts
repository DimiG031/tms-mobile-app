import { requireOptionalNativeModule } from "expo-modules-core";

type Stage = "received" | "identity" | "submit" | "done" | "failed";
/** Optional diagnostic build probe. Never await it or send identities/location payloads. */
export function gpsBridgeCheckpoint(stage: Stage): void {
  const enabled = (typeof __DEV__ !== "undefined" && __DEV__) ||
    (typeof process !== "undefined" && process.env.EXPO_PUBLIC_GPS_RELEASE_PROBE === "1");
  if (!enabled || !["received", "identity", "submit", "done", "failed"].includes(stage)) return;
  try {
    const native = requireOptionalNativeModule<{ tmsGpsProbeAsync?: (stage: string) => Promise<void> }>("ExpoTaskManager");
    if (typeof native?.tmsGpsProbeAsync === "function") {
      void native.tmsGpsProbeAsync(stage).catch(() => undefined);
    }
  } catch { /* Diagnostics cannot change the GPS outcome, including with an older APK. */ }
}
