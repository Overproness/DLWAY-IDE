// A source's pages are rewritten as a whole, so two changes to the same source must not overlap: a
// correction typed while OCR is reading would be lost when OCR writes the pages it started from.
// Whoever is about to change a source's pages claims it first; a claim that is taken says so at once
// instead of waiting, because what is changing the source can be minutes of OCR.

const claimed = new Set<string>();

/** A function that gives the source back, or null when someone else is changing it. */
export function claimDocument(documentId: string): (() => void) | null {
  if (claimed.has(documentId)) return null;
  claimed.add(documentId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    claimed.delete(documentId);
  };
}

export const DOCUMENT_BUSY = "This source is being changed by something else (OCR, or another edit). Wait for it to finish, or cancel it, then try again.";
