"use client";

// The "Live stream / device" source of Add data. The usual ways in come first: a USB board (or the simulated one), the camera, and
// the computer's own labs. The older raw capture (a WebSocket, a serial port or a USB device saved as text lines) is kept below
// for feeds the recorder does not suit.

import { useState } from "react";
import { Camera, Cable, Activity } from "lucide-react";
import { useLabs } from "@/lib/studio/labs";
import { useRecorder } from "@/lib/dataHub/streaming/recorderService";
import { HubButton, Panel } from "../ui/hub";
import { LiveCapture } from "./LiveCapture";

type LeaveHandler = () => Promise<boolean>;

export function LiveDevicePanel({ registerBeforeLeave, onSaved }: { registerBeforeLeave: (handler: LeaveHandler | null) => void; onSaved: (id: string, name: string) => void }) {
  const [raw, setRaw] = useState(false);
  const recording = useRecorder((s) => s.phase === "recording");
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Panel className="flex flex-col gap-2 p-4">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold"><Cable className="h-4 w-4 text-primary" />Record from a sensor</div>
          <p className="text-[12px] leading-relaxed text-muted-foreground">Connect an Arduino, ESP32, Pico or micro:bit over USB or Bluetooth, listen to an MQTT broker, or use the simulated board. Watch the readings live, label what is happening, and save each recording as a session in a dataset you can filter and learn from. It keeps going while you use the rest of Studio.</p>
          <div><HubButton variant="gradient" onClick={() => useRecorder.getState().openSetup()}>{recording ? "Show the recording" : "Set up a recording"}</HubButton></div>
        </Panel>
        <Panel className="flex flex-col gap-2 p-4">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold"><Camera className="h-4 w-4 text-primary" />Camera and image steps</div>
          <p className="text-[12px] leading-relaxed text-muted-foreground">Try grey, blur, edge detection, thresholds and more on a picture or the live camera, with the OpenCV code beside it. Photos you take can be saved as an image dataset.</p>
          <div className="flex gap-2"><HubButton variant="gradient" onClick={() => useLabs.getState().openImage({ camera: true })}>Open the camera</HubButton><HubButton onClick={() => useLabs.getState().openImage()}>Open Image Lab</HubButton></div>
        </Panel>
      </div>
      <Panel className="flex flex-col gap-1 p-3">
        <div className="flex items-center gap-2 text-[12.5px] font-semibold"><Activity className="h-3.5 w-3.5 text-primary" />Already recorded something?</div>
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">Press <kbd className="rounded border border-border px-1 font-mono text-[10.5px]">Ctrl</kbd>+<kbd className="rounded border border-border px-1 font-mono text-[10.5px]">K</kbd> in Data Hub and choose <b>Open in Signal Lab</b> for any sensor recording, or add the signal steps (filter, spectrum, peaks, window features) in PrepFlow or a pipeline.</p>
      </Panel>
      <div>
        <button type="button" className="text-[12px] text-primary underline-offset-2 hover:underline" onClick={() => setRaw((v) => !v)}>{raw ? "Hide raw capture" : "Raw capture: a WebSocket, serial port or USB device saved as text lines (advanced)"}</button>
      </div>
      {raw && <LiveCapture registerBeforeLeave={registerBeforeLeave} onSaved={onSaved} />}
    </div>
  );
}
