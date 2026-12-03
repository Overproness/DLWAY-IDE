// A part of the OCR that never starts (a worker script that cannot be fetched, offline, with nothing cached) must fail, not hold the run for ever and every run queued behind it.

export async function startWithin<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
