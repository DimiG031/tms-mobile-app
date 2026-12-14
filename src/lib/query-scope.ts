import { offlineOwner } from "@/lib/offline-owner";

export function queryScopeOwner(session: unknown, apiUrl: string): string | null {
  const owner = offlineOwner(session, apiUrl);
  if (!owner) return null;
  const user = (session as {user: {role?: unknown}}).user;
  return JSON.stringify([owner, typeof user.role === "string" ? user.role : null]);
}
export type QueryStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<unknown>;
  removeItem: (key: string) => Promise<unknown>;
};
export function queryCacheKey(owner: string): string {
  return `tms-query-cache-v3:${encodeURIComponent(owner)}`;
}
/** A retired provider cannot restore/persist data after its session boundary. */
export function scopedQueryStorage(storage: QueryStorage, active: () => boolean) {
  return {
    getItem: async (key: string) => {
      if (!active()) return null;
      const value = await storage.getItem(key);
      return active() ? value : null;
    },
    setItem: async (key: string, value: string) => { if (active()) await storage.setItem(key, value); },
    removeItem: async (key: string) => { if (active()) await storage.removeItem(key); }
  };
}

/** Only a connection failure may retain the last successful result for the supported offline screens. */
export function shouldRetainOfflineHomeQuery(query: {
  queryKey: readonly unknown[];
  state: { status: string; data: unknown; error: unknown };
}): boolean {
  const [name] = query.queryKey;
  if (name !== "dashboard" && name !== "tour-stops" && name !== "tour-details") return false;
  const { status, data, error } = query.state;
  if (status !== "error" || data === undefined || !error || typeof error !== "object") return false;

  const failure = error as { isNetwork?: boolean; status?: number; isInactive?: boolean };
  if (failure.isInactive) return false;
  return failure.isNetwork === true || failure.status === 502 ||
    failure.status === 503 || failure.status === 504;
}
