import { describe, expect, it } from "vitest";
import type { Profile } from "../types";
import {
  ageFromBirthDate,
  applyBodyToProfile,
  bodyMassIndex,
  buildEnergyBudget,
  mifflinStJeor,
  parseDailySummary,
  parseFitnessAge,
  parseLatestWeight,
  parseUserSettings,
} from "./model";

const profile: Profile = {
  age: 35,
  sex: "male",
  maxHr: 185,
  restHr: 55,
  goal: "10k",
  daysPerWeek: 4,
};

describe("energy budget", () => {
  it("counts age from a birthday that has not happened yet this year", () => {
    expect(ageFromBirthDate("1990-12-15", new Date("2026-06-01T12:00:00"))).toBe(35);
    expect(ageFromBirthDate("1990-01-15", new Date("2026-06-01T12:00:00"))).toBe(36);
  });

  it("uses Mifflin–St Jeor", () => {
    expect(mifflinStJeor("male", 80, 180, 30)).toBe(1780);
    expect(mifflinStJeor("female", 60, 165, 30)).toBe(1320);
  });

  it("shows a rest-day budget and adds the workout on top", () => {
    const rest = buildEnergyBudget({
      sex: "male",
      age: 30,
      heightCm: 180,
      weightKg: 80,
    });
    expect(rest?.bmrSource).toBe("mifflin");
    expect(rest?.eatWithoutWorkout).toBe(Math.round(1780 * 1.2));
    expect(rest?.eatToday).toBe(rest?.eatWithoutWorkout);
    expect(rest?.hasWorkout).toBe(false);

    const trained = buildEnergyBudget({
      sex: "male",
      age: 30,
      heightCm: 180,
      weightKg: 80,
      bmrKcal: 1700,
      activeKcal: 600,
      workoutKcal: 400,
      workoutCount: 1,
    });
    expect(trained?.bmrSource).toBe("garmin");
    expect(trained?.eatWithoutWorkout).toBe(1900);
    expect(trained?.eatToday).toBe(2300);
    expect(trained?.hasWorkout).toBe(true);
  });

  it("keeps steps in the rest-day budget when there is no workout", () => {
    const day = buildEnergyBudget({
      sex: "female",
      age: 30,
      heightCm: 165,
      weightKg: 60,
      bmrKcal: 1400,
      activeKcal: 250,
    });
    expect(day?.hasWorkout).toBe(false);
    expect(day?.eatWithoutWorkout).toBe(1650);
    expect(day?.eatToday).toBe(1650);
  });

  it("returns null without body size and without a Garmin BMR", () => {
    expect(buildEnergyBudget({ sex: "male" })).toBeNull();
  });
});

describe("body mass index", () => {
  it("rounds to one decimal and uses the WHO band of that number", () => {
    expect(bodyMassIndex(80, 180)).toEqual({ value: 24.7, band: "prawidłowa" });
    expect(bodyMassIndex(18.4, 100)?.band).toBe("niedowaga");
    expect(bodyMassIndex(18.5, 100)?.band).toBe("prawidłowa");
    expect(bodyMassIndex(24.9, 100)?.band).toBe("prawidłowa");
    expect(bodyMassIndex(25, 100)?.band).toBe("nadwaga");
    expect(bodyMassIndex(29.9, 100)?.band).toBe("nadwaga");
    expect(bodyMassIndex(30, 100)?.band).toBe("otyłość I stopnia");
    expect(bodyMassIndex(34.9, 100)?.band).toBe("otyłość I stopnia");
    expect(bodyMassIndex(35, 100)?.band).toBe("otyłość II stopnia");
    expect(bodyMassIndex(39.9, 100)?.band).toBe("otyłość II stopnia");
    expect(bodyMassIndex(40, 100)).toEqual({ value: 40, band: "otyłość III stopnia" });
  });

  it("bands the shown number, so 24.96 displays as 25.0 and is nadwaga", () => {
    expect(bodyMassIndex(24.96, 100)).toEqual({ value: 25, band: "nadwaga" });
  });

  it("stays empty until both height and weight exist", () => {
    expect(bodyMassIndex(undefined, 180)).toBeNull();
    expect(bodyMassIndex(80, undefined)).toBeNull();
    expect(bodyMassIndex(0, 180)).toBeNull();
  });
});

describe("garmin parsers", () => {
  it("reads profile biometrics in grams and centimeters", () => {
    const body = parseUserSettings(
      {
        userData: {
          gender: "MALE",
          weight: 79800,
          height: 182,
          birthDate: "1990-01-15",
          vo2MaxRunning: 52.4,
          vo2MaxCycling: 48,
          lactateThresholdHeartRate: 168,
          lactateThresholdSpeed: 3.7,
        },
      },
      new Date("2026-06-01T12:00:00"),
    );
    expect(body.sex).toBe("male");
    expect(body.weightKg).toBe(79.8);
    expect(body.heightCm).toBe(182);
    expect(body.age).toBe(36);
    expect(body.vo2MaxRunning).toBe(52.4);
    expect(body.lactateThresholdHr).toBe(168);
    expect(body.lactateThresholdSpeedMps).toBe(3.7);
  });

  it("prefers the latest weigh-in over the profile weight", () => {
    const weight = parseLatestWeight({
      calendarDate: "2026-06-01",
      weight: 75250,
      bodyFat: 14.2,
      muscleMass: 35000,
    });
    expect(weight.weightKg).toBe(75.3);
    expect(weight.bodyFatPct).toBe(14.2);
    expect(weight.muscleKg).toBe(35);
  });

  it("maps the daily summary used for the food budget", () => {
    const day = parseDailySummary(
      [
        {
          calendarDate: "2026-06-01",
          bmrKilocalories: 1750,
          activeKilocalories: 640,
          totalKilocalories: 2390,
          totalSteps: 11200,
          dailyStepGoal: 10000,
          restingHeartRate: 48,
          averageStressLevel: 28,
          bodyBatteryHighestValue: 92,
          bodyBatteryLowestValue: 24,
          moderateIntensityMinutes: 30,
          vigorousIntensityMinutes: 18,
          averageSpo2: 96,
          avgWakingRespirationValue: 14,
          sleepingSeconds: 7.5 * 3600,
          floorsAscended: 12,
        },
      ],
      "2026-06-01",
    );
    expect(day.bmrKcal).toBe(1750);
    expect(day.activeKcal).toBe(640);
    expect(day.steps).toBe(11200);
    expect(day.restingHr).toBe(48);
    expect(day.bodyBatteryHigh).toBe(92);
    expect(day.sleepS).toBe(27000);
    expect(day.spo2).toBe(96);
  });

  it("reads Garmin fitness age and ignores a payload that has none", () => {
    const age = parseFitnessAge({
      chronologicalAge: 40,
      fitnessAge: 36.80077974458017,
      achievableFitnessAge: 34.50438558682689,
      previousFitnessAge: 36.86194817157543,
      lastUpdated: "2025-05-25T00:00:00.0",
    });
    expect(age).toBe(36.8);
    expect(parseFitnessAge({ invalidReason: "USER_UNDER_AGE" })).toBeUndefined();
    expect(
      parseFitnessAge([
        { fitnessAge: 41.2, lastUpdated: "2025-01-01T00:00:00.0" },
        { fitnessAge: 36.8, lastUpdated: "2025-05-25T00:00:00.0" },
      ]),
    ).toBe(36.8);
  });
});

describe("applyBodyToProfile", () => {
  it("fills age, size and sex from Garmin without touching the goal", () => {
    const next = applyBodyToProfile(profile, {
      age: 36,
      sex: "male",
      birthDate: "1990-01-15",
      heightCm: 182,
      weightKg: 79.8,
    });
    expect(next.age).toBe(36);
    expect(next.heightCm).toBe(182);
    expect(next.weightKg).toBe(79.8);
    expect(next.goal).toBe("10k");
  });
});
