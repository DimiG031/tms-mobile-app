import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function compile(file: string) {
  return ts.transpileModule(fs.readFileSync(new URL("../" + file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
}
const snapshot: any = {};
vm.runInNewContext(compile("src/lib/gpsQueueSnapshot.ts"), { exports: snapshot, require: () => ({}) });
const summary: any = {};
vm.runInNewContext(compile("src/lib/gpsQueueInspection.ts"), { exports: summary, Date, require: () => snapshot });
const now = Date.parse("2026-12-07T22:45:00Z");
const row = (extra = {}) => ({ id: "private-id", method: "POST", path: "/api/gps-logs", owner: "private-owner",
  createdAt: "2026-12-07T22:33:00Z", retries: 1,
  body: { timestamp: "2026-12-07T22:33:07Z", latitude: 44, longitude: 20, token: "SYNTHETIC_SECRET" }, ...extra });
const inspected = summary.gpsQueueInspection([
  row(), row({ blocked: true, failureStatus: 409 }), row({ nextAttemptAt: now + 60000 }),
  row({ blocked: true, failureStatus: "SYNTHETIC_SECRET", nextAttemptAt: now + 120000 }),
  row({ nextAttemptAt: Infinity }), row({ nextAttemptAt: now - 1 }), row({ path: "/api/documents" })
], now);
assert.equal(inspected.gpsPending, 6);
assert.equal(inspected.gpsBlocked, 2);
assert.equal(inspected.gpsDeferred, 1);
assert.deepEqual(Array.from(inspected.failureStatuses), [409]);
assert.equal(inspected.nextRetryAt, "2026-12-07T22:46:00.000Z");
assert.equal(inspected.oldestMeasurementAt, "2026-12-07T22:33:07.000Z");
assert.ok(!/private|SYNTHETIC_SECRET|latitude|longitude|token/.test(JSON.stringify(inspected)));
assert.equal(summary.gpsQueueInspection([], now).gpsPending, 0);

let revision = 0, session: any = { token: "SYNTHETIC_SECRET" }, raw: string | null = null;
let failRead = false, changeDuringRead = false, writes = 0;
const queue: any = {};
vm.runInNewContext(compile("src/lib/offline-queue.ts"), { exports: queue, require: (name: string) => {
  if (name === "@/lib/stopActionState") return {};
  if (name === "@/lib/secure-store") return { readSession: async () => session, getSessionRevision: () => revision,
    assertSessionRevision: (expected: number) => { if (expected !== revision) throw Error("changed"); } };
  if (name === "@/lib/config") return { config: {} };
  if (name === "@/lib/offline-owner") return { offlineOwner: () => session ? "private-owner" : null };
  if (name === "@react-native-async-storage/async-storage") return { default: {
    getItem: async () => { if (failRead) throw Error("SYNTHETIC_SECRET"); if (changeDuringRead) revision++; return raw; },
    setItem: () => { writes++; throw Error("inspection must not write"); }, removeItem: () => { writes++; throw Error("inspection must not remove"); }
  } };
  throw Error("unexpected dependency " + name);
} });
assert.equal((await queue.inspectOfflineWriteQueue()).length, 0);
raw = JSON.stringify([row(), row({ owner: "other-owner" }), row({ owner: undefined })]);
assert.equal((await queue.inspectOfflineWriteQueue()).length, 1);
for (const malformed of ["", "{", "null", "{}", "[null]", '[{"id":"x"}]']) {
  raw = malformed; await assert.rejects(queue.inspectOfflineWriteQueue());
}
raw = "[]"; failRead = true; await assert.rejects(queue.inspectOfflineWriteQueue()); failRead = false;
changeDuringRead = true; await assert.rejects(queue.inspectOfflineWriteQueue()); changeDuringRead = false;
session = null; await assert.rejects(queue.inspectOfflineWriteQueue()); session = {};
assert.equal(writes, 0);

// Exercise the actual component with hooks and UI adapters; no React Native renderer/device claim.
function screen(flag?: string) {
  let slots: any[] = [], cursor = 0, effects: any[] = [], listeners: any[] = [], reads = 0;
  let answer: () => Promise<any[]> = async () => [row()];
  let activeSession: any = {};
  const jsx = (type: any, props: any) => ({ type, props });
  const exports: any = {};
  const hooks = {
    useRef: (value: any) => { const i = cursor++; return slots[i] ??= { current: value }; },
    useState: (value: any) => { const i = cursor++; if (!(i in slots)) slots[i] = value;
      return [slots[i], (next: any) => { slots[i] = next; }]; },
    useEffect: (work: any, deps: any[]) => { const i = cursor++;
      if (!effects[i] || deps.some((d, j) => d !== effects[i].deps[j])) {
        effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: work() };
      }
    }
  };
  vm.runInNewContext(compile("src/components/GpsQueueInspection.tsx"), { exports, process: { env: { EXPO_PUBLIC_GPS_RELEASE_PROBE: flag } }, Date,
    require: (name: string) => {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "react-native") return { AppState: { addEventListener: (_: string, fn: any) => {
        listeners.push(fn); return { remove: () => { listeners = listeners.filter(item => item !== fn); } };
      } } };
      if (name === "@/components/ui") return { Pressable: "button", Text: "text", View: "view" };
      if (name === "@/lib/offline-queue") return { inspectOfflineWriteQueue: async () => { reads++; return answer(); } };
      if (name === "@/lib/gpsQueueInspection") return summary;
      if (name === "@/lib/secure-store") return { getSessionRevision: () => revision };
      if (name === "@/providers/AuthProvider") return { useAuth: () => ({ session: activeSession }) };
      if (name === "@/providers/ThemeProvider") return { useTheme: () => ({ surface: {}, text: {}, accent: {} }) };
      throw Error("unexpected dependency " + name);
    }
  });
  function render() { cursor = 0; const wrapper = exports.GpsQueueInspection(); return wrapper ? wrapper.type(wrapper.props) : null; }
  function findButton(node: any): any {
    if (!node || typeof node !== "object") return;
    if (node.type === "button") return node;
    for (const child of [node.props?.children].flat()) { const found = findButton(child); if (found) return found; }
  }
  return { render, click: () => findButton(render()).props.onPress(), reads: () => reads,
    answer: (fn: typeof answer) => { answer = fn; }, changeSession: () => { activeSession = {}; revision++; render(); },
    background: () => listeners.forEach(fn => fn("background")),
    unmount: () => effects.forEach(effect => effect?.cleanup?.()) };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
for (const flag of [undefined, "0"]) { const off = screen(flag); assert.equal(off.render(), null); assert.equal(off.reads(), 0); }
const ui = screen("1");
ui.render(); assert.equal(ui.reads(), 0); // Mounting inspection cannot trigger storage, sync or HTTP.
ui.click(); await settle();
assert.match(JSON.stringify(ui.render()), /GPS zahtevi: 1/);
assert.ok(!/SYNTHETIC_SECRET|private-owner|latitude|longitude/.test(JSON.stringify(ui.render())));
ui.background(); assert.doesNotMatch(JSON.stringify(ui.render()), /GPS zahtevi: 1/);
ui.answer(async () => { throw Error("SYNTHETIC_SECRET"); }); ui.click(); await settle();
assert.match(JSON.stringify(ui.render()), /Prazan red nije potvrđen/);
assert.ok(!JSON.stringify(ui.render()).includes("SYNTHETIC_SECRET"));
let complete: (rows: any[]) => void = () => {};
ui.answer(() => new Promise(resolve => { complete = resolve; })); ui.click();
ui.changeSession(); complete([row()]); await settle();
assert.doesNotMatch(JSON.stringify(ui.render()), /GPS zahtevi: 1/);
ui.click(); ui.unmount(); complete([row()]); await settle();
console.log("GPS queue inspection: read-only, strict corruption/error distinction, owner/revision isolation, bounded private summary, opt-in release UI, background/session/unmount races pass (adapters only)");
