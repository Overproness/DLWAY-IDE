// The Studio's own TensorFlow.js, loaded when a deployment first needs it (a build, a check, a preview of the weights' precision).

import type { Tf } from "@/lib/deploy/runtime/prep";

let tfPromise: Promise<Tf> | null = null;

export const loadTf = (): Promise<Tf> => (tfPromise ??= import("@tensorflow/tfjs").then((m) => m as unknown as Tf));
