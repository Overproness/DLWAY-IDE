// Where each version sits on the Versions timeline. History is a straight line now (a new version always follows the newest, and Restore makes a new version rather than moving
// a pointer), but a dataset that was Rolled back or Promoted before that holds versions built on an OLDER one than the one just before them. Those are drawn as a branch: the
// version that is current, and everything it was built from, is the main line; every other chain of versions leaves the main line (or another branch) at the version it was built
// from, in a lane of its own. Pure, so the drawing can be tested without a screen.

export interface GraphVersion {
  id: string;
  versionNumber: number;
  parentVersionId: string | null;
}

/** What to draw in one lane of one row of the timeline. */
export interface LaneSegment {
  lane: number;
  /** A line comes in from the row above, and / or leaves towards the row below. */
  up: boolean;
  down: boolean;
}

export interface GraphRow {
  id: string;
  /** The lane this version's dot is in: 0 is the main line. */
  lane: number;
  /** The lines in every lane of this row, the dot's own included. */
  segments: LaneSegment[];
  /** Lanes that branch off at this version: draw a link from each of them into this version's dot. */
  forkedFrom: number[];
}

export interface VersionGraph {
  rows: GraphRow[];
  lanes: number;
}

/** `versions` newest first, as the timeline lists them. `currentId` decides which line is the main one (it, and what it was built from). */
export function buildVersionGraph(versions: readonly GraphVersion[], currentId: string | null): VersionGraph {
  const rowOf = new Map(versions.map((v, i) => [v.id, i]));
  const parent = (i: number): number => {
    const id = versions[i].parentVersionId;
    return id !== null && rowOf.has(id) ? rowOf.get(id)! : -1;
  };

  const lane = new Array<number>(versions.length).fill(-1);
  // The main line: the current version (or, with none named, the newest) and everything built from.
  const start = currentId !== null && rowOf.has(currentId) ? rowOf.get(currentId)! : 0;
  for (let i = versions.length > 0 ? start : -1; i >= 0 && lane[i] === -1; i = parent(i)) lane[i] = 0;

  const segments: Map<number, LaneSegment>[] = versions.map(() => new Map());
  const forkedFrom: number[][] = versions.map(() => []);
  const touch = (row: number, laneIndex: number, up: boolean, down: boolean) => {
    const existing = segments[row].get(laneIndex);
    segments[row].set(laneIndex, { lane: laneIndex, up: (existing?.up ?? false) || up, down: (existing?.down ?? false) || down });
  };

  let lanes = 1;
  // Every version not on the main line, newest first: a chain that has not been given a lane takes the next one, and runs back through its parents while they are
  // in no lane yet.
  for (let i = 0; i < versions.length; i++) {
    if (lane[i] !== -1) continue;
    const chainLane = lanes++;
    const members: number[] = [];
    let j = i;
    while (j >= 0 && lane[j] === -1) {
      lane[j] = chainLane;
      members.push(j);
      j = parent(j);
    }
    // j is where the chain was built from (a row of the main line or of another branch), or -1 when its parent is not in the history.
    const top = members[0];
    const bottom = members[members.length - 1];
    const fork = j > bottom ? j : -1;
    touch(top, chainLane, false, bottom > top || fork !== -1);
    for (let k = top + 1; k < bottom; k++) touch(k, chainLane, true, true);
    if (bottom > top) touch(bottom, chainLane, true, fork !== -1);
    if (fork !== -1) {
      for (let k = bottom + 1; k < fork; k++) touch(k, chainLane, true, true);
      touch(fork, chainLane, true, false);
      forkedFrom[fork].push(chainLane);
    }
  }

  // The main line: a dot in every row of it, joined to the one it was built from, and running through the rows between when they are not its neighbours.
  const mainRows = versions.map((_, i) => i).filter((i) => lane[i] === 0);
  mainRows.forEach((row, k) => touch(row, 0, k > 0, k < mainRows.length - 1));
  for (let k = 0; k < mainRows.length - 1; k++) for (let between = mainRows[k] + 1; between < mainRows[k + 1]; between++) touch(between, 0, true, true);

  const rows: GraphRow[] = versions.map((v, i) => ({
    id: v.id,
    lane: lane[i],
    segments: [...segments[i].values()].sort((a, b) => a.lane - b.lane),
    forkedFrom: forkedFrom[i].sort((a, b) => a - b),
  }));
  return { rows, lanes };
}
