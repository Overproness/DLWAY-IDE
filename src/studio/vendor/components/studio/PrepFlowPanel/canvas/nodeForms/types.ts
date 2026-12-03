import type { DataFrame } from "../../../../../lib/ml/preprocessing/types";

/** Shared prop contract for every bespoke node form (PLAN §4.2-§4.5) — each edits a slice of
 *  the node's local draft params (owned by NodeConfigPanel, committed on Apply) against the
 *  live-connected input DataFrame(s) and the panel's already-computed live preview. */
export interface NodeFormProps {
  explicitChoices?: boolean;
  profiles?: import("@/lib/ml/preprocessing/nodeInspection").InputProfile[];
  draftParams: Record<string, unknown>;
  onChange: (params: Record<string, unknown>) => void;
  /** Connected input DataFrames in port order (index 0 = left/primary). */
  inputDfs: DataFrame[];
  /** The panel's debounced live-preview result for the CURRENT draftParams, or null while
   *  invalid/pending — reused here instead of recomputing so the row-count estimate banner
   *  can't drift from what Apply will actually produce. */
  previewDf: DataFrame | null;
  /** What to call each input, in port order, when the forms can do better than "Input 1" (the Transform window names its second table). */
  inputLabels?: string[];
  /** The true number of rows of an input that was only read in part, in port order (undefined where `inputDfs` holds the whole table). */
  inputTotals?: (number | undefined)[];
}
