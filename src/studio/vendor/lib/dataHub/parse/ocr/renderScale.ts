/** A page is drawn at most this large, whatever resolution was asked for (a poster-sized page at 300 dpi would not fit in memory). */
export const MAX_RENDER_PIXELS = 12_000_000;

/** The scale that gives `dpi`, reduced if the page would then be too many pixels. */
export function renderScale(pageWidth: number, pageHeight: number, dpi: number, maxPixels = MAX_RENDER_PIXELS): number {
  const wanted = dpi / 72;
  const fits = Math.sqrt(maxPixels / Math.max(1, pageWidth * pageHeight));
  return Math.min(wanted, fits);
}
