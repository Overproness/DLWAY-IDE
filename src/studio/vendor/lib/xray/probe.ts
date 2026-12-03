// The X-ray probe (M10, §4.1): what each layer of a model is doing, measured on a fixed batch of rows after an epoch, in inference mode, so it changes neither the batch-norm statistics nor the random
// stream and a run with it on trains to the same weights as one with it off. This is the JavaScript text that goes into the generated training script (the script runs in a worker, where it is
// evaluated; the page does not allow eval), so it is held as a string and tested by running it.
//
// Per layer it reads back only small numbers: the activation's mean, spread, range, how much of it is exactly zero or saturated, the units that are zero for every probe row and a 30-bin histogram;
// the gradient's norm; the weights' norm and how far they moved since the last probe. A probe that throws turns X-ray off for the rest of the run, with a note. Training is never affected.

export const XRAY_BINS = 30;
export const XRAY_PROBE_ROWS = 128;

/** The helper the generated script carries. `__xrayLossName` is the name of the compiled loss ("categoricalCrossentropy", "meanSquaredError", ...); the script defines it before this. */
export const XRAY_PROBE_HELPER = String.raw`
// ─── X-ray: what each layer does, measured on a fixed batch of rows after each epoch (inference mode; nothing here changes training) ───
const __xray = (() => {
  const BINS = ${XRAY_BINS};
  let off = false;
  let batch = null;
  let actModel = null;
  let layers = [];
  const before = new Map();
  // The rows probed: fewer if probing costs more than a twentieth of the training time between probes.
  let rows = ${XRAY_PROBE_ROWS};
  let costly = 0;
  let lastEnd = 0;
  let source = null;
  let sentInputs = false;

  const scalar = (t) => t.dataSync()[0];
  const lossOf = (name, y, p) => {
    if (name === "categoricalCrossentropy") return tf.metrics.categoricalCrossentropy(y, p);
    if (name === "binaryCrossentropy") return tf.metrics.binaryCrossentropy(y, p);
    return tf.metrics.meanSquaredError(y, p);
  };
  const saturating = (layer) => {
    const a = (layer.getConfig && layer.getConfig().activation) || "";
    return a === "sigmoid" || a === "tanh" || layer.getClassName() === "Softmax" ? a || "softmax" : null;
  };

  function take(xs, ys) {
    // the same rows at every probe, spread over the data (no random numbers drawn)
    const n = xs.shape[0];
    const count = Math.min(rows, n);
    const step = Math.max(1, Math.floor(n / count));
    const index = tf.tensor1d(Array.from({ length: count }, (_, i) => Math.min(n - 1, i * step)), "int32");
    // a model with several outputs has a target for each, by name
    batch = { x: tf.gather(xs, index), y: ys instanceof tf.Tensor ? tf.gather(ys, index) : Object.fromEntries(Object.entries(ys).map(([name, y]) => [name, tf.gather(y, index)])) };
    index.dispose();
  }

  function prepare(model, xs, ys) {
    source = { xs, ys };
    take(xs, ys);
    layers = model.layers.filter((layer) => layer.getClassName() !== "InputLayer");
    actModel = tf.model({ inputs: model.inputs, outputs: layers.map((layer) => layer.output) });
  }

  const release = () => {
    if (!batch) return;
    batch.x.dispose();
    if (batch.y instanceof tf.Tensor) batch.y.dispose();
    else Object.values(batch.y).forEach((t) => t.dispose());
    batch = null;
  };

  /** The loss on the probe rows: one output, or the sum over several outputs, each with its own loss. */
  const lossValue = (model, lossName) => {
    const out = model.apply(batch.x, { training: false });
    if (!Array.isArray(lossName)) return tf.mean(lossOf(lossName, batch.y, out));
    return lossName.reduce((sum, head, i) => tf.add(sum, tf.mean(lossOf(head.loss, batch.y[head.output], out[i]))), tf.scalar(0));
  };

  function activation(layer, a) {
    return tf.tidy(() => {
      const flat = a.flatten();
      const mean = scalar(tf.mean(flat));
      const std = Math.sqrt(Math.max(0, scalar(tf.mean(tf.square(tf.sub(flat, mean))))));
      const min = scalar(tf.min(flat));
      const max = scalar(tf.max(flat));
      const zero = scalar(tf.mean(tf.cast(tf.equal(flat, 0), "float32")));
      const kind = saturating(layer);
      const saturated = kind ? scalar(tf.mean(tf.cast(kind === "tanh" ? tf.greater(tf.abs(flat), 0.98) : tf.logicalOr(tf.less(flat, 0.02), tf.greater(flat, 0.98)), "float32"))) : null;
      // a unit (the last axis) that is zero for every probe row
      const perUnit = a.rank > 1 ? tf.mean(tf.cast(tf.equal(a, 0), "float32"), Array.from({ length: a.rank - 1 }, (_, i) => i)) : null;
      const dead = perUnit ? scalar(tf.mean(tf.cast(tf.equal(perUnit, 1), "float32"))) : null;
      const span = max - min;
      const bins = tf.bincount(tf.cast(tf.clipByValue(tf.floor(tf.mul(tf.div(tf.sub(flat, min), span > 0 ? span : 1), BINS)), 0, BINS - 1), "int32"), tf.tensor1d([], "int32"), BINS);
      return { mean, std, min, max, zero, saturated, dead, histogram: Array.from(bins.dataSync()) };
    });
  }

  /** steps: how many training steps since the last probe (for the update ratio per step). */
  async function probe(model, xs, ys, lossName, epoch, steps) {
    if (off) return null;
    const started = Date.now();
    try {
      if (!actModel) prepare(model, xs, ys);
      const frame = { kind: "xray", epoch, layers: {}, loss: null, ...(steps ? { steps } : {}) };
      const outputs = actModel.predict(batch.x);
      const list = Array.isArray(outputs) ? outputs : [outputs];
      layers.forEach((layer, i) => {
        frame.layers[layer.name] = { class: layer.getClassName(), act: activation(layer, list[i]) };
      });
      list.forEach((t) => t.dispose());
      // gradients of the loss on the probe batch, without applying them
      const variables = model.trainableWeights.map((w) => w.val);
      const result = tf.variableGrads(() => lossValue(model, lossName), variables);
      frame.loss = scalar(result.value);
      layers.forEach((layer) => {
        const weights = layer.trainableWeights.map((w) => w.val);
        if (weights.length === 0) return;
        let g = 0;
        let w2 = 0;
        let moved = 0;
        let was = 0;
        // everything made in here is released at the end; the copy kept for the next probe is the one thing that is not
        tf.tidy(() => {
          for (const v of weights) {
            g += scalar(tf.sum(tf.square(result.grads[v.name])));
            w2 += scalar(tf.sum(tf.square(v)));
            const old = before.get(v.name);
            if (old) {
              moved += scalar(tf.sum(tf.square(tf.sub(v, old))));
              was += scalar(tf.sum(tf.square(old)));
              old.dispose();
            }
            before.set(v.name, tf.keep(v.clone()));
          }
        });
        frame.layers[layer.name].grad = Math.sqrt(g);
        frame.layers[layer.name].weight = Math.sqrt(w2);
        frame.layers[layer.name].update = was > 0 ? Math.sqrt(moved) / Math.sqrt(was) : null;
      });
      Object.values(result.grads).forEach((t) => t.dispose());
      result.value.dispose();
      // The scale of each input column, once.
      if (!sentInputs) {
        sentInputs = true;
        frame.inputs = tf.tidy(() => {
          if (batch.x.rank !== 2) return [];
          const m = tf.moments(batch.x, 0);
          const mean = m.mean.dataSync();
          const variance = m.variance.dataSync();
          return Array.from(mean, (v, i) => ({ mean: v, std: Math.sqrt(variance[i]) }));
        });
      }
      // Too costly (more than a twentieth of the time since the last probe), twice: probe half as many rows, and say so.
      const cost = Date.now() - started;
      costly = lastEnd && cost > 0.05 * (started - lastEnd) && cost > 200 ? costly + 1 : 0;
      lastEnd = Date.now();
      if (costly >= 2 && rows > 16) {
        rows = Math.max(16, Math.floor(rows / 2));
        costly = 0;
        release();
        take(source.xs, source.ys);
        frame.note = "X-ray was taking more than 5% of the training time: it now probes " + rows + " rows.";
      }
      return frame;
    } catch (error) {
      off = true;
      return { kind: "xray", epoch, disabled: String(error && error.message ? error.message : error), layers: {}, loss: null };
    }
  }

  function done() {
    release();
    for (const t of before.values()) t.dispose();
    before.clear();
    actModel = null;
    source = null;
    sentInputs = false;
    rows = ${XRAY_PROBE_ROWS};
    costly = 0;
    lastEnd = 0;
  }
  return { probe, done };
})();
`;
