import { AppState } from "react-native";
import { normalizeTourDetailsPayload } from "@/lib/api-normalizers";
import { activeDriverIdOf, crewRole } from "@/lib/crew";
import { nativeGpsIngress } from "@/lib/nativeGpsIngress";
import { newTraceId } from "@/lib/diagnostics";
import { gpsBridgeCheckpoint } from "@/lib/gpsBridgeCheckpoint";
import { mobileDiagnostic } from "@/lib/diagnostics";
import { gpsMeasurement } from "@/lib/gpsMeasurement";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo, { type NetInfoSubscription } from "@react-native-community/netinfo";
import * as Location from "expo-location";
import { api } from "@/lib/api";
import { config } from "@/lib/config";
import { offlineOwner } from "@/lib/offline-owner";
import { readSession, getSessionRevision, assertSessionRevision } from "@/lib/secure-store";

export const GPS_TASK_NAME = "tms-background-gps-task";
const TRACKING_STATE_KEY = "gps_tracking_state_v1";

type GpsTrackingState = {
  owner?: string;
  tourId: string;
  vehicleId: string;
  generation?: string;
  startedAt?: number;
};


let gpsQueueSyncInterval: ReturnType<typeof setInterval> | null = null;
let gpsQueueNetInfoUnsubscribe: NetInfoSubscription | null = null;

let trackingTail: Promise<unknown> = Promise.resolve();
function trackingLock<T>(work: () => Promise<T>): Promise<T> {
  const result = trackingTail.then(work);
  trackingTail = result.catch(() => undefined);
  return result;
}
function startNativeLocationUpdates(): Promise<void> {
  return Location.startLocationUpdatesAsync(GPS_TASK_NAME, {
    // Vehicle tracking needs fresh precise fixes, including a GPS-only emulator.
    accuracy: Location.Accuracy.High,
    timeInterval: 30_000,
    distanceInterval: 0,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: "TMS GPS tracking active",
      notificationBody: "Sending vehicle position while tour is in transit."
    }
  });
}

export async function resumeGpsTracking(expectedRevision: number): Promise<boolean> {
  if (!nativeGpsIngress.enabled || AppState.currentState !== "active") return false;
  const session = await readSession();
  assertSessionRevision(expectedRevision);
  const owner = offlineOwner(session, config.apiUrl);
  const driverId = session?.user.driverId;
  if (!session?.token || session.user.active === false || !owner || !driverId) return false;

  const saved = await getGpsTrackingState();
  if (saved?.owner !== owner || !saved.tourId || !saved.vehicleId || !saved.generation ||
      !saved.startedAt || !Number.isFinite(saved.startedAt)) return false;

  assertSessionRevision(expectedRevision);
  const tour = normalizeTourDetailsPayload(await api.get<unknown>(`/api/tours/${encodeURIComponent(saved.tourId)}`));
  if (!tour || tour.id !== saved.tourId || tour.vehicleId !== saved.vehicleId ||
      tour.status !== "IN_TRANSIT" || activeDriverIdOf(tour) !== driverId) return false;
  const role = crewRole(tour, driverId);
  if (role !== "MAIN" && role !== "CO_DRIVER") return false;

  const [foreground, background] = await Promise.all([
    Location.getForegroundPermissionsAsync(),
    Location.getBackgroundPermissionsAsync()
  ]);
  if (!foreground.granted || !background.granted) return false;

  return trackingLock(async () => {
    assertSessionRevision(expectedRevision);
    const current = await getGpsTrackingState();
    assertSessionRevision(expectedRevision);
    if (AppState.currentState !== "active" || current?.owner !== owner ||
        current.tourId !== saved.tourId || current.vehicleId !== saved.vehicleId ||
        current.generation !== saved.generation || current.startedAt !== saved.startedAt) return false;

    await startNativeLocationUpdates();
    assertSessionRevision(expectedRevision);
    return true;
  });
}

export async function startGpsTracking(params: { tourId: string; vehicleId: string }, expectedRevision = getSessionRevision()): Promise<void> {
  const revision = expectedRevision;
  const owner = offlineOwner(await readSession(), config.apiUrl);
  assertSessionRevision(revision);
  if (!owner) throw new Error("Za GPS praćenje potrebna je prijava.");
  mobileDiagnostic("info", "operation.started", { operation: "gps.start" });
  const fg = await Location.requestForegroundPermissionsAsync();
  mobileDiagnostic("info", "operation.completed", { operation: fg.status === "granted" ? "gps.permission.foreground.granted" : "gps.permission.foreground.denied" });
  assertSessionRevision(revision);
  if (fg.status !== "granted") {
    throw new Error("Za GPS je potrebna dozvola za lokaciju.");
  }

  const bg = await Location.requestBackgroundPermissionsAsync();
  mobileDiagnostic("info", "operation.completed", { operation: bg.status === "granted" ? "gps.permission.background.granted" : "gps.permission.background.denied" });
  assertSessionRevision(revision);
  if (bg.status !== "granted") {
    throw new Error("Za GPS je potrebna dozvola za lokaciju u pozadini.");
  }

  await trackingLock(async () => {
    assertSessionRevision(revision);

    // Registration alone does not prove that native updates are still running.
    // Reapply options on every explicit start/recovery. Expo updates an existing
    // task and renews its location subscription without deleting queued writes.
    const previous = await getGpsTrackingState();
    assertSessionRevision(revision);
    const target = { ...params, owner, generation: newTraceId(), startedAt: Date.now() };
    if (nativeGpsIngress.enabled) await nativeGpsIngress.configure({ ...target, committed: false });
    mobileDiagnostic("info", "operation.started", { operation: "gps.native.start" });
    try {
      await startNativeLocationUpdates();
    mobileDiagnostic("info", "operation.completed", { operation: "gps.native.start" });
    assertSessionRevision(revision);
    await AsyncStorage.setItem(TRACKING_STATE_KEY, JSON.stringify(target));
    assertSessionRevision(revision);
    if (nativeGpsIngress.enabled) await nativeGpsIngress.configure({ ...target, committed: true });
    assertSessionRevision(revision);
    mobileDiagnostic("info", "operation.completed", { operation: "gps.target.saved" });
    } catch (error) {
      if (nativeGpsIngress.enabled) {
        // A failed start cannot reassign old measurements. Configuration never clears the journal.
        const currentOwner = offlineOwner(await readSession(), config.apiUrl);
        await nativeGpsIngress.configure(currentOwner === owner && previous?.owner === owner && previous.generation && previous.startedAt
          ? { ...previous, owner, generation: previous.generation, startedAt: previous.startedAt, committed: true } : null);
        if (previous) await AsyncStorage.setItem(TRACKING_STATE_KEY, JSON.stringify(previous));
        else await AsyncStorage.removeItem(TRACKING_STATE_KEY);
      }
      mobileDiagnostic("warn", "operation.failed", { operation: "gps.native.start", errorKind: "unexpected" });
      throw error;
    }
  });
}

export async function stopGpsTracking(expectedOwner?: string): Promise<void> {
  const owner = expectedOwner ?? offlineOwner(await readSession(), config.apiUrl);
  await trackingLock(async () => {
    const state = await getGpsTrackingState();
    if (state?.owner && state.owner !== owner) return;
    if (nativeGpsIngress.enabled) await nativeGpsIngress.configure(null);
    await AsyncStorage.removeItem(TRACKING_STATE_KEY);
    const started = await Location.hasStartedLocationUpdatesAsync(GPS_TASK_NAME);
    if (started) {
      await Location.stopLocationUpdatesAsync(GPS_TASK_NAME);
    }
  });
}

export async function getGpsTrackingState(): Promise<GpsTrackingState | null> {
  const raw = await AsyncStorage.getItem(TRACKING_STATE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as GpsTrackingState;
  } catch {
    return null;
  }
}

export async function sendGpsLog(location: Location.LocationObject): Promise<void> {
  const state = await getGpsTrackingState();
  const session = await readSession();
  gpsBridgeCheckpoint("identity");
  const owner = offlineOwner(session, config.apiUrl);
  if (!state?.vehicleId || !session?.token || !owner || state.owner !== owner) {
    mobileDiagnostic("warn", "operation.failed", { operation: "gps.measurement.owner", errorKind: "aborted" });
    return;
  }

  const payload = gpsMeasurement(location, state.vehicleId, state.tourId);
  if (!payload) {
    mobileDiagnostic("warn", "operation.failed", { operation: "gps.measurement.invalid" });
    return;
  }

  mobileDiagnostic("info", "operation.started", { operation: "gps.measurement.submit" });
  gpsBridgeCheckpoint("submit");
  await api.postQueuedForOwner("/api/gps-logs", payload, owner);
  // The queue can return before server acceptance; HTTP diagnostics prove delivery.
  mobileDiagnostic("info", "operation.completed", { operation: "gps.measurement.handedoff" });
}

export async function flushGpsQueue(): Promise<void> {
  await api.flushOfflineWrites();
}

export function startGpsQueueSyncLoop(): () => void {
  if (!gpsQueueSyncInterval) {
    gpsQueueSyncInterval = setInterval(() => {
      void flushGpsQueue();
    }, 20_000);
  }

  if (!gpsQueueNetInfoUnsubscribe) {
    gpsQueueNetInfoUnsubscribe = NetInfo.addEventListener((state) => {
      if (state.isConnected) {
        void flushGpsQueue();
      }
    });
  }

  return () => {
    if (gpsQueueSyncInterval) {
      clearInterval(gpsQueueSyncInterval);
      gpsQueueSyncInterval = null;
    }
    if (gpsQueueNetInfoUnsubscribe) {
      gpsQueueNetInfoUnsubscribe();
      gpsQueueNetInfoUnsubscribe = null;
    }
  };
}

