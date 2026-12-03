"use client";

// The preview: the built bundle running in a sandboxed frame, at phone, tablet or desktop width. It is the playground, so there is no
// separate one. The frame is a static page of ours (public/deploy-runtime/preview.html) whose response is sandboxed by a header and which
// is given the bundle's files by message; it runs the bundle's own runtime, so what is seen is what ships (see preview-frame.js for the
// messages, proxy.ts for the policy).

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useTheme } from "@/hooks/use-theme";
import type { AppSpec } from "@/lib/deploy/app/spec";
import { isHubBundle, type AnyBundle } from "@/lib/deploy/hub/bundle";
import type { SelfTestReport } from "@/lib/deploy/hub/runtime/app";
import { filesOf, FRAME_CHANNEL, FRAME_SANDBOX, FRAME_SRC } from "@/lib/deploy/frame";
import { loadOrtEngine } from "@/lib/deploy/onnx/engine";
import { TFJS_VERSION } from "@/lib/deploy/pins";
import type { BackendMeasurement } from "@/lib/deploy/runtime/measure";
import type { TestReport } from "@/lib/deploy/runtime/model";
import { CaptureDialog, type CaptureKind } from "./CaptureDialog";
import { loadKey } from "./previewKey";
import type { Entered, FrameState, PreviewApi } from "./useDeployment";

export type DeviceWidth = "phone" | "tablet" | "desktop";
export const DEVICES: Record<DeviceWidth, { label: string; width: number; height: number }> = {
  phone: { label: "Phone", width: 375, height: 720 },
  tablet: { label: "Tablet", width: 768, height: 900 },
  desktop: { label: "Desktop", width: 1280, height: 860 },
};

const CHANNEL = FRAME_CHANNEL;
const TF_FILE = `tf-${TFJS_VERSION}.min.js`;

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

export interface PreviewFrameProps {
  bundle: AnyBundle | null;
  /** The page as it is being edited, ahead of the bundle (which is built after the person stops typing). */
  app: AppSpec | null;
  width: DeviceWidth;
  onFrame: (patch: Partial<FrameState>) => void;
  apiRef: Ref<PreviewApi | null>;
  title: string;
}

export function PreviewFrame({ bundle, app, width, onFrame, apiRef, title }: PreviewFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [capture, setCapture] = useState<{ id: string; kind: CaptureKind } | null>(null);
  const [scale, setScale] = useState(1);
  const loadedKey = useRef<string | null>(null);
  const loaded = useRef(false);
  const pending = useRef(new Map<string, Pending>());
  const counter = useRef(0);
  const { resolvedTheme } = useTheme();

  const post = useCallback((message: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, "*");
  }, []);

  const ask = useCallback(
    <T,>(type: "measure" | "tests" | "entered" | "selftest"): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const id = `q${++counter.current}`;
        pending.current.set(id, { resolve: resolve as (value: never) => void, reject });
        post({ type, id });
        // Asking a Hugging Face model a question downloads it first, which a slow connection can take a long while over.
        setTimeout(() => {
          if (pending.current.delete(id)) reject(new Error("The preview did not answer."));
        }, type === "selftest" ? 900_000 : 60_000);
      }),
    [post],
  );

  useImperativeHandle(
    apiRef,
    () => ({
      measure: () => ask<BackendMeasurement[]>("measure"),
      runTests: () => ask<TestReport>("tests"),
      entered: () => ask<Entered>("entered"),
      // Loading a model can take minutes (it is downloaded), so this one is not given the minute the others are.
      selfTest: () => ask<SelfTestReport>("selftest"),
    }),
    [ask],
  );

  // What the frame says.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const data = event.data as { channel?: string; type?: string; id?: string; [key: string]: unknown } | null;
      if (!data || data.channel !== CHANNEL) return;
      switch (data.type) {
        case "ready":
          setReady(true);
          break;
        case "mounted":
          // A Hugging Face model's page is drawn at once; its model loads after, when it is small enough to load by itself or when asked.
          loaded.current = true;
          break;
        case "loaded":
          loaded.current = true;
          onFrame({ loaded: true, backend: String(data.backend), loadMs: Number(data.loadMs), error: null });
          break;
        case "predicted":
          onFrame({ lastMs: Number(data.ms) });
          break;
        case "error": {
          const message = String(data.message ?? "An error in the preview.");
          const waiting = data.id ? pending.current.get(data.id) : undefined;
          if (waiting && data.id) {
            pending.current.delete(data.id);
            waiting.reject(new Error(message));
          } else onFrame({ error: message });
          break;
        }
        case "measured":
        case "tests":
        case "selftest":
        case "entered": {
          const waiting = data.id ? pending.current.get(data.id) : undefined;
          if (waiting && data.id) {
            pending.current.delete(data.id);
            waiting.resolve((data.type === "measured" ? data.results : data.type === "tests" || data.type === "selftest" ? data.report : data.entered) as never);
          }
          break;
        }
        case "capture":
          setCapture({ id: String(data.id), kind: data.kind === "audio" ? "audio" : "image" });
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onFrame]);

  // Give the frame the bundle when it is new, or when what runs in it has changed.
  const key = bundle ? loadKey(bundle) : null;
  useEffect(() => {
    if (!ready || !bundle || !key || loadedKey.current === key) return;
    loadedKey.current = key;
    loaded.current = false;
    onFrame({ loaded: false, tests: null, measured: null, selfTest: null, error: null });
    const id = `l${++counter.current}`;
    if (isHubBundle(bundle)) post({ type: "load", kind: "hub", id, files: filesOf(bundle) });
    else if (bundle.manifest.runtime.backend === "onnx") {
      // A model exported to ONNX runs on ONNX Runtime, whose engine files the frame is handed because it may not fetch them.
      const files = filesOf(bundle);
      void loadOrtEngine().then(
        (engine) => loadedKey.current === key && post({ type: "load", id, files, ort: engine }),
        (error) => onFrame({ error: error instanceof Error ? error.message : String(error) }),
      );
    } else if (bundle.manifest.runtime.backend === "classical") post({ type: "load", id, files: filesOf(bundle), library: "none" });
    else post({ type: "load", id, files: filesOf(bundle), tfFile: TF_FILE });
  }, [ready, bundle, key, post, onFrame]);

  // The page as it is being edited: redrawn in place, with the Studio's theme where the page says "automatic". It is drawn again when the description changes or the frame has been given
  // another model to run, and not when a build finishes with the same model: a redraw throws away what a visitor is in the middle of (a photo being taken).
  const effective = app ? { ...app, look: { ...app.look, theme: app.look.theme === "auto" ? (resolvedTheme === "dark" ? "dark" : "light") : app.look.theme } } : null;
  const specKey = effective ? JSON.stringify(effective) : null;
  useEffect(() => {
    if (!ready || !effective || !loaded.current) return;
    post({ type: "spec", spec: effective });
    // `effective` is derived from `specKey`; sending on its text is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, specKey, post, key]);
  // The first redraw has to wait for the frame to have loaded; do it when it says so.
  useEffect(() => {
    const onLoaded = (event: MessageEvent) => {
      const data = event.data as { channel?: string; type?: string } | null;
      if (event.source === frame.current?.contentWindow && data?.channel === CHANNEL && (data.type === "loaded" || data.type === "mounted") && effective) post({ type: "spec", spec: effective });
    };
    window.addEventListener("message", onLoaded);
    return () => window.removeEventListener("message", onLoaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specKey, post]);

  // Fit the device to the pane: a tablet or a desktop is shown smaller than it is, not cut off.
  const device = DEVICES[width];
  useEffect(() => {
    const el = holder.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 2) / device.width));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [device.width]);

  const finishCapture = (blob: Blob | null, error?: string) => {
    if (capture) post({ type: "captured", id: capture.id, blob, error: blob ? undefined : error });
    setCapture(null);
  };

  return (
    <>
      <div ref={holder} className="min-w-0 flex-1 overflow-auto">
        <div style={{ width: device.width * scale, height: device.height * scale }} className="mx-auto overflow-hidden rounded-[14px] border border-border bg-card shadow-sm">
          <div style={{ width: device.width, height: device.height, transform: `scale(${scale})`, transformOrigin: "top left" }} className="flex flex-col">
            <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-border bg-foreground/[0.04] px-3" aria-hidden>
              <span className="h-[7px] w-[7px] rounded-full bg-foreground/25" />
              <span className="h-[7px] w-[7px] rounded-full bg-foreground/25" />
              <span className="h-[7px] w-[7px] rounded-full bg-foreground/25" />
              <span className="ml-2 truncate font-mono text-[10.5px] text-muted-foreground">{title}</span>
            </div>
            {/* No allow-same-origin: the frame has an opaque origin and cannot read the Studio's storage, cookies or tokens. */}
            <iframe
              ref={frame}
              title="Preview of the web app"
              src={FRAME_SRC}
              sandbox={FRAME_SANDBOX}
              className="min-h-0 w-full flex-1 border-0 bg-background"
            />
          </div>
        </div>
      </div>
      {capture && <CaptureDialog kind={capture.kind} onDone={finishCapture} />}
    </>
  );
}
