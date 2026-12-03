"use client";
import { useEffect } from "react";
import { toast } from "sonner";
import { acknowledgeSearchReveal, pendingSearchReveal, SEARCH_REVEAL_EVENT } from "@/lib/search/navigation";
import type { SearchDestination } from "@/lib/search/types";
import type { StudioView } from "@/lib/studio/views";

/** A false return leaves a destination pending while its module loads the relevant draft. */
export function useSearchReveal(view: StudioView, reveal: (destination: SearchDestination) => boolean | Promise<boolean>): void {
  useEffect(() => {
    let active = true;
    let frame = 0;
    const run = () => {
      const request = pendingSearchReveal();
      if (!request || request.destination.view !== view) return;
      void Promise.resolve().then(() => reveal(request.destination)).then(handled => {
        if (active && handled) acknowledgeSearchReveal(request);
      }).catch(error => {
        if (!active) return;
        acknowledgeSearchReveal(request);
        toast.error(error instanceof Error ? error.message : "This search result is no longer available.");
      });
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(run); };
    schedule();
    window.addEventListener(SEARCH_REVEAL_EVENT, schedule);
    return () => { active = false; cancelAnimationFrame(frame); window.removeEventListener(SEARCH_REVEAL_EVENT, schedule); };
  }, [view, reveal]);
}
