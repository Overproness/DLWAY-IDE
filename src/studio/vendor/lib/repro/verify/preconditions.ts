// What has to be true before a run can be done again (M4, §5.3, step 1): the data is the data the run read, the script is there, the design is there. Each check says what it found,
// and what could be done about it. The differences in where the run will run are not failures: they set what to expect, and the verdict says whether it happened.

import type { Capsule } from "../capsule/schema";
import { TOLERANCES, selectTolerance, type Tolerance } from "./tolerance";

export type CheckState = "ok" | "note" | "fail";

export interface Check {
  id: "data" | "code" | "design" | "seed";
  state: CheckState;
  title: string;
  detail: string;
  /** What the person can do about it, when something can be done. */
  offers?: string[];
}

/** What the page found out, so this function stays pure. */
export interface PreconditionInput {
  capsule: Capsule;
  /** The script's text from the blob store; null when it is not there. */
  code: string | null;
  /** The hash of the rows the dataset version holds now; `unreadable` when it could not be read; null when it was not asked (a capsule that never hashed its rows). */
  currentData: { contentHash: string } | "unreadable" | null;
  /** The design the run started from (its layers and settings) is still on the run's record. */
  designKept: boolean;
}

export interface Preconditions {
  checks: Check[];
  /** The run can start: with its own script, or (when it kept none) with today's, which can only come out similar. */
  canRun: boolean;
  /** Which script the repeat will run. */
  script: "stored" | "today";
  /** What to expect, if it runs where the original ran. */
  expected: Tolerance;
}

export function checkPreconditions(input: PreconditionInput): Preconditions {
  const { capsule } = input;
  const checks: Check[] = [];

  // Data
  const data = capsule.data;
  if (!data) {
    checks.push({ id: "data", state: "fail", title: "The data is not named", detail: "The run did not say which data it read, so there is nothing to run it on again." });
  } else if (input.currentData === "unreadable") {
    checks.push({ id: "data", state: "fail", title: "The data for this run is gone", detail: `${data.name}${data.versionNumber ? ` v${data.versionNumber}` : ""} could not be read.`, offers: ["Restore it from an archive", "Import the capsule's data", "Cancel"] });
  } else if (data.contentHash === null) {
    checks.push({ id: "data", state: "note", title: "The data was not hashed", detail: `This run did not record a hash of its rows, so ${data.name}${data.versionNumber ? ` v${data.versionNumber}` : ""} cannot be checked against what the run read. The result can only be similar.` });
  } else if (input.currentData === null) {
    checks.push({ id: "data", state: "note", title: "The data could not be checked", detail: `The run does not name a version of ${data.name} that can be read again, so its rows cannot be compared with what the run read.` });
  } else if (input.currentData.contentHash !== data.contentHash) {
    checks.push({ id: "data", state: "fail", title: "The data for this run changed", detail: `${data.name}${data.versionNumber ? ` v${data.versionNumber}` : ""} holds other rows than the run read (the hashes differ), so a repeat would not be of this run.`, offers: ["Restore it from an archive", "Import the capsule's data", "Cancel"] });
  } else {
    checks.push({ id: "data", state: "ok", title: "The data is the data the run read", detail: `${data.rows.toLocaleString()} rows of ${data.name}${data.versionNumber ? ` v${data.versionNumber}` : ""}, with the same hash.` });
  }

  // Code
  let script: Preconditions["script"] = "stored";
  if (capsule.capsuleVersion === 0 || !capsule.code) {
    script = "today";
    checks.push({ id: "code", state: "note", title: "This run did not keep its script", detail: "It was made before runs kept the script they ran. Verify will run the code the design makes today, with a new seed, and can say only whether the result is similar.", offers: ["Run today's code instead"] });
  } else if (input.code === null) {
    script = "today";
    checks.push({ id: "code", state: "note", title: "The script that ran is gone", detail: "Its text is not in this project's store, so the run cannot be repeated exactly. Verify can run today's code instead, and say whether the result is similar.", offers: ["Run today's code instead"] });
  } else {
    checks.push({ id: "code", state: "ok", title: "The script is there", detail: `${capsule.code.filename}, written by ${capsule.code.generator}.` });
  }

  // Design
  checks.push(input.designKept ? { id: "design", state: "ok", title: "The design is there", detail: "The layers and settings the run started from are on its record." } : { id: "design", state: "fail", title: "The design is not on the run's record", detail: "Without the layers and settings it started from, there is nothing to hand to the runner." });

  // Seed
  if (script === "stored" && !capsule.training.seeded) checks.push({ id: "seed", state: "note", title: "The run was not seeded", detail: "Its weights, dropout and shuffle came from the browser's own random numbers, so a repeat can come out near it but not the same." });
  else if (script === "stored") checks.push({ id: "seed", state: "ok", title: "The run was seeded", detail: `Seed ${capsule.training.seed}: it draws the same weights, dropout and shuffle again.` });

  const canRun = !checks.some((check) => check.state === "fail");
  // What to expect if it runs where the original did: the original's own environment stands in for the new one.
  const expected = script === "today" || !capsule.training.seeded ? TOLERANCES["similar-only"] : selectTolerance(capsule.environment, capsule.environment, { capsuleVersion: capsule.capsuleVersion, seeded: capsule.training.seeded, sameCode: true });
  return { checks, canRun, script, expected };
}
