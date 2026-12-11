// The IDE's guided tour and getting-started guide (components/onboarding/IdeTour.tsx): when they open, and what the
// person has already tried.

export const TOUR_EVENT = 'dlway:tour';
export const GUIDE_EVENT = 'dlway:guide';
/** The first-run setup closed (finished or skipped). */
export const FIRST_RUN_CLOSED_EVENT = 'dlway:first-run-closed';
export const TOUR_SEEN_KEY = 'dlway.tour.v1';
const DONE_KEY = 'dlway.guide.done';

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export const tourSeen = (storage: Storage = localStorage) => storage.getItem(TOUR_SEEN_KEY) === '1';
export const markTourSeen = (storage: Storage = localStorage) => storage.setItem(TOUR_SEEN_KEY, '1');

export function doneMarks(storage: Storage = localStorage): Set<string> {
    try {
        const saved = JSON.parse(storage.getItem(DONE_KEY) ?? '[]');
        return new Set(Array.isArray(saved) ? saved : []);
    } catch {
        return new Set();
    }
}

export function markDone(id: string, storage: Storage = localStorage): void {
    const marks = doneMarks(storage);
    if (marks.has(id)) return;
    marks.add(id);
    storage.setItem(DONE_KEY, JSON.stringify([...marks]));
}

export const openTour = () => window.dispatchEvent(new Event(TOUR_EVENT));
export const openGuide = () => window.dispatchEvent(new Event(GUIDE_EVENT));
