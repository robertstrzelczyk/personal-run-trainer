import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Bez sztucznych odstępów i czekania na retry: sprawdzamy logikę, nie zegar.
vi.mock("./rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./rate-limit")>();
  return {
    ...actual,
    pause: async () => {},
    paced: <T,>(work: () => Promise<T>) => work(),
    withRetry429: <T,>(work: () => Promise<T>) => work(),
  };
});

import { FULL_HISTORY_DAYS } from "./personal-api";
import { activitiesForDays } from "./service";

/**
 * Atrapa Garmin Personal API na poziomie `fetch`: prawdziwy kod listowania (okna, dzielenie,
 * paginacja, typy aktywności) rozmawia z serwerem, który zachowuje się jak Garmin:
 * 500 gdy w oknie jest ponad ~45 aktywności, 204 bez treści dla pustego zakresu.
 */
interface FakeActivity {
  id: number;
  day: string;
  type: "running" | "walking" | "cycling";
}

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlLXRlc3Q";

function buildHistory(): FakeActivity[] {
  const out: FakeActivity[] = [];
  let id = 1;
  const today = new Date();
  const add = (daysAgo: number, type: FakeActivity["type"] = "running") => {
    const d = new Date(today.getTime() - daysAgo * 86_400_000);
    out.push({ id: id++, day: d.toISOString().slice(0, 10), type });
  };
  // Pierwszy bieg ~15 lat temu, potem regularnie co 3 dni (~1800 aktywności).
  for (let ago = 15 * 365; ago >= 5; ago -= 3) add(ago, ago % 9 === 0 ? "cycling" : ago % 7 === 0 ? "walking" : "running");
  // Gęsty tydzień: 5 dni po 30 aktywności (150 w oknie) wymusza dzielenie okien aż do pojedynczych dni.
  for (let d = 0; d < 5; d++) for (let i = 0; i < 30; i++) add(400 - d);
  return out;
}

function fakeGarmin(all: FakeActivity[]) {
  const requests: string[] = [];
  const handler = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input));
    requests.push(url.pathname + url.search);
    if (!url.pathname.endsWith("/activities/search/activities")) {
      return new Response("not found", { status: 404 });
    }
    const q = url.searchParams;
    const from = q.get("startDate") ?? "";
    const to = q.get("endDate") ?? "";
    const type = q.get("activityType");
    const start = Number(q.get("start") ?? 0);
    const limit = Number(q.get("limit") ?? 20);
    const matching = all.filter((a) => a.day >= from && a.day <= to && (!type || a.type === type));
    if (matching.length > 45) return new Response("too many", { status: 500 });
    if (matching.length === 0) return new Response(null, { status: 204 });
    const page = matching.slice(start, start + limit).map((a) => ({
      activityId: a.id,
      activityName: `Aktywność ${a.id}`,
      startTimeGMT: `${a.day} 08:00:00`,
      startTimeLocal: `${a.day} 10:00:00`,
      activityType: { typeKey: a.type },
      distance: 5000,
      duration: 1800,
      calories: 300,
    }));
    return new Response(JSON.stringify(page), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { handler, requests };
}

describe("full Garmin history listing (fetch-level fake)", () => {
  const original = globalThis.fetch;
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    globalThis.fetch = original;
  });

  it("lists the whole history from the first activity, with no loss and no duplicates", async () => {
    const all = buildHistory();
    const server = fakeGarmin(all);
    globalThis.fetch = server.handler as typeof fetch;

    const result = await activitiesForDays(TOKEN, 0);

    expect(result.incomplete).toBe(false);
    expect(result.warnings).toEqual([]);
    const ids = result.items.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(all.length);
    // najnowsze pierwsze, a pierwsza aktywność sprzed ~15 lat jest na końcu listy
    const times = result.items.map((i) => new Date(i.startTime).getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(result.items.at(-1)?.id).toBe("1");
    // zapytania nie wychodzą poza okno historii
    expect(server.requests.length).toBeGreaterThan(100);
  }, 120_000);

  it("treats years without any activity as empty, not as an error", async () => {
    const server = fakeGarmin([]);
    globalThis.fetch = server.handler as typeof fetch;
    const result = await activitiesForDays(TOKEN, 0);
    expect(result.items).toEqual([]);
    expect(result.incomplete).toBe(false);
  });

  it("searches no further back than the documented full-history window", async () => {
    const server = fakeGarmin([]);
    globalThis.fetch = server.handler as typeof fetch;
    await activitiesForDays(TOKEN, 0);
    const earliest = server.requests
      .map((r) => new URL(`https://x${r}`).searchParams.get("startDate") ?? "9999")
      .sort()[0];
    const limit = new Date(Date.now() - (FULL_HISTORY_DAYS + 2) * 86_400_000).toISOString().slice(0, 10);
    expect(earliest >= limit).toBe(true);
  });
});
