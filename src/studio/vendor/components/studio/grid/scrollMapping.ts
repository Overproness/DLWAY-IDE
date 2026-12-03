// Chrome silently clamps a scrollable element's height around ~33.5M px (2^25), Firefox lower —
// past that, the spacer stops growing and the tail of the dataset becomes unreachable by
// scrolling even though react-virtual thinks it computed a taller container. Rather than let
// that happen, once the natural (rowCount * rowHeight) height would cross a conservative cap,
// every row is given a uniformly shrunk "effective" height so the container's total height stays
// under the cap by construction. Because react-virtual derives its scrollTop -> row-index mapping
// entirely from item sizes, using the shrunk height as every row's estimateSize is sufficient —
// no separate wheel/scrollTop remapping code is needed, it falls out of the size change itself.

export interface ScrollScale {
  /** 1 when the dataset fits under the cap at full row height; otherwise < 1. */
  scale: number;
  /** The row height to feed react-virtual's estimateSize so total height stays under the cap. */
  effectiveRowHeight: number;
}

export function computeScrollScale(totalRows: number, rowHeight: number, capPx: number): ScrollScale {
  if (totalRows <= 0 || rowHeight <= 0) return { scale: 1, effectiveRowHeight: rowHeight };
  const naturalHeight = totalRows * rowHeight;
  if (naturalHeight <= capPx) return { scale: 1, effectiveRowHeight: rowHeight };
  const scale = capPx / naturalHeight;
  return { scale, effectiveRowHeight: rowHeight * scale };
}
