import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunSummary } from "./types";

const db = vi.hoisted(() => ({ map: new Map<string, string>() }));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => db.map.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      db.map.set(key, value);
    },
    removeItem: async (key: string) => {
      db.map.delete(key);
    },
    multiRemove: async (keys: string[]) => {
      for (const key of keys) db.map.delete(key);
    },
  },
}));

import {
  clearPendingSync,
  loadLocalRuns,
  loadPendingSync,
  saveLocalRuns,
  savePendingSync,
} from "./local-store";

function run(i: number, withDetail = true): RunSummary {
  const start = new Date(Date.UTC(2026, 11, 1) - i * 86_400_000 * 0.7);
  return {
    id: `garmin-${i}`,
    source: "garmin",
    sport: "running",
    startTime: start.toISOString(),
    distanceM: 5000 + i,
    durationS: 1800,
    avgSpeed: 2.8,
    hrHist: withDetail ? Object.fromEntries(Array.from({ length: 80 }, (_, k) => [String(90 + k), 20 + k])) : undefined,
    track: withDetail
      ? Array.from({ length: 80 }, (_, k) => ({ lat: 50.123456789 + k / 1000, lon: 19.123456789 + k / 1000 }))
      : undefined,
  };
}

describe("run storage for a long Garmin history", () => {
  beforeEach(() => db.map.clear());

  it("round-trips thousands of runs without losing or duplicating any", async () => {
    const runs = Array.from({ length: 6000 }, (_, i) => run(i, i < 100));
    await saveLocalRuns(runs);
    const loaded = await loadLocalRuns();
    expect(loaded).toHaveLength(6000);
    expect(new Set(loaded.map((r) => r.id)).size).toBe(6000);
  });

  it("keeps every stored value small enough for Android's single-row read limit", async () => {
    const runs = Array.from({ length: 6000 }, (_, i) => run(i, i < 100));
    await saveLocalRuns(runs);
    const sizes = [...db.map.entries()]
      .filter(([key]) => key.startsWith("app.runs"))
      .map(([, value]) => value.length);
    expect(sizes.length).toBeGreaterThan(5);
    expect(Math.max(...sizes)).toBeLessThan(1_500_000);
  });

  it("migrates the old single-key store on the next save and removes it", async () => {
    const legacy = Array.from({ length: 50 }, (_, i) => run(i, false));
    db.map.set("app.runs", JSON.stringify(legacy));
    expect(await loadLocalRuns()).toHaveLength(50);
    await saveLocalRuns(legacy);
    expect(db.map.has("app.runs")).toBe(false);
    expect(await loadLocalRuns()).toHaveLength(50);
  });

  it("drops years that no longer have runs (backup restore with less history)", async () => {
    await saveLocalRuns([run(0, false), run(600, false), run(1500, false)]);
    const before = [...db.map.keys()].filter((k) => k.startsWith("app.runs.y."));
    expect(before.length).toBeGreaterThan(1);
    await saveLocalRuns([run(0, false)]);
    const after = [...db.map.keys()].filter((k) => k.startsWith("app.runs.y."));
    expect(after).toHaveLength(1);
    expect(await loadLocalRuns()).toHaveLength(1);
  });

  it("does not rewrite years that did not change (cheap checkpoints)", async () => {
    const runs = Array.from({ length: 800 }, (_, i) => run(i, false));
    await saveLocalRuns(runs);
    const oldKey = [...db.map.keys()].find((k) => k.endsWith("2025"));
    expect(oldKey).toBeDefined();
    const snapshot = db.map.get(oldKey!);
    await saveLocalRuns([run(-5, false), ...runs]);
    expect(db.map.get(oldKey!)).toBe(snapshot);
    expect(await loadLocalRuns()).toHaveLength(801);
  });

  it("survives a corrupted year without losing the other years", async () => {
    await saveLocalRuns([run(0, false), run(700, false)]);
    const key = [...db.map.keys()].find((k) => k.endsWith("2026"))!;
    db.map.set(key, "{not json");
    const loaded = await loadLocalRuns();
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.every((r) => r.startTime.startsWith("2026") === false)).toBe(true);
  });

  it("remembers an unfinished history sync until it is covered", async () => {
    expect(await loadPendingSync()).toBeNull();
    await savePendingSync({ days: 0, at: "2026-12-03T10:00:00.000Z" });
    expect(await loadPendingSync()).toEqual({ days: 0, at: "2026-12-03T10:00:00.000Z" });
    await clearPendingSync();
    expect(await loadPendingSync()).toBeNull();
  });
});
