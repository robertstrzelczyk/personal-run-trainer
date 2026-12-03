import { unzipSync } from "fflate";
import { normalizeSport } from "../sport";
import { garminHttp } from "./http";
import { pause, withRetry429 } from "./rate-limit";

const DEFAULT_BASE = "https://personal.connectapi.garmin.com";

export class GarminHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "GarminHttpError";
  }
}

const DEV_HOSTS = new Set(["localhost", "127.0.0.1", "10.0.2.2"]);

function isGarminHost(hostname: string): boolean {
  return hostname === "garmin.com" || hostname.endsWith(".garmin.com");
}

/**
 * Bazowy adres API. Klucz i token jadą w nagłówkach, więc:
 * - w wydaniu liczy się wyłącznie https do domeny garmin.com (podmieniony adres w buildzie
 *   nie przekieruje klucza do obcego serwera),
 * - w trybie deweloperskim dochodzi dowolny https oraz http dla adresów lokalnych (emulator, mock).
 * Każdy inny adres wraca do domyślnego Garmina.
 */
export function resolveBaseUrl(raw: string | undefined, isDev: boolean): string {
  const value = raw?.trim();
  if (!value) return DEFAULT_BASE;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return DEFAULT_BASE;
  }
  if (url.username || url.password) return DEFAULT_BASE;
  const local = DEV_HOSTS.has(url.hostname);
  const allowed = isDev
    ? url.protocol === "https:" || (local && url.protocol === "http:")
    : url.protocol === "https:" && isGarminHost(url.hostname);
  if (!allowed) return DEFAULT_BASE;
  return `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, "");
}

function baseUrl() {
  const isDev = typeof __DEV__ !== "undefined" && __DEV__ === true;
  return resolveBaseUrl(
    process.env.EXPO_PUBLIC_GARMIN_PERSONAL_API_BASE_URL ?? process.env.GARMIN_PERSONAL_API_BASE_URL,
    isDev,
  );
}

const TOKEN_PATTERN = /^[A-Za-z0-9._~+/=-]{10,8192}$/;

type CachedToken = { key: string; token: string; expMs: number };
let tokenCache: CachedToken | null = null;

/** Wołane przy 401 i przy usuwaniu klucza z telefonu — żeby token nie przeżył klucza. */
export function clearTokenCache() {
  tokenCache = null;
}

function jwtExpMs(token: string): number | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof json.exp === "number" ? json.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export function assertToken(token: unknown): string {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
    throw new GarminHttpError(400, "Nieprawidłowy token dostępu");
  }
  return token;
}

function explain(status: number): string {
  if (status === 401 || status === 403) {
    return "Garmin odrzucił klucz lub token. Sprawdź, czy klucz API jest aktywny i nie wygasł.";
  }
  if (status === 429) return "Garmin ogranicza liczbę zapytań. Spróbuj ponownie za kilka minut.";
  if (status === 404) return "Nie znaleziono danych w Garmin Connect.";
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return `Garmin nie zdążył odpowiedzieć (${status}). Spróbuj ponownie za minutę. Dłuższą historię zaciągaj od 90 dni.`;
  }
  return `Garmin odpowiedział błędem ${status}.`;
}

/**
 * `spanDays` to różnica dni między końcem a początkiem okna (0 = jeden dzień).
 * 500: za dużo wyników w oknie — dzielimy aż do pojedynczego dnia.
 * 503/504: bramka nie wyrabia na szerokim zakresie.
 */
export function shouldSplitActivityWindow(status: number, spanDays: number): boolean {
  if (spanDays < 1) return false;
  if (status === 500) return true;
  if (status === 503 || status === 504) return spanDays > 7;
  return false;
}

async function request(
  path: string,
  token: string,
  accept = "application/json",
  timeoutMs = 25_000,
) {
  return withRetry429(async () => {
    let res: Response;
    try {
      res = await garminHttp(`${baseUrl()}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: accept },
        timeoutMs,
      });
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      if (aborted) throw new GarminHttpError(504, explain(504));
      throw new GarminHttpError(502, "Nie udało się połączyć z Garmin Connect.");
    }
    if (res.status === 401) clearTokenCache();
    if (!res.ok) throw new GarminHttpError(res.status, explain(res.status));
    return res;
  });
}

export async function obtainToken(apiKey: string): Promise<string> {
  if (!/^[\x21-\x7e]{8,512}$/.test(apiKey)) {
    throw new GarminHttpError(400, "Klucz API ma nieprawidłowy format");
  }
  const cached = tokenCache;
  if (cached && cached.key === apiKey && cached.expMs - Date.now() > 5 * 60 * 1000) {
    return cached.token;
  }
  const token = await withRetry429(async () => {
    let res: Response;
    try {
      res = await garminHttp(
        `${baseUrl()}/personalapitoken-service/personal-api/personal-api-key/token`,
        {
          method: "POST",
          headers: { Authorization: `ApiKey ${apiKey}` },
          timeoutMs: 25_000,
        },
      );
    } catch (error) {
      const aborted = error instanceof Error && error.name === "AbortError";
      if (aborted) throw new GarminHttpError(504, explain(504));
      throw new GarminHttpError(502, "Nie udało się połączyć z Garmin Connect.");
    }
    if (!res.ok) throw new GarminHttpError(res.status, explain(res.status));
    const text = (await res.text()).trim();
    let access = text.replace(/^"|"$/g, "");
    if (text.startsWith("{")) {
      try {
        const json = JSON.parse(text) as Record<string, unknown>;
        access = String(json.access_token ?? json.accessToken ?? json.token ?? "");
      } catch {
        throw new GarminHttpError(502, "Garmin zwrócił nieprawidłową odpowiedź tokenu.");
      }
    }
    return assertToken(access);
  });
  const expMs = jwtExpMs(token) ?? Date.now() + 12 * 60 * 60 * 1000;
  tokenCache = { key: apiKey, token, expMs };
  return token;
}

export interface GarminActivityItem {
  id: string;
  startTime: string;
  name?: string;
  distanceM?: number;
  durationS?: number;
  /** kcal z listy aktywności, gdy Garmin je poda */
  calories?: number;
  sport: "running" | "walking" | "cycling";
}

function finiteKcal(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!isFinite(n) || n <= 0 || n > 20000) return undefined;
  return Math.round(n);
}

function toIso(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const iso = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const d = new Date(iso);
  return isNaN(d.getTime()) ? undefined : d.toISOString();
}

const LIST_TYPES = ["running", "walking", "cycling"] as const;

/** Garmin search pada ~przy >45–50 wynikach w oknie — trzymajemy bezpieczny limit strony. */
const PAGE_SIZE = 40;

async function listActivitiesByType(
  token: string,
  startDate: string,
  endDate: string,
  activityType: (typeof LIST_TYPES)[number],
): Promise<GarminActivityItem[]> {
  const out: GarminActivityItem[] = [];
  for (let start = 0; start < 2000; start += PAGE_SIZE) {
    const qs = new URLSearchParams({
      start: String(start),
      limit: String(PAGE_SIZE),
      startDate,
      endDate,
      activityType,
    });
    const res = await request(`/activitylist-service/activities/search/activities?${qs}`, token);
    // Pusty zakres: Garmin odpowiada 204 bez treści (albo pustym ciałem), nie `[]`.
    const data = (await res.json().catch(() => null)) as unknown;
    const list = Array.isArray(data)
      ? data
      : ((data as { activities?: unknown[]; activityList?: unknown[] })?.activities ??
        (data as { activityList?: unknown[] })?.activityList ??
        []);
    for (const raw of list as Array<Record<string, unknown>>) {
      const typeKey = String(
        (raw.activityType as { typeKey?: string } | undefined)?.typeKey ??
          raw.activityType ??
          raw.sportType ??
          activityType,
      );
      const sport = normalizeSport(typeKey) ?? normalizeSport(activityType);
      if (!sport) continue;
      const startTime = toIso(raw.startTimeGMT) ?? toIso(raw.startTimeLocal);
      if (!raw.activityId || !startTime) continue;
      out.push({
        id: String(raw.activityId),
        startTime,
        name: typeof raw.activityName === "string" ? raw.activityName : undefined,
        distanceM: typeof raw.distance === "number" ? raw.distance : undefined,
        durationS: typeof raw.duration === "number" ? raw.duration : undefined,
        calories: finiteKcal(raw.calories),
        sport,
      });
    }
    if (list.length < PAGE_SIZE) break;
  }
  return out;
}

async function listRunningActivitiesOnce(token: string, startDate: string, endDate: string) {
  // Sekwencyjnie (nie Promise.all) — 3 typy naraz mocno windują 429.
  const byId = new Map<string, GarminActivityItem>();
  for (const type of LIST_TYPES) {
    const items = await listActivitiesByType(token, startDate, endDate, type);
    for (const item of items) {
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
  }
  return [...byId.values()];
}

const DAY_MS = 86_400_000;
/**
 * Okno listy aktywności. Garmin search pada przy ~50 wynikach w oknie (HTTP 500), ale takie
 * okno dzielimy na pół aż do skutku, więc szerszy start oszczędza zapytania na pustych latach.
 */
export const ACTIVITY_LIST_CHUNK_DAYS = 90;
/** „Cała historia”: ~20 lat wstecz (Garmin Connect działa od 2008), puste lata są tanie. */
export const FULL_HISTORY_DAYS = 7300;

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetweenIso(a: string, b: string): number {
  const ms = new Date(`${b}T12:00:00.000Z`).getTime() - new Date(`${a}T12:00:00.000Z`).getTime();
  return Math.max(0, Math.round(ms / DAY_MS));
}

export interface ActivityListResult {
  items: GarminActivityItem[];
  warnings: string[];
  /** true gdy któryś zakres pominięto (limit 429, błąd bramki) — sync ma się wznowić później */
  incomplete: boolean;
}

/** Przy tych statusach dalsze listowanie nie ma sensu: to błąd klucza albo żądania. */
function isFatalListStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403;
}

class StopListing extends Error {}

/**
 * Przechodzi zakres oknami (od najnowszego), dzieli okno na pół przy 500/503/504 i nie traci
 * tego, co już pobrano: limit 429 albo uparty błąd bramki kończą listowanie z `incomplete`,
 * a nie wyjątkiem.
 */
export async function collectActivityWindows(
  startDate: string,
  endDate: string,
  fetchWindow: (from: string, to: string) => Promise<GarminActivityItem[]>,
  options: { chunkDays?: number; pauseMs?: number } = {},
): Promise<ActivityListResult> {
  const chunkDays = options.chunkDays ?? ACTIVITY_LIST_CHUNK_DAYS;
  const pauseMs = options.pauseMs ?? 200;
  const byId = new Map<string, GarminActivityItem>();
  const warnings: string[] = [];
  let incomplete = false;
  let windowsOk = 0;

  async function collect(from: string, to: string): Promise<void> {
    if (from > to) return;
    try {
      const items = await fetchWindow(from, to);
      for (const item of items) {
        if (!byId.has(item.id)) byId.set(item.id, item);
      }
      windowsOk++;
    } catch (error) {
      if (!(error instanceof GarminHttpError)) throw error;
      if (isFatalListStatus(error.status)) throw error;
      const span = daysBetweenIso(from, to);
      if (shouldSplitActivityWindow(error.status, span)) {
        const mid = addDaysIso(from, Math.ceil(span / 2));
        await collect(from, addDaysIso(mid, -1));
        await collect(mid, to);
        return;
      }
      if (windowsOk === 0) throw error;
      if (error.status === 429) {
        warnings.push(
          `Garmin ograniczył zapytania przy ${from}…${to}. Pobrano część historii — uruchom sync ponownie.`,
        );
        incomplete = true;
        throw new StopListing();
      }
      // Pojedynczy dzień albo wąskie okno, któremu bramka nie daje rady: pomijamy i jedziemy dalej.
      warnings.push(`Pominięto ${from === to ? from : `${from}…${to}`} (Garmin HTTP ${error.status}).`);
      incomplete = true;
    }
  }

  try {
    let windowEnd = endDate;
    while (windowEnd >= startDate) {
      const windowStart = addDaysIso(windowEnd, -(chunkDays - 1));
      const from = windowStart > startDate ? windowStart : startDate;
      await collect(from, windowEnd);
      if (pauseMs > 0) await pause(pauseMs);
      windowEnd = addDaysIso(from, -1);
    }
  } catch (error) {
    if (!(error instanceof StopListing)) throw error;
  }

  const items = [...byId.values()].sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime(),
  );
  return { items, warnings, incomplete };
}

/** Lista biegów, spacerów i jazd rowerem w zakresie dat (okna + dzielenie przy limitach Garmin). */
export async function listRunningActivities(
  token: string,
  startDate: string,
  endDate: string,
): Promise<ActivityListResult> {
  return collectActivityWindows(startDate, endDate, (from, to) =>
    listRunningActivitiesOnce(token, from, to),
  );
}

function isFit(bytes: Uint8Array) {
  return bytes.length > 12 && String.fromCharCode(...bytes.slice(8, 12)) === ".FIT";
}

export async function downloadActivityFit(token: string, activityId: string): Promise<Uint8Array> {
  if (!/^\d{1,20}$/.test(activityId)) throw new GarminHttpError(400, "Nieprawidłowe ID aktywności");
  const res = await request(
    `/download-service/files/activity/${activityId}`,
    token,
    "application/zip, application/x-zip-compressed, application/octet-stream",
    60_000,
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (isFit(bytes)) return bytes;
  const files = unzipSync(bytes);
  const name = Object.keys(files).find((n) => n.toLowerCase().endsWith(".fit"));
  if (!name) throw new GarminHttpError(502, "Archiwum z Garmin nie zawiera pliku FIT.");
  return files[name];
}

function walk(node: unknown, visit: (obj: Record<string, unknown>) => void) {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === "object") {
    visit(node as Record<string, unknown>);
    Object.values(node as Record<string, unknown>).forEach((n) => walk(n, visit));
  }
}

export async function fetchVo2Max(token: string, startDate: string, endDate: string) {
  const res = await request(
    `/metrics-service/metrics/maxmet/daily/${startDate}/${endDate}`,
    token,
  );
  const data = (await res.json().catch(() => null)) as unknown;
  const found = new Map<string, number>();
  const items = Array.isArray(data) ? data : [data];
  for (const item of items as Array<Record<string, unknown> | null>) {
    const generic = (item?.generic ?? item) as Record<string, unknown> | undefined;
    if (!generic) continue;
    const value = Number(generic.vo2MaxPreciseValue ?? generic.vo2MaxValue);
    const date = String(generic.calendarDate ?? "");
    if (isFinite(value) && value > 10 && /^\d{4}-\d{2}-\d{2}/.test(date)) {
      found.set(date.slice(0, 10), Math.round(value * 10) / 10);
    }
  }
  return [...found.entries()].map(([date, value]) => ({ date, value }));
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function assertDay(value: string) {
  if (!ISO_DAY.test(value)) throw new GarminHttpError(400, "Nieprawidłowa data");
}

/**
 * Pomiary wagi w zakresie dat (waga w gramach, razem z BMI i składem ciała).
 * Pusty zakres to HTTP 204 bez treści, czyli `null`.
 */
export async function fetchWeightRange(token: string, start: string, end: string): Promise<unknown> {
  assertDay(start);
  assertDay(end);
  const res = await request(`/weight-service/weight/range/${start}/${end}?includeAll=true`, token);
  return res.json().catch(() => null);
}

/** Podsumowania dni (`{ data: [...] }`); Garmin pozwala na zakres do roku. */
export async function fetchDailySummaries(token: string, start: string, end: string): Promise<unknown> {
  assertDay(start);
  assertDay(end);
  const qs = new URLSearchParams({ startDate: start, endDate: end });
  const res = await request(`/usersummary-service/v2/dailysummaries?${qs}`, token);
  return res.json().catch(() => null);
}

/** Wiek sprawnościowy i wiek w latach (`chronologicalAge`) — osobny zasób. */
export async function fetchFitnessAge(token: string, date: string): Promise<unknown> {
  assertDay(date);
  const res = await request(`/fitnessage-service/fitnessage/v2/${date}`, token);
  return res.json().catch(() => null);
}

export async function fetchHeartRateSettings(token: string) {
  const res = await request("/biometric-service/heartRateZones/v2", token);
  const data = (await res.json().catch(() => null)) as unknown;
  let maxHr: number | undefined;
  let restHr: number | undefined;
  walk(data, (obj) => {
    if (maxHr === undefined && Number(obj.maxHeartRateUsed) > 100) maxHr = Number(obj.maxHeartRateUsed);
    if (restHr === undefined && Number(obj.restingHeartRateUsed) > 25) {
      restHr = Number(obj.restingHeartRateUsed);
    }
  });
  return { maxHr, restHr };
}
