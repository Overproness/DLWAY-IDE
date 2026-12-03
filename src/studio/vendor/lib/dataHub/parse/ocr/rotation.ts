// Reading a page that was scanned sideways or upside down: the page image is turned before it is
// read, and what is read has to be put back where it is on the page as it is stored, because that is
// the frame every box (and the evidence preview that draws them) lives in.

/** A turn of the page image, clockwise, in degrees. */
export type QuarterTurn = 0 | 90 | 180 | 270;
export type Box = [number, number, number, number];

export const QUARTER_TURNS: readonly QuarterTurn[] = [0, 90, 180, 270];

export function isQuarterTurn(value: unknown): value is QuarterTurn {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

/**
 * A box ([x, y, width, height]) in the frame of a page that was turned clockwise by `turn`, as the
 * same box in the page's own frame. `page` is the page's size in its own frame, before the turn.
 */
export function boxFromTurned(box: Box, turn: QuarterTurn, page: { width: number; height: number }): Box {
  const [x, y, w, h] = box;
  switch (turn) {
    case 90:
      return [y, page.height - (x + w), h, w];
    case 180:
      return [page.width - (x + w), page.height - (y + h), w, h];
    case 270:
      return [page.width - (y + h), x, h, w];
    default:
      return box;
  }
}

/** The inverse of `boxFromTurned`: where a box of the page's own frame lands once the page is turned. Used to check the mapping, and to draw a turned page. */
export function boxToTurned(box: Box, turn: QuarterTurn, page: { width: number; height: number }): Box {
  const [x, y, w, h] = box;
  switch (turn) {
    case 90:
      return [page.height - (y + h), x, h, w];
    case 180:
      return [page.width - (x + w), page.height - (y + h), w, h];
    case 270:
      return [y, page.width - (x + w), h, w];
    default:
      return box;
  }
}

/** The size of a page once turned: a quarter turn swaps its sides. */
export function turnedSize(page: { width: number; height: number }, turn: QuarterTurn): { width: number; height: number } {
  return turn === 90 || turn === 270 ? { width: page.height, height: page.width } : page;
}
