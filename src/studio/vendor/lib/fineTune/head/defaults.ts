// Settings for tuning a head on a frozen encoder in the browser. The head is small (a vector in, a few classes out), so it trains in
// seconds and the defaults are for a linear probe: one softmax layer on the encoder's vectors, which is what a pretrained encoder
// is usually good enough for. A hidden layer is an option for data a straight line cannot separate.

export const HEAD_DEFAULTS = {
  /** At most; early stopping usually ends it sooner, and the best epoch is the one kept. */
  epochs: 40,
  batchSize: 32,
  /** Calibrated on real all-MiniLM-L6-v2 vectors (q8, 12 October 2026), a linear probe on 40, 120 and 300 rows. Adam's own 0.001 is
   *  still improving at epoch 40 (validation loss 0.23 to 0.61, and 75% accuracy on 40 rows); 0.005 is close; 0.02 settles inside
   *  the 40 epochs on all three (loss 0.01 to 0.07), and early stopping keeps a higher rate safe. This is the trap of
   *  finetune_module_plan.md 7.1: a very small model trained for a few hundred steps at the default rate ends under-trained. */
  learningRate: 0.02,
  /** 0 is a linear probe (one softmax layer); N adds a hidden layer of that many units. */
  hidden: 0,
  /** Used with a hidden layer. */
  dropout: 0.2,
  l2: 1e-4,
  /** Stop when validation loss has not improved for this many epochs (0: never). */
  earlyStopPatience: 5,
} as const;

/** The choices for the hidden layer. */
export const HIDDEN_CHOICES = [0, 64, 128, 256] as const;

/** Embedding runs in the browser at a few to a few dozen rows a second: past this many rows it is refused, with the limit said. */
export const HEAD_MAX_ROWS = 20_000;
/** A classifier with more classes than this is more likely a mistake (an id column chosen as the label) than a task. */
export const HEAD_MAX_CLASSES = 200;
/** An encoder that makes fewer numbers than this of an input is more likely a classifier's scores than an embedding. */
export const HEAD_MIN_DIMENSION = 32;
/** An encoder reads at most a few hundred word pieces; text past this many characters is cut off by it. */
export const HEAD_LONG_TEXT_CHARS = 1500;

export interface HeadSettings {
  epochs: number;
  batchSize: number;
  learningRate: number;
  hidden: number;
  dropout: number;
  l2: number;
  earlyStopPatience: number;
}

export const defaultHeadSettings = (): HeadSettings => ({ ...HEAD_DEFAULTS });
