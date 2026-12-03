/** Minimalny odstęp między zapytaniami do Garmin (Personal API lubi 429). */
const MIN_GAP_MS = 450;

let chain: Promise<void> = Promise.resolve();
let lastAt = 0;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Kolejkuj wywołania — max 1 w locie z odstępem MIN_GAP_MS. */
export function paced<T>(work: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = Math.max(0, MIN_GAP_MS - (Date.now() - lastAt));
    if (wait) await sleep(wait);
    lastAt = Date.now();
    return work();
  });
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Czekaj i powtórz przy limicie (429) oraz chwilowych błędach bramki (502/503/504).
 * 500 z wyszukiwania aktywności oznacza „za dużo wyników w oknie” i jest powtarzalne,
 * więc nie czekamy — okno dzieli wywołujący.
 */
export function retryWaitMs(status: number, failedAttempt: number): number | null {
  if (status === 429) return 2500 * (failedAttempt + 1);
  if (status === 502 || status === 503 || status === 504) {
    return 1000 * 2 ** failedAttempt;
  }
  return null;
}

export async function withRetry429<T>(
  work: () => Promise<T>,
  attempts = 4,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await paced(work);
    } catch (error) {
      lastError = error;
      const status =
        error && typeof error === "object" && "status" in error
          ? Number((error as { status: unknown }).status)
          : undefined;
      const wait = status !== undefined && i < attempts - 1 ? retryWaitMs(status, i) : null;
      if (wait === null) throw error;
      await sleep(wait);
    }
  }
  throw lastError;
}

export async function pause(ms: number) {
  await sleep(ms);
}
