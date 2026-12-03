// Taking a photo with the visitor's camera, for a page that runs on its own (a published site, the widget, a downloaded copy). The
// dialog is the page's own and the picture never leaves the page. A page inside the Studio's preview has no camera of its own (the
// browser withholds it from a sandboxed frame), so there the Studio takes the photo and hands it over instead: see `capture` in MountOptions.

import { fillString, type AppSpec } from "../app/spec";
import { el } from "./dom";

export function cameraAvailable(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

/** Shows the camera in a dialog over the page and resolves with the photo, or null if the visitor cancelled. Rejects when the camera cannot be used. */
export async function captureFromCamera(root: HTMLElement, strings: AppSpec["strings"]): Promise<Blob | null> {
  if (!cameraAvailable()) throw new Error("this browser has no camera access here");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    throw new Error(name === "NotAllowedError" || name === "SecurityError" ? "access was refused" : name === "NotFoundError" ? "no camera was found" : error instanceof Error ? error.message : String(error));
  }

  const video = el("video", { autoplay: "", playsinline: "", muted: "", "aria-label": "Camera" });
  video.srcObject = stream;
  const take = el("button", { type: "button" }, strings.takePhoto);
  const cancel = el("button", { type: "button", class: "secondary" }, strings.cancel);
  const dialog = el("div", { class: "capture", role: "dialog", "aria-modal": "true", "aria-label": strings.useCamera }, video, el("div", { class: "actions" }, take, cancel));
  root.append(dialog);
  take.focus();

  return new Promise<Blob | null>((resolve) => {
    const finish = (blob: Blob | null) => {
      stream.getTracks().forEach((track) => track.stop());
      dialog.remove();
      resolve(blob);
    };
    cancel.addEventListener("click", () => finish(null));
    dialog.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape") finish(null);
    });
    take.addEventListener("click", () => {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => finish(blob), "image/jpeg", 0.92);
    });
  });
}

/** The sentence a refused camera is told with. */
export function cameraProblem(strings: AppSpec["strings"], error: unknown): string {
  return fillString(strings.cameraRefused, { reason: error instanceof Error ? error.message : String(error) });
}
