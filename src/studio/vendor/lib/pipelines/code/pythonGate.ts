// Who may run Python in the browser at the same time. A step locked to Python's offline copy puts the keeping worker into "strict"
// mode, which refuses any file outside that step's lock — so while one runs, no other Python run (which could need other files) may
// be going. A locked run therefore waits for the others to finish and runs alone; runs that aren't locked share, as before. Once a
// locked run is waiting, runs that arrive after it queue behind it, so a steady stream of unlocked runs can't keep it waiting forever.

let readers = 0;
let writer = false;
let writersWaiting = 0;
let waiting: (() => void)[] = [];

async function acquire(exclusive: boolean): Promise<void> {
  if (exclusive) writersWaiting++;
  try {
    for (;;) {
      if (exclusive ? !writer && readers === 0 : !writer && writersWaiting === 0) {
        if (exclusive) writer = true;
        else readers++;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  } finally {
    if (exclusive) writersWaiting--;
  }
}

function release(exclusive: boolean): void {
  if (exclusive) writer = false;
  else readers--;
  const wake = waiting;
  waiting = [];
  wake.forEach((resolve) => resolve());
}

/** Runs `fn` once it may: alone when `exclusive`, alongside other non-exclusive runs otherwise. */
export async function withPythonGate<T>(exclusive: boolean, fn: () => Promise<T>): Promise<T> {
  await acquire(exclusive);
  try {
    return await fn();
  } finally {
    release(exclusive);
  }
}
