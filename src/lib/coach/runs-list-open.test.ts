import { describe, expect, it } from "vitest";
import { fitnessSummary } from "../analytics/fitness";
import { startOfDay } from "../analytics/load";
import { comparePlanToRuns } from "./adherence";
import { recommendForDay } from "./recommend";
import type { Profile, RunSummary } from "../types";

const profile: Profile = {
  age: 35,
  sex: "male",
  maxHr: 185,
  restHr: 55,
  goal: "fitness",
  daysPerWeek: 4,
};

/** Kilka lat biegania co drugi dzień plus gęsty bieżący miesiąc. */
function history(older: number, end = new Date(2026, 11, 28, 12)): RunSummary[] {
  const runs: RunSummary[] = [];
  for (let i = 0; i < 20; i++) {
    const start = new Date(end);
    start.setDate(start.getDate() - i);
    const distanceM = 8000 + (i % 5) * 1000;
    const durationS = 2400 + (i % 4) * 300;
    runs.push({
      id: `m-${i}`,
      source: "garmin",
      sport: "running",
      startTime: start.toISOString(),
      distanceM,
      durationS,
      avgSpeed: distanceM / durationS,
      avgHr: 140,
    });
  }
  for (let i = 0; i < older; i++) {
    const start = new Date(end);
    start.setDate(start.getDate() - 40 - i * 2);
    const distanceM = 7000 + (i % 5) * 800;
    const durationS = 2200 + (i % 4) * 200;
    runs.push({
      id: `r-${i}`,
      source: "garmin",
      sport: i % 9 === 0 ? "cycling" : "running",
      startTime: start.toISOString(),
      distanceM,
      durationS,
      avgSpeed: distanceM / durationS,
      avgHr: 142,
    });
  }
  return runs;
}

function monthKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** To samo, co zakładka przy pierwszym wejściu: forma raz, plan tylko dla otwartego miesiąca, bez adaptacji. */
function openCurrentMonth(runs: RunSummary[], now: Date) {
  const open = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const running = runs.filter((r) => (r.sport ?? "running") === "running");
  const fitness = fitnessSummary(running, profile, [], now);
  const seen = new Set<string>();
  let plans = 0;
  for (const run of runs) {
    if (monthKey(run.startTime) !== open) continue;
    if ((run.sport ?? "running") !== "running") continue;
    const day = startOfDay(run.startTime);
    const key = day.toDateString();
    if (seen.has(key)) continue;
    seen.add(key);
    const planned = recommendForDay(running, profile, fitness, day, [], {}, { adapt: false });
    comparePlanToRuns(planned.workout, running, day, profile);
    plans += 1;
  }
  return plans;
}

describe("Biegi list open", () => {
  it("plans only the open month and stays responsive on a multi-year history", () => {
    const now = new Date(2026, 11, 28, 12);
    const runs = history(1600, now);
    const started = performance.now();
    const plans = openCurrentMonth(runs, now);
    const elapsed = performance.now() - started;

    expect(plans).toBeGreaterThan(10);
    expect(plans).toBeLessThanOrEqual(31);
    // Stara ścieżka (plan z adaptacją dla każdego dnia historii) schodziła w sekundy.
    expect(elapsed).toBeLessThan(500);
  });
});
