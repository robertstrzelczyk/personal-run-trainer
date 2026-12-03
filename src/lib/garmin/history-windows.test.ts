import { describe, expect, it } from "vitest";
import {
  ACTIVITY_LIST_CHUNK_DAYS,
  FULL_HISTORY_DAYS,
  GarminHttpError,
  collectActivityWindows,
  type GarminActivityItem,
} from "./personal-api";

function item(id: string, day: string): GarminActivityItem {
  return { id, startTime: `${day}T08:00:00.000Z`, sport: "running" };
}

/** Garmin search: 500 gdy w oknie jest więcej niż `limit` aktywności. */
function fakeGarmin(all: GarminActivityItem[], limit = 45) {
  const calls: Array<[string, string]> = [];
  const fetchWindow = async (from: string, to: string) => {
    calls.push([from, to]);
    const inside = all.filter((a) => a.startTime.slice(0, 10) >= from && a.startTime.slice(0, 10) <= to);
    if (inside.length > limit) throw new GarminHttpError(500, "too many");
    return inside;
  };
  return { fetchWindow, calls };
}

describe("history listing windows", () => {
  it("reaches back far enough to cover the whole Garmin Connect era", () => {
    expect(FULL_HISTORY_DAYS).toBeGreaterThanOrEqual(365 * 18);
  });

  it("lists newest windows first and returns everything sorted newest first", async () => {
    const all = [item("1", "2026-11-01"), item("2", "2026-05-01"), item("3", "2025-12-01")];
    const { fetchWindow, calls } = fakeGarmin(all);
    const result = await collectActivityWindows("2025-11-01", "2026-12-03", fetchWindow, { pauseMs: 0 });
    expect(result.incomplete).toBe(false);
    expect(result.items.map((i) => i.id)).toEqual(["1", "2", "3"]);
    expect(calls[0][1]).toBe("2026-12-03");
    expect(calls.at(-1)?.[0]).toBe("2025-11-01");
  });

  it("covers every day exactly once, with no gaps between windows", async () => {
    const { fetchWindow, calls } = fakeGarmin([]);
    await collectActivityWindows("2026-01-01", "2026-12-31", fetchWindow, { pauseMs: 0 });
    const days = new Set<string>();
    for (const [from, to] of calls) {
      for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
        const key = d.toISOString().slice(0, 10);
        expect(days.has(key)).toBe(false);
        days.add(key);
      }
    }
    expect(days.size).toBe(365);
  });

  it("splits a crowded window down to single days and loses nothing", async () => {
    // 200 aktywności w jednym tygodniu: okno 90 dni, potem połowy, aż do pojedynczych dni
    const all: GarminActivityItem[] = [];
    for (let i = 0; i < 70; i++) all.push(item(`a${i}`, "2026-03-10"));
    for (let i = 0; i < 60; i++) all.push(item(`b${i}`, "2026-03-11"));
    for (let i = 0; i < 5; i++) all.push(item(`c${i}`, "2026-03-20"));
    const { fetchWindow } = fakeGarmin(all, 45);
    const result = await collectActivityWindows("2026-01-01", "2026-06-30", fetchWindow, { pauseMs: 0 });
    // dzień z 70 i 60 wynikami przekracza limit nawet po podziale — to pojedynczy dzień, więc pomijamy
    expect(result.items.filter((i) => i.id.startsWith("c"))).toHaveLength(5);
    expect(result.incomplete).toBe(true);
    expect(result.warnings.some((w) => w.includes("2026-03-10"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("2026-03-11"))).toBe(true);
  });

  it("recovers every activity when only wide windows are too crowded", async () => {
    const all: GarminActivityItem[] = [];
    for (let day = 1; day <= 28; day++) {
      for (let k = 0; k < 3; k++) all.push(item(`d${day}-${k}`, `2026-02-${String(day).padStart(2, "0")}`));
    }
    const { fetchWindow } = fakeGarmin(all, 45);
    const result = await collectActivityWindows("2026-01-01", "2026-03-31", fetchWindow, { pauseMs: 0 });
    expect(result.items).toHaveLength(84);
    expect(result.incomplete).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("keeps what it already has when Garmin rate-limits mid-history", async () => {
    const all = [item("new", "2026-11-20"), item("old", "2024-01-05")];
    let call = 0;
    const result = await collectActivityWindows(
      "2020-01-01",
      "2026-12-03",
      async (from, to) => {
        call += 1;
        if (call > 3) throw new GarminHttpError(429, "limit");
        return all.filter((a) => a.startTime.slice(0, 10) >= from && a.startTime.slice(0, 10) <= to);
      },
      { pauseMs: 0 },
    );
    expect(result.incomplete).toBe(true);
    expect(result.items.map((i) => i.id)).toContain("new");
    expect(result.warnings[0]).toMatch(/ponownie/);
  });

  it("fails loudly when the very first window is rejected", async () => {
    await expect(
      collectActivityWindows(
        "2026-01-01",
        "2026-06-30",
        async () => {
          throw new GarminHttpError(429, "limit");
        },
        { pauseMs: 0 },
      ),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      collectActivityWindows(
        "2026-01-01",
        "2026-06-30",
        async () => {
          throw new GarminHttpError(401, "key");
        },
        { pauseMs: 0 },
      ),
    ).rejects.toMatchObject({ status: 401 });
  });

  it("never gives up on a bad key halfway through the history", async () => {
    let call = 0;
    await expect(
      collectActivityWindows(
        "2020-01-01",
        "2026-12-03",
        async () => {
          call += 1;
          if (call > 2) throw new GarminHttpError(403, "expired");
          return [];
        },
        { pauseMs: 0 },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("skips one stubborn day and continues with older history", async () => {
    const all = [item("keep", "2025-05-05")];
    const result = await collectActivityWindows(
      "2025-01-01",
      "2025-12-31",
      async (from, to) => {
        if (from === "2025-08-15" && to === "2025-08-15") throw new GarminHttpError(502, "bad gateway");
        if (from <= "2025-08-15" && to >= "2025-08-15" && from !== to) throw new GarminHttpError(500, "crowded");
        return all.filter((a) => a.startTime.slice(0, 10) >= from && a.startTime.slice(0, 10) <= to);
      },
      { pauseMs: 0 },
    );
    expect(result.items.map((i) => i.id)).toEqual(["keep"]);
    expect(result.incomplete).toBe(true);
    expect(result.warnings.some((w) => w.includes("2025-08-15"))).toBe(true);
  });

  it("walks 20 years of empty history in a bounded number of requests", async () => {
    const { fetchWindow, calls } = fakeGarmin([]);
    const end = new Date("2026-12-03T12:00:00Z");
    const start = new Date(end.getTime() - FULL_HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
    await collectActivityWindows(start, "2026-12-03", fetchWindow, { pauseMs: 0 });
    expect(calls.length).toBeLessThanOrEqual(Math.ceil(FULL_HISTORY_DAYS / ACTIVITY_LIST_CHUNK_DAYS) + 1);
  });
});
