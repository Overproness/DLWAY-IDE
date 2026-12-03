"use client";

// Takes a picture or records a clip for the preview frame. The frame cannot ask for the camera or the microphone itself (a browser withholds
// them from a sandboxed frame, and the Studio's own header allows them for the Studio's pages only), so the Studio asks, shows its own dialog,
// and hands what it captured to the frame as if it were a chosen file. The model sees the same input either way.

import { useEffect, useRef, useState } from "react";
import { HubButton } from "../datahub/ui/hub";

export type CaptureKind = "image" | "audio";

function describe(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Access was refused. Allow it in the browser's site settings to try again.";
  if (name === "NotFoundError") return kindMissing;
  return error instanceof Error ? error.message : String(error);
}
const kindMissing = "No camera or microphone was found.";

export function CaptureDialog({ kind, onDone }: { kind: CaptureKind; onDone: (blob: Blob | null, error?: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia(kind === "image" ? { video: { facingMode: "environment" }, audio: false } : { audio: true, video: false })
      .then((s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch((error) => !cancelled && setProblem(describe(error)));
    return () => {
      cancelled = true;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, [kind]);

  const finish = (blob: Blob | null) => {
    stream.current?.getTracks().forEach((t) => t.stop());
    onDone(blob);
  };

  const takePhoto = () => {
    const el = video.current;
    if (!el) return;
    const canvas = document.createElement("canvas");
    canvas.width = el.videoWidth || 640;
    canvas.height = el.videoHeight || 480;
    canvas.getContext("2d")?.drawImage(el, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => finish(blob), "image/jpeg", 0.92);
  };

  const toggleRecording = () => {
    if (!stream.current) return;
    if (recording && recorder.current) {
      recorder.current.stop();
      return;
    }
    chunks.current = [];
    const next = new MediaRecorder(stream.current);
    next.ondataavailable = (event) => chunks.current.push(event.data);
    next.onstop = () => finish(new Blob(chunks.current, { type: next.mimeType || "audio/webm" }));
    next.start();
    recorder.current = next;
    setRecording(true);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={kind === "image" ? "Take a photo" : "Record a clip"} className="fixed inset-0 z-[60] grid place-items-center bg-black/70 p-4">
      <div className="flex w-full max-w-[520px] flex-col gap-3 rounded-[12px] border border-border bg-card p-4 shadow-xl">
        <p className="font-display text-[14px] font-semibold text-foreground">{kind === "image" ? "Take a photo for the preview" : "Record a clip for the preview"}</p>
        <p className="text-[12px] text-muted-foreground">DLWAY asks for this, not the preview, and hands the {kind === "image" ? "photo" : "clip"} to it. Nothing leaves this browser.</p>
        {problem ? (
          <p role="alert" className="rounded-lg border border-hub-danger/40 bg-hub-danger/[0.06] p-3 text-[12.5px] text-foreground">{problem}</p>
        ) : kind === "image" ? (
          <video ref={video} autoPlay playsInline muted aria-label="Camera" className="max-h-[50vh] w-full rounded-lg bg-black" />
        ) : (
          <p className="rounded-lg border border-border p-4 text-center text-[12.5px] text-muted-foreground">{recording ? "Recording…" : "The microphone is ready."}</p>
        )}
        <div className="flex justify-end gap-2">
          <HubButton variant="outline" onClick={() => onDone(null, problem ?? undefined)}>Cancel</HubButton>
          {!problem && (kind === "image" ? <HubButton variant="gradient" onClick={takePhoto}>Take photo</HubButton> : <HubButton variant="gradient" onClick={toggleRecording}>{recording ? "Stop" : "Record"}</HubButton>)}
        </div>
      </div>
    </div>
  );
}
