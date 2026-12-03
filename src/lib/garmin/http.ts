interface HttpInit {
  method?: string;
  headers?: Record<string, string>;
  /** Po tym czasie urywamy wiszące zapytanie i traktujemy je jak 504. */
  timeoutMs?: number;
}

/** Zapytania do Garmin Connect z telefonu (Expo) — zwykły fetch, bez CORS. */
export async function garminHttp(url: string, init: HttpInit = {}): Promise<Response> {
  const timeoutMs = init.timeoutMs ?? 25_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: init.method ?? "GET",
      headers: init.headers,
      cache: "no-store",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
