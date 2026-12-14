import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { Pressable, Text, View } from "@/components/ui";
import { inspectOfflineWriteQueue } from "@/lib/offline-queue";
import { gpsQueueInspection } from "@/lib/gpsQueueInspection";
import { getSessionRevision } from "@/lib/secure-store";
import { useAuth } from "@/providers/AuthProvider";
import { useTheme } from "@/providers/ThemeProvider";

const enabled = process.env.EXPO_PUBLIC_GPS_RELEASE_PROBE === "1";
type Result = ReturnType<typeof gpsQueueInspection>;

/** Diagnostic build only. No flush, retry, delete, native start or network call. */
export function GpsQueueInspection() {
  return enabled ? <Inspection /> : null;
}

function Inspection() {
  const theme = useTheme();
  const { session } = useAuth();
  const request = useRef(0);
  const [state, setState] = useState<{ result?: Result; revision?: number; error?: boolean; busy?: boolean }>({});
  useEffect(() => {
    request.current++;
    setState({});
    const subscription = AppState.addEventListener("change", () => { request.current++; setState({}); });
    return () => { request.current++; subscription.remove(); };
  }, [session]);

  async function refresh() {
    const current = ++request.current;
    const revision = getSessionRevision();
    setState({ busy: true });
    try {
      const result = gpsQueueInspection(await inspectOfflineWriteQueue());
      if (current === request.current && revision === getSessionRevision()) setState({ result, revision });
    } catch {
      if (current === request.current) setState({ error: true });
    }
  }
  const result = state.revision === getSessionRevision() ? state.result : undefined;
  function localTime(value?: string) {
    return value ? new Date(value).toLocaleString("sr-Latn-RS", { timeZone: "Europe/Belgrade", hour12: false }) : "—";
  }
  return (
    <View className="mt-5 rounded-xl border p-4" style={{ borderColor: theme.surface.border, backgroundColor: theme.surface.card }}>
      <Text style={{ color: theme.text.primary }} className="font-semibold">Provera lokalnog GPS reda</Text>
      <Text style={{ color: theme.text.secondary }} className="mt-2 text-xs">
        Snimak zahteva trenutnog naloga. Native dnevnik i server proveravaju se odvojeno.
      </Text>
      {result ? <Text selectable style={{ color: theme.text.primary }} className="mt-3 text-sm">
        {`GPS zahtevi: ${result.gpsPending}\nBlokirani: ${result.gpsBlocked}\nOdloženo slanje: ${result.gpsDeferred}\nHTTP razlozi blokade: ${result.failureStatuses.join(", ") || "—"}\nNajstarije merenje: ${localTime(result.oldestMeasurementAt)}\nNajnovije merenje: ${localTime(result.newestMeasurementAt)}\nSledeći pokušaj najranije: ${localTime(result.nextRetryAt)}\nNeispravna vremena: ${result.invalidMeasurementTimes}`}
      </Text> : null}
      {state.error ? <Text style={{ color: theme.text.primary }} className="mt-2 text-sm">Red nije pročitan. Prazan red nije potvrđen.</Text> : null}
      <Pressable accessibilityRole="button" disabled={state.busy} onPress={() => void refresh()}
        className="mt-3 rounded-lg px-3 py-2" style={{ backgroundColor: theme.accent.primary, opacity: state.busy ? 0.5 : 1 }}>
        <Text className="text-center font-semibold text-white">{state.busy ? "Čitanje..." : "Očitaj stanje reda"}</Text>
      </Pressable>
    </View>
  );
}
