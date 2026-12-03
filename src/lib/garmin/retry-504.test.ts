import { describe, expect, it, vi } from "vitest";
import { GarminHttpError, shouldSplitActivityWindow } from "./personal-api";
import { retryWaitMs, withRetry429 } from "./rate-limit";

describe("Garmin 504", () => {
  it("retries a gateway timeout and does not retry a rejected key", () => {
    expect(retryWaitMs(504, 0)).toBe(1000);
    expect(retryWaitMs(504, 1)).toBe(2000);
    expect(retryWaitMs(429, 0)).toBe(2500);
    expect(retryWaitMs(401, 0)).toBeNull();
    expect(retryWaitMs(400, 0)).toBeNull();
    // 500 z wyszukiwania to „za dużo wyników”: powtórzenie nic nie da, okno ma się podzielić
    expect(retryWaitMs(500, 0)).toBeNull();
  });

  it("splits a wide window after 504 and a crowded window after 500 down to one day", () => {
    expect(shouldSplitActivityWindow(504, 27)).toBe(true);
    expect(shouldSplitActivityWindow(504, 7)).toBe(false);
    expect(shouldSplitActivityWindow(500, 3)).toBe(true);
    expect(shouldSplitActivityWindow(500, 1)).toBe(true);
    expect(shouldSplitActivityWindow(500, 0)).toBe(false);
    expect(shouldSplitActivityWindow(401, 27)).toBe(false);
  });

  it("repeats a 504 and then returns the later success", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const pending = withRetry429(async () => {
      calls += 1;
      if (calls < 3) throw new GarminHttpError(504, "timeout");
      return "ok";
    });
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBe("ok");
    expect(calls).toBe(3);
    vi.useRealTimers();
  });
});
