// The one set of defaults for fine-tuning a project model, used by the Fine-Tune screen and by a
// pipeline's Fine-tune step alike, so the same model and data give the same run from either.
//
// Fine-tuning continues from weights that are already good, so it takes a gentler learning rate than
// training from scratch. Every layer is trained unless told otherwise: freezing the early layers is a
// choice for data unlike what the model first saw, not a default. Early stopping makes a generous
// number of epochs safe, since the best one is the one kept.

export const FINE_TUNE_DEFAULTS = {
  epochs: 20,
  batchSize: 32,
  learningRate: 0.0005,
  /** 0 trains every layer; N trains only the last N and freezes the rest. */
  trainableLayers: 0,
  /** Stop when the validation loss has not improved for this many epochs (0: never). */
  earlyStopPatience: 3,
} as const;

/** Share of the rows held out for validation when the data has no train / val split of its own. */
export const DEFAULT_VALIDATION_FRACTION = 0.2;

/** Fine-tuning runs in the browser, on rows held in memory; past this many it is refused with the limit stated. */
export const FINE_TUNE_MAX_ROWS = 200_000;
