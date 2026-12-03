"use client";

// Runs that were waiting in the training queue when the page last closed (lib/studio/trainingQueue.ts, "held"). They come back listed and not started: a run that began by itself on
// opening the project, hours later, on data that may have changed, is not what anyone asked for. This bar asks, and the person decides: Start puts them back in the queue, in the order
// they were asked for; Discard drops them.

import { useTrainingQueue, discardHeldTraining, heldTrainingFor, startHeldTraining } from "@/lib/studio/trainingQueue";
import { getActiveProjectId } from "@/lib/project-store";
import { Callout, HubButton } from "../datahub/ui/hub";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function HeldQueueOffer() {
  const queue = useTrainingQueue();
  const projectId = getActiveProjectId();
  const held = heldTrainingFor(queue, projectId);
  if (!projectId || held.length === 0) return null;
  const names = held.slice(0, 3).map((entry) => entry.label);
  return (
    <div className="shrink-0 border-b border-border/70 px-4 py-2" role="region" aria-label="Queued runs kept from your last visit">
      <Callout
        tone="accent"
        actions={
          <>
            <HubButton size="sm" variant="solid" onClick={() => startHeldTraining(projectId)}>
              {held.length === 1 ? "Start it" : `Start ${held.length}`}
            </HubButton>
            <HubButton size="sm" variant="outline" onClick={() => discardHeldTraining(projectId)}>
              Discard
            </HubButton>
          </>
        }
      >
        {plural(held.length, "queued run")} {held.length === 1 ? "was" : "were"} kept from your last visit and {held.length === 1 ? "has" : "have"} not started:{" "}
        <strong className="font-semibold">{names.join(", ")}{held.length > names.length ? `, and ${held.length - names.length} more` : ""}</strong>. Starting {held.length === 1 ? "it trains it" : "them trains them one after the other"} on the version of the data each was asked for, with the design and settings as they were then.
      </Callout>
    </div>
  );
}
