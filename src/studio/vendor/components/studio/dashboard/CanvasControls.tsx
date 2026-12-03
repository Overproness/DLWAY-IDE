"use client";

import { useState } from "react";
import { Map as MapIcon, Maximize2, Minus, Plus, RectangleHorizontal } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  CANVAS_MAX,
  CANVAS_MIN,
  CANVAS_PRESETS,
  clampCanvasSize,
  presetIdFor,
  stepZoom,
  type CanvasSize,
} from "./canvasView";

export type ZoomMode = "fit" | number;

interface CanvasControlsProps {
  size: CanvasSize;
  onSizeChange: (size: CanvasSize) => void;
  /** The zoom actually applied, so "Fit" can show the number it resolved to. */
  zoom: number;
  zoomMode: ZoomMode;
  onZoomModeChange: (mode: ZoomMode) => void;
  minimap: boolean;
  onMinimapChange: (on: boolean) => void;
}

const iconButton =
  "flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent";

/** Page size, zoom and minimap controls, in the strip under the dashboard canvas. */
export function CanvasControls({ size, onSizeChange, zoom, zoomMode, onZoomModeChange, minimap, onMinimapChange }: CanvasControlsProps) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(String(size.width));
  const [height, setHeight] = useState(String(size.height));
  const presetId = presetIdFor(size);

  const choosePreset = (next: CanvasSize) => {
    onSizeChange(next);
    setOpen(false);
  };

  const applyCustom = () => {
    const next = clampCanvasSize({ width: Number(width), height: Number(height) });
    setWidth(String(next.width));
    setHeight(String(next.height));
    onSizeChange(next);
    setOpen(false);
  };

  return (
    <div className="ml-auto flex shrink-0 items-center gap-1 border-l border-studio-border pl-2">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setWidth(String(size.width));
            setHeight(String(size.height));
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <button
            className="flex h-6 items-center gap-1.5 rounded px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            aria-label={`Page size ${size.width} by ${size.height}. Change.`}
          >
            <RectangleHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular-nums">
              {size.width} x {size.height}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" side="top" className="w-64 p-2 text-xs">
          <div className="px-1 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Page size</div>
          <div role="radiogroup" aria-label="Page size" className="flex flex-col">
            {CANVAS_PRESETS.map((preset) => (
              <button
                key={preset.id}
                role="radio"
                aria-checked={presetId === preset.id}
                className={`rounded px-2 py-1.5 text-left transition-colors hover:bg-muted/60 ${presetId === preset.id ? "bg-primary/10 text-primary" : ""}`}
                onClick={() => choosePreset(preset.size)}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="mt-2 border-t border-studio-border px-1 pt-2">
            <div className="pb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Custom</div>
            <form
              noValidate
              className="flex items-end gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                applyCustom();
              }}
            >
              <label className="flex-1 text-[10px] text-muted-foreground">
                Width
                <Input
                  type="number"
                  inputMode="numeric"
                  min={CANVAS_MIN.width}
                  max={CANVAS_MAX.width}
                  value={width}
                  onChange={(e) => setWidth(e.target.value)}
                  className="mt-0.5 h-7 px-2 text-xs"
                />
              </label>
              <label className="flex-1 text-[10px] text-muted-foreground">
                Height
                <Input
                  type="number"
                  inputMode="numeric"
                  min={CANVAS_MIN.height}
                  max={CANVAS_MAX.height}
                  value={height}
                  onChange={(e) => setHeight(e.target.value)}
                  className="mt-0.5 h-7 px-2 text-xs"
                />
              </label>
              <button type="submit" className="h-7 rounded bg-primary px-2.5 text-[11px] font-medium text-primary-foreground hover:bg-primary/90">
                Set
              </button>
            </form>
            <p className="mt-1.5 text-[10px] leading-snug text-muted-foreground">
              From {CANVAS_MIN.width} x {CANVAS_MIN.height} up to {CANVAS_MAX.width} x {CANVAS_MAX.height}. Charts outside a smaller page are moved back onto it.
            </p>
          </div>
        </PopoverContent>
      </Popover>

      <div className="flex items-center" role="group" aria-label="Zoom">
        <button className={iconButton} aria-label="Zoom out" onClick={() => onZoomModeChange(stepZoom(zoom, -1))}>
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          className="w-11 rounded px-1 text-center text-[11px] tabular-nums text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
          aria-label="Reset zoom to 100%"
          title="Reset zoom to 100%"
          onClick={() => onZoomModeChange(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button className={iconButton} aria-label="Zoom in" onClick={() => onZoomModeChange(stepZoom(zoom, 1))}>
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          className={`${iconButton} ${zoomMode === "fit" ? "bg-primary/10 text-primary" : ""}`}
          aria-label="Fit page to window"
          aria-pressed={zoomMode === "fit"}
          title="Fit page to window"
          onClick={() => onZoomModeChange("fit")}
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <button
        className={`${iconButton} ${minimap ? "bg-primary/10 text-primary" : ""}`}
        aria-label="Minimap"
        aria-pressed={minimap}
        title={minimap ? "Hide minimap" : "Show minimap"}
        onClick={() => onMinimapChange(!minimap)}
      >
        <MapIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
