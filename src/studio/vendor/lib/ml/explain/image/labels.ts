// The methods' names, apart from the worker code that runs them, so the model card can read them without loading it.

export const IMAGE_METHODS = ["saliency", "integrated", "gradcam"] as const;
export type ImageMethod = (typeof IMAGE_METHODS)[number];

export const IMAGE_METHOD_LABEL: Record<ImageMethod, string> = {
  saliency: "Gradient saliency",
  integrated: "Integrated gradients",
  gradcam: "Grad-CAM",
};
