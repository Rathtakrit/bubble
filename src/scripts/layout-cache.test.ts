// @ts-expect-error node:test has no types in this repo
import test from "node:test";
// @ts-expect-error node:assert has no types in this repo
import assert from "node:assert/strict";
import { layoutCacheKey, loadLayouts } from "./layout-cache.ts";
import type { LayoutEntry, LayoutStore } from "./layout-cache.ts";
import { bubblesOn, dayLayoutsFromPacked, packDayLayouts } from "../lib/layout.ts";
import type { DayLayouts } from "../lib/layout.ts";
import type { Company, ValuePoint } from "../lib/data-state.ts";

function sample(): DayLayouts {
  return {
    first: "2026-01-01", last: "2026-01-01", edgeGap: 0.2, dealGap: 0.4,
    days: new Map([["2026-01-01", new Map([["a", { x: 50, y: 50, r: 10 }]])]]),
  };
}

function memoryStore(entry?: LayoutEntry): LayoutStore & { entry?: LayoutEntry; removed: boolean } {
  return {
    entry, removed: false,
    async read() { return this.entry; },
    async remove() { this.removed = true; this.entry = undefined; },
    async write(_dataset, next) { this.entry = next; },
  };
}

test("cache key is stable, and changes with data, data set or worker bundle", async () => {
  const data = { values: [{ value: 10 }] };
  const key = await layoutCacheKey("ai", "/layout.A.js", data);
  assert.equal(await layoutCacheKey("ai", "/layout.A.js", structuredClone(data)), key);
  assert.notEqual(await layoutCacheKey("ai", "/layout.A.js", { values: [{ value: 11 }] }), key);
  assert.notEqual(await layoutCacheKey("dotcom", "/layout.A.js", data), key);
  assert.notEqual(await layoutCacheKey("ai", "/layout.B.js", data), key);
});

test("first load computes and saves; repeat load installs cloned Maps without computing", async () => {
  const store = memoryStore();
  let computations = 0;
  const compute = async () => { computations++; return sample(); };
  let installed: DayLayouts | undefined;
  await loadLayouts(store, "ai", "key", compute, (layouts) => { installed = layouts; });
  assert.equal(computations, 1);
  assert.equal(store.entry?.layouts, installed);
  store.entry = structuredClone(store.entry);
  await loadLayouts(store, "ai", "key", compute, (layouts) => { installed = layouts; });
  assert.equal(computations, 1);
  assert.equal(installed?.days.get("2026-01-01")?.get("a")?.r, 10);
});

test("changed data removes the old entry and computes a replacement", async () => {
  const oldKey = await layoutCacheKey("ai", "worker.js", { value: 10 });
  const newKey = await layoutCacheKey("ai", "worker.js", { value: 20 });
  const old = sample();
  const next = sample();
  const store = memoryStore({ key: oldKey, layouts: old });
  await loadLayouts(store, "ai", newKey, async () => {
    assert.equal(store.removed, true);
    return next;
  }, (layouts) => assert.equal(layouts, next));
  assert.equal(store.entry?.key, newKey);
});

test("throwing reads and writes still compute and install without rejecting", async () => {
  let computed = false;
  let installed = false;
  const store: LayoutStore = {
    async read() { throw new Error("blocked"); },
    async remove() { throw new Error("blocked"); },
    async write() { throw new Error("quota"); },
  };
  await loadLayouts(store, "ai", "key", async () => { computed = true; return sample(); }, () => {
    installed = true;
  });
  assert.equal(computed, true);
  assert.equal(installed, true);
});

test("a broken entry or failed deletion falls back to the worker", async () => {
  for (const layouts of [{ ...sample(), days: {} }, {
    ...sample(), days: new Map([["2026-01-01", new Map([["a", { x: NaN, y: 50, r: 10 }]])]]),
  }]) {
    const store = memoryStore({ key: "key", layouts: layouts as DayLayouts });
    store.remove = async () => { throw new Error("blocked deletion"); };
    let computed = false;
    await loadLayouts(store, "ai", "key", async () => { computed = true; return sample(); }, () => {});
    assert.equal(computed, true);
  }
});

test("packed layouts round-trip through structured clone and reject malformed coords", async () => {
  const raw: DayLayouts = {
    first: "2026-01-01",
    last: "2026-01-03",
    edgeGap: 0.2,
    dealGap: 0.4,
    days: new Map([
      ["2026-01-01", new Map([["a", { x: 40, y: 50, r: 10 }]])],
      ["2026-01-02", new Map([["a", { x: 42, y: 50, r: 11 }], ["b", { x: 65, y: 50, r: 8 }]])],
      ["2026-01-03", new Map([["b", { x: 60, y: 52, r: 9 }]])],
    ]),
  };
  const packed = dayLayoutsFromPacked(packDayLayouts(raw));
  const store = memoryStore();
  let computations = 0;
  let installed: DayLayouts | undefined;
  const key1 = await layoutCacheKey("ai", "/_astro/layout.worker.AAA.js", { v: 1 });
  await loadLayouts(store, "ai", key1, async () => { computations++; return packed; }, (l) => { installed = l; });
  assert.equal(computations, 1);
  store.entry = structuredClone(store.entry);
  await loadLayouts(store, "ai", key1, async () => { computations++; return packed; }, (l) => { installed = l; });
  assert.equal(computations, 1);

  const companies: Company[] = [
    { id: "a", name: "Alpha", kind: "listed", first_mention: "2026-01-01", ended: "2026-01-02", source: "https://example.com" },
    { id: "b", name: "Beta", kind: "listed", first_mention: "2026-01-02", source: "https://example.com" },
  ];
  const values: ValuePoint[] = [
    { company: "a", date: "2026-01-01", value_usd_bn: 100, what: "market_cap", source: "https://example.com" },
    { company: "b", date: "2026-01-02", value_usd_bn: 80, what: "market_cap", source: "https://example.com" },
  ];
  for (const date of ["2026-01-01", "2026-01-02", "2026-01-03"]) {
    assert.deepStrictEqual(
      bubblesOn(date, companies, values, [], installed),
      bubblesOn(date, companies, values, [], raw),
      `packed bubblesOn mismatch on ${date}`,
    );
  }

  // Data change invalidates cached packed entry.
  const dataKey = await layoutCacheKey("ai", "/_astro/layout.worker.AAA.js", { v: 2 });
  const nextData = dayLayoutsFromPacked(packDayLayouts({
    ...raw,
    days: new Map([
      ["2026-01-01", new Map([["a", { x: 45, y: 50, r: 12 }]])],
      ["2026-01-02", new Map([["a", { x: 45, y: 50, r: 12 }], ["b", { x: 65, y: 50, r: 8 }]])],
      ["2026-01-03", new Map([["b", { x: 60, y: 52, r: 9 }]])],
    ]),
  }));
  await loadLayouts(store, "ai", dataKey, async () => { computations++; return nextData; }, (l) => { installed = l; });
  assert.equal(store.removed, true);
  assert.equal(computations, 2);
  assert.equal(bubblesOn("2026-01-01", companies, values, [], installed)[0]?.r, 12);

  // Build (workerUrl) change invalidates cached packed entry.
  store.removed = false;
  const buildKey = await layoutCacheKey("ai", "/_astro/layout.worker.BBB.js", { v: 2 });
  await loadLayouts(store, "ai", buildKey, async () => { computations++; return packed; }, (l) => { installed = l; });
  assert.equal(store.removed, true);
  assert.equal(computations, 3);
  assert.equal(bubblesOn("2026-01-01", companies, values, [], installed)[0]?.r, 10);

  // Malformed packed entries fall back to recompute.
  for (const mutate of [
    (p: DayLayouts) => { p.packed!.coords[2] = -2; },
    (p: DayLayouts) => { p.packed!.coords[0] = NaN; },
    (p: DayLayouts) => { p.packed!.coords = p.packed!.coords.subarray(0, 3); },
    (p: DayLayouts) => { p.packed!.ids = ["a", "a"]; },
  ]) {
    const broken = structuredClone(packed);
    mutate(broken);
    const badStore = memoryStore({ key: buildKey, layouts: broken });
    let recomputed = false;
    await loadLayouts(badStore, "ai", buildKey, async () => { recomputed = true; return packed; }, () => {});
    assert.equal(recomputed, true);
  }

  assert.deepStrictEqual(bubblesOn("2026-01-02x", companies, values, [], installed), []);
  const partial: DayLayouts = {
    ...raw,
    days: new Map([
      ["2026-01-01", new Map([["a", { x: 40, y: 50, r: 10 }]])],
      ["2026-01-03", new Map([["b", { x: 60, y: 52, r: 9 }]])],
    ]),
  };
  assert.throws(() => packDayLayouts(partial), /Missing layout for 2026-01-02/);
});
