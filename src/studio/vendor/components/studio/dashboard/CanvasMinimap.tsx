"use client";

import { useRef } from "react";
import { clampCanvasSize, type CanvasSize } from "./canvasView";
import type { DashboardWidget } from "./types";

export interface ViewportMetrics {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  /** Where the page starts inside the scrolling viewport. */
  originLeft: number;
  originTop: number;
}

interface CanvasMinimapProps {
  size: CanvasSize;
  widgets: Pick<DashboardWidget, "id" | "x" | "y" | "width" | "height">[];
  zoom: number;
  metrics: ViewportMetrics;
  selectedId: string | null;
  /** Scrolls the canvas so this page point is at the centre of the viewport. */
  onNavigate: (pageX: number, pageY: number) => void;
}

const MAP_MAX_WIDTH = 176;
const MAP_MAX_HEIGHT = 120;

/** A small overview of the page with the part currently on screen outlined. Click or drag to move. */
export function CanvasMinimap({ size, widgets, zoom, metrics, selectedId, onNavigate }: CanvasMinimapProps) {
  const surface = useRef<HTMLDivElement>(null);
  const page = clampCanvasSize(size);
  const scale = Math.min(MAP_MAX_WIDTH / page.width, MAP_MAX_HEIGHT / page.height);
  const mapWidth = page.width * scale;
  const mapHeight = page.height * scale;

  const view = {
    x: Math.max(0, (metrics.scrollLeft - metrics.originLeft) / zoom),
    y: Math.max(0, (metrics.scrollTop - metrics.originTop) / zoom),
    width: metrics.clientWidth / zoom,
    height: metrics.clientHeight / zoom,
  };
  view.width = Math.min(view.width, page.width - view.x);
  view.height = Math.min(view.height, page.height - view.y);

  const moveTo = (clientX: number, clientY: number) => {
    const rect = surface.current?.getBoundingClientRect();
    if (!rect) return;
    onNavigate((clientX - rect.left) / scale, (clientY - rect.top) / scale);
  };

  return (
    <div
      className="absolute bottom-3 left-3 z-20 rounded-md border border-studio-border bg-studio-panel/95 p-1.5 shadow-lg backdrop-blur-sm"
      onClick={(e) => e.stopPropagation()}
      data-testid="dashboard-minimap"
    >
      <div
        ref={surface}
        role="presentation"
        aria-label="Minimap"
        className="relative cursor-pointer touch-none overflow-hidden rounded-sm border border-studio-border bg-studio-bg"
        style={{ width: mapWidth, height: mapHeight }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          moveTo(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) moveTo(e.clientX, e.clientY);
        }}
      >
        {widgets.map((w) => (
          <div
            key={w.id}
            className={`absolute rounded-[1px] ${w.id === selectedId ? "bg-primary" : "bg-muted-foreground/40"}`}
            style={{ left: w.x * scale, top: w.y * scale, width: Math.max(2, w.width * scale), height: Math.max(2, w.height * scale) }}
          />
        ))}
        <div
          className="pointer-events-none absolute border border-primary bg-primary/10"
          style={{ left: view.x * scale, top: view.y * scale, width: Math.max(4, view.width * scale), height: Math.max(4, view.height * scale) }}
        />
      </div>
    </div>
  );
}
