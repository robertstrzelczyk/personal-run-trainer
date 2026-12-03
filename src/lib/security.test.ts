import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { BackupError, validateBackup } from "./backup-validate";
import { assertToken, resolveBaseUrl } from "./garmin/personal-api";

const DEFAULT = "https://personal.connectapi.garmin.com";

describe("API base URL", () => {
  it("defaults to Garmin when nothing is set", () => {
    expect(resolveBaseUrl(undefined, false)).toBe(DEFAULT);
    expect(resolveBaseUrl("   ", true)).toBe(DEFAULT);
  });

  it("in a release build only follows https overrides on garmin.com", () => {
    expect(resolveBaseUrl("https://personal.connectapi.garmin.com/", false)).toBe(DEFAULT);
    expect(resolveBaseUrl("https://apis.garmin.com/x/", false)).toBe("https://apis.garmin.com/x");
    expect(resolveBaseUrl("https://attacker.example.com", false)).toBe(DEFAULT);
    expect(resolveBaseUrl("https://garmin.com.attacker.example", false)).toBe(DEFAULT);
    expect(resolveBaseUrl("https://notgarmin.com", false)).toBe(DEFAULT);
  });

  it("in dev accepts any https override and trims the trailing slash", () => {
    expect(resolveBaseUrl("https://mock.example.com/api/", true)).toBe("https://mock.example.com/api");
  });

  it("refuses plain http in a release build, even for localhost", () => {
    expect(resolveBaseUrl("http://evil.example.com", false)).toBe(DEFAULT);
    expect(resolveBaseUrl("http://127.0.0.1:4719", false)).toBe(DEFAULT);
  });

  it("allows http only for local hosts in dev", () => {
    expect(resolveBaseUrl("http://127.0.0.1:4719", true)).toBe("http://127.0.0.1:4719");
    expect(resolveBaseUrl("http://10.0.2.2:4719/", true)).toBe("http://10.0.2.2:4719");
    expect(resolveBaseUrl("http://evil.example.com", true)).toBe(DEFAULT);
  });

  it("refuses credentials in the URL, other schemes and garbage", () => {
    expect(resolveBaseUrl("https://user:pass@mock.example.com", false)).toBe(DEFAULT);
    expect(resolveBaseUrl("ftp://mock.example.com", true)).toBe(DEFAULT);
    expect(resolveBaseUrl("javascript:alert(1)", true)).toBe(DEFAULT);
    expect(resolveBaseUrl("not a url", true)).toBe(DEFAULT);
  });
});

describe("token guard", () => {
  it("rejects values that could break out of an Authorization header", () => {
    expect(() => assertToken("abc\r\nX-Evil: 1")).toThrow();
    expect(() => assertToken("short")).toThrow();
    expect(() => assertToken(undefined)).toThrow();
    expect(() => assertToken("a".repeat(9000))).toThrow();
    expect(assertToken("eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl")).toBe("eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl");
  });
});

function goodBackup(): Record<string, unknown> {
  return {
    version: 1,
    exportedAt: "2026-06-01T10:00:00.000Z",
    profile: { age: 36, sex: "male", maxHr: 185, restHr: 55, goal: "10k", daysPerWeek: 4 },
    runs: [
      {
        id: "1001",
        source: "garmin",
        startTime: "2026-05-30T06:00:00.000Z",
        distanceM: 10000,
        durationS: 3000,
        avgSpeed: 3.33,
        track: [{ lat: 52.2, lon: 21 }],
        hrHist: { "150": 1200 },
      },
    ],
    vo2: [{ date: "2026-05-30", value: 52 }],
    races: [{ id: "r1", name: "Półmaraton", date: "2026-09-20", distance: "half", prepareForIt: true }],
    feedback: { "1001": { rpe: 3, note: "ok" } },
    lastSync: "2026-06-01T09:00:00.000Z",
    autoSync: true,
    onboardingDone: true,
  };
}

describe("backup import validation", () => {
  it("accepts a well-formed backup", () => {
    const backup = validateBackup(goodBackup());
    expect(backup.runs).toHaveLength(1);
    expect(backup.profile.goal).toBe("10k");
    expect(backup.feedback["1001"].rpe).toBe(3);
  });

  it("rejects non-objects, missing runs and newer versions", () => {
    expect(() => validateBackup(null)).toThrow(BackupError);
    expect(() => validateBackup("x")).toThrow(BackupError);
    expect(() => validateBackup({ ...goodBackup(), runs: undefined })).toThrow(BackupError);
    expect(() => validateBackup({ ...goodBackup(), version: 99 })).toThrow(/nowszej wersji/);
    expect(() => validateBackup({ ...goodBackup(), version: "1" })).toThrow(BackupError);
  });

  it("rejects out-of-range or wrongly typed profile values", () => {
    const base = goodBackup();
    const profile = base.profile as Record<string, unknown>;
    expect(() => validateBackup({ ...base, profile: { ...profile, age: 500 } })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, profile: { ...profile, maxHr: "185" } })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, profile: { ...profile, sex: "x" } })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, profile: { ...profile, goal: "ultra" } })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, profile: { ...profile, deloadUntil: "jutro" } })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, profile: { ...profile, heightCm: 20 } })).toThrow(BackupError);
  });

  it("keeps manual height and Garmin weight from the profile", () => {
    const base = goodBackup();
    const profile = base.profile as Record<string, unknown>;
    const out = validateBackup({ ...base, profile: { ...profile, heightCm: 182, weightKg: 79.8 } });
    expect(out.profile.heightCm).toBe(182);
    expect(out.profile.weightKg).toBe(79.8);
  });

  it("rejects broken activities with their position", () => {
    const base = goodBackup();
    const run = (base.runs as Record<string, unknown>[])[0];
    expect(() => validateBackup({ ...base, runs: [{ ...run, distanceM: -5 }] })).toThrow(/aktywność 1/);
    expect(() => validateBackup({ ...base, runs: [{ ...run, startTime: "wczoraj" }] })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, runs: [{ ...run, source: "evil" }] })).toThrow(BackupError);
    expect(() => validateBackup({ ...base, runs: [run, run] })).toThrow(/powtórzone/);
    expect(() =>
      validateBackup({ ...base, runs: [{ ...run, track: [{ lat: 200, lon: 0 }] }] }),
    ).toThrow(BackupError);
  });

  it("drops unknown keys from activities instead of storing them", () => {
    const base = goodBackup();
    const run = (base.runs as Record<string, unknown>[])[0];
    const out = validateBackup({
      ...base,
      runs: [{ ...run, avgHr: 150, injected: "x".repeat(1000), nested: { a: 1 } }],
    });
    expect(out.runs[0].avgHr).toBe(150);
    expect(out.runs[0]).not.toHaveProperty("injected");
    expect(out.runs[0]).not.toHaveProperty("nested");
  });

  it("refuses prototype-pollution keys", () => {
    const polluted = JSON.parse(
      '{"version":1,"profile":{"age":36,"sex":"male","maxHr":185,"restHr":55,"goal":"10k","daysPerWeek":4},' +
        '"runs":[],"feedback":{"__proto__":{"rpe":1}}}',
    );
    expect(() => validateBackup(polluted)).toThrow(BackupError);
    expect(({} as Record<string, unknown>).rpe).toBeUndefined();
  });

  it("refuses oversized lists", () => {
    const base = goodBackup();
    const race = (base.races as unknown[])[0];
    expect(() => validateBackup({ ...base, races: Array.from({ length: 501 }, () => race) })).toThrow(BackupError);
  });
});

const SRC = join(__dirname, "..");
const APP = join(__dirname, "..", "..", "app");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

describe("source hygiene", () => {
  const files = [...walk(SRC), ...walk(APP)];

  it("never logs tokens, keys or whole responses", () => {
    const offenders = files.filter((file) =>
      /console\.(log|debug|info)\([^)]*(token|apiKey|api_key|authorization|password)/i.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(offenders.map((f) => relative(SRC, f))).toEqual([]);
  });

  it("has no hardcoded secrets, JWTs or private keys", () => {
    const patterns = [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
      /AKIA[0-9A-Z]{16}/,
      /sk_(live|test)_[A-Za-z0-9]{16,}/,
    ];
    const offenders = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return patterns.some((pattern) => pattern.test(text));
    });
    expect(offenders.map((f) => relative(SRC, f))).toEqual([]);
  });

  it("uses plain http only for local development hosts", () => {
    const allowed = /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:|\/|$)/;
    const offenders: string[] = [];
    for (const file of files) {
      for (const match of readFileSync(file, "utf8").matchAll(/["'`](http:\/\/[^"'`\s]+)["'`]/g)) {
        if (!allowed.test(match[1])) offenders.push(`${relative(SRC, file)}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the Garmin key in SecureStore, not AsyncStorage", () => {
    const key = readFileSync(join(__dirname, "garmin-key.ts"), "utf8");
    expect(key).toMatch(/expo-secure-store/);
    expect(key).not.toMatch(/AsyncStorage/);
  });
});
