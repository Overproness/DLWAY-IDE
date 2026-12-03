// Where a group of nodes goes when it is set down on a canvas — a paste. Pure geometry, shared by
// the editors that paste: Model Builder, PrepFlow and Pipelines.

/** A rectangle of a canvas, in the canvas's own coordinates. */
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlaceOptions {
  /** Snap the move to this grid. */
  grid?: number | null;
  /** The part of the canvas on screen: the group is kept inside it. */
  within?: Area | null;
  /** Where nodes already are (their top-left corners). */
  taken?: readonly { x: number; y: number }[];
}

/** How far a paste steps aside from what is already in its place, when nothing snaps to a grid. */
const STEP = 40;

/** Where a span of `size` centred on `middle` starts once it is kept between `from` and `to`; one too
 *  long to fit starts at `from`. */
function startWithin(middle: number, size: number, from: number, to: number): number {
  return size > to - from ? from : Math.min(Math.max(middle - size / 2, from), to - size);
}

/** How far to move `boxes`, keeping their arrangement, so that the group's middle lies on `center`.
 *  With `within` the group is kept inside that area, and one too large for it starts at its top
 *  left. Where a box would land exactly on a `taken` place, as pasting twice in one spot does, the
 *  group goes a step further down and to the right until none does. */
export function offsetForPaste(boxes: readonly Box[], center: { x: number; y: number }, { grid = null, within = null, taken = [] }: PlaceOptions = {}): { dx: number; dy: number } {
  if (boxes.length === 0) return { dx: 0, dy: 0 };
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  const place = (value: number) => (grid ? Math.round(value / grid) * grid : Math.round(value));
  const step = grid ? grid * 2 : STEP;
  const x = within ? startWithin(center.x, right - left, within.left, within.right) : center.x - (right - left) / 2;
  const y = within ? startWithin(center.y, bottom - top, within.top, within.bottom) : center.y - (bottom - top) / 2;
  let dx = place(x - left);
  let dy = place(y - top);
  const covers = () => boxes.some((box) => taken.some((other) => Math.abs(other.x - (box.x + dx)) < step / 2 && Math.abs(other.y - (box.y + dy)) < step / 2));
  for (let tries = 0; tries < 50 && covers(); tries++) {
    dx += step;
    dy += step;
  }
  return { dx, dy };
}
