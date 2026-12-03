import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunSummary } from "../types";

const state = vi.hoisted(() => ({
  activities: [] as Array<{ id: string; startTime: string; sport: "running" }>,
  incomplete: false,
  warnings: [] as string[],
  behaviour: new Map<string, "ok" | "429" | "401" | "422" | "500" | "skip">(),
}));

vi.mock("./rate-limit", () => ({ pause: async () => {} }));
vi.mock("./fetch-energy", () => ({
  fetchGarminEnergy: async () => ({
    fetchedAt: "2026-06-01T10:00:00.000Z",
    body: {},
    day: { date: "2026-06-01", workouts: [] },
  }),
}));
vi.mock("./personal-api", () => {
  class GarminHttpError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return { GarminHttpError, obtainToken: async () => "token" };
});
vi.mock("./service", async () => {
  const { GarminHttpError } = await import("./personal-api");
  return {
    activitiesForDays: async () => ({
      items: state.activities,
      warnings: state.warnings,
      incomplete: state.incomplete,
    }),
    metricsForDays: async () => ({ vo2: [], warnings: [] }),
    activityFromListItem: async (_token: string, item: { id: string; startTime: string }) => {
      const mode = state.behaviour.get(item.id) ?? "ok";
      if (mode === "429") throw new GarminHttpError(429, "limit");
      if (mode === "401") throw new GarminHttpError(401, "key");
      if (mode === "422") throw new GarminHttpError(422, "fit");
      if (mode === "500") throw new GarminHttpError(500, "boom");
      if (mode === "skip") return { skipped: true };
      const run: RunSummary = {
        id: `garmin-${item.id}`,
        source: "garmin",
        sport: "running",
        startTime: item.startTime,
        distanceM: 5000,
        durationS: 1800,
        avgSpeed: 2.8,
      };
      return { run };
    },
  };
});

import { CHECKPOINT_EVERY, syncGarmin, type SyncCheckpoint } from "./client";

function seed(count: number) {
  state.activities = Array.from({ length: count }, (_, i) => ({
    id: String(1000 + i),
    startTime: new Date(Date.UTC(2026, 0, 1) - i * 86_400_000).toISOString(),
    sport: "running" as const,
  }));
}

describe("syncGarmin full history", () => {
  beforeEach(() => {
    state.behaviour.clear();
    state.incomplete = false;
    state.warnings = [];
    seed(0);
  });

  it("downloads everything and checkpoints in batches, then once more at the end", async () => {
    seed(CHECKPOINT_EVERY * 2 + 7);
    const batches: SyncCheckpoint[] = [];
    const result = await syncGarmin({
      apiKey: "k".repeat(20),
      days: 0,
      known: [],
      onProgress: () => {},
      onCheckpoint: (b) => void batches.push(b),
    });
    expect(result.runs).toHaveLength(CHECKPOINT_EVERY * 2 + 7);
    expect(result.incomplete).toBe(false);
    expect(batches.map((b) => b.runs.length)).toEqual([CHECKPOINT_EVERY, CHECKPOINT_EVERY, 7]);
    const ids = batches.flatMap((b) => b.runs.map((r) => r.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("resumes: already known runs are not downloaded again", async () => {
    seed(30);
    const known = state.activities.slice(0, 12).map((a) => ({ id: `garmin-${a.id}`, startTime: a.startTime }));
    const result = await syncGarmin({
      apiKey: "k".repeat(20),
      days: 0,
      known,
      onProgress: () => {},
    });
    expect(result.runs).toHaveLength(18);
    expect(result.alreadyKnown).toBe(12);
  });

  it("keeps the downloaded part and reports incomplete when Garmin rate-limits", async () => {
    seed(60);
    state.behaviour.set(state.activities[35].id, "429");
    const batches: SyncCheckpoint[] = [];
    const result = await syncGarmin({
      apiKey: "k".repeat(20),
      days: 0,
      known: [],
      onProgress: () => {},
      onCheckpoint: (b) => void batches.push(b),
    });
    expect(result.runs).toHaveLength(35);
    expect(result.incomplete).toBe(true);
    expect(batches.flatMap((b) => b.runs)).toHaveLength(35);
    expect(result.warnings.join(" ")).toMatch(/ponownie/);
  });

  it("saves progress even when the key is rejected mid-download", async () => {
    seed(50);
    state.behaviour.set(state.activities[25].id, "401");
    const batches: SyncCheckpoint[] = [];
    await expect(
      syncGarmin({
        apiKey: "k".repeat(20),
        days: 0,
        known: [],
        onProgress: () => {},
        onCheckpoint: (b) => void batches.push(b),
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(batches.flatMap((b) => b.runs)).toHaveLength(25);
  });

  it("does not count an unreadable FIT as an incomplete sync", async () => {
    seed(10);
    state.behaviour.set(state.activities[3].id, "422");
    const result = await syncGarmin({ apiKey: "k".repeat(20), days: 0, known: [], onProgress: () => {} });
    expect(result.runs).toHaveLength(9);
    expect(result.failed).toBe(0);
    expect(result.incomplete).toBe(false);
    expect(result.warnings.join(" ")).toMatch(/1 plików FIT/);
  });

  it("marks a server error as incomplete so the next sync retries that run", async () => {
    seed(10);
    state.behaviour.set(state.activities[2].id, "500");
    const result = await syncGarmin({ apiKey: "k".repeat(20), days: 0, known: [], onProgress: () => {} });
    expect(result.runs).toHaveLength(9);
    expect(result.failed).toBe(1);
    expect(result.incomplete).toBe(true);
  });

  it("remembers non-runs so they are not downloaded on every sync", async () => {
    seed(5);
    state.behaviour.set(state.activities[1].id, "skip");
    const result = await syncGarmin({ apiKey: "k".repeat(20), days: 0, known: [], onProgress: () => {} });
    expect(result.ignoredIds).toEqual([`garmin-${state.activities[1].id}`]);
  });

  it("propagates an incomplete activity list from the listing phase", async () => {
    seed(5);
    state.incomplete = true;
    state.warnings = ["Garmin ograniczył zapytania przy 2019-01-01…2019-03-31."];
    const result = await syncGarmin({ apiKey: "k".repeat(20), days: 0, known: [], onProgress: () => {} });
    expect(result.runs).toHaveLength(5);
    expect(result.incomplete).toBe(true);
  });

  it("does not let a failing checkpoint abort the download", async () => {
    seed(45);
    const result = await syncGarmin({
      apiKey: "k".repeat(20),
      days: 0,
      known: [],
      onProgress: () => {},
      onCheckpoint: () => {
        throw new Error("disk full");
      },
    });
    expect(result.runs).toHaveLength(45);
  });
});
