// Training reports once per epoch, and a long run can have thousands: every report is a job-store
// update that re-renders the run panel and schedules a persistence write, which is enough to starve
// the page's main thread. A gate lets the first call in each interval through and drops the rest,
// with `force` for the one that must always be seen (the last epoch).

export function createThrottle(intervalMs: number): (force?: boolean) => boolean {
  let lastAllowedAt = Number.NEGATIVE_INFINITY;
  return (force = false) => {
    const now = Date.now();
    if (!force && now - lastAllowedAt < intervalMs) return false;
    lastAllowedAt = now;
    return true;
  };
}
