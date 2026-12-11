// What a tour and a getting-started guide are made of. The Web Studio and the desktop IDE each write their own steps;
// the screens that show them (Tour.tsx, Guide.tsx) are the same.

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** Short facts shown under the text. */
  points?: string[];
  /** The part of the screen to light up. Without one, or when it is not there, the card sits in the middle. */
  target?: string;
  /** Brings the screen the step talks about into view. */
  before?: () => void;
  /** A button that does what the step describes, and ends the tour. */
  action?: { label: string; run: () => void };
}

/** One stop of the journey drawn on the welcome card. */
export interface TourStation {
  label: string;
  hint: string;
  /** The step this station jumps to. */
  step: string;
}

export interface Welcome {
  title: string;
  body: string;
  stations: TourStation[];
  /** Offered beside "Start the tour" (a sample project, say). */
  action?: { label: string; run: () => void };
}

export interface GuideItem {
  id: string;
  title: string;
  hint: string;
  done: boolean;
  /** Goes to where this is done. */
  go: () => void;
}
