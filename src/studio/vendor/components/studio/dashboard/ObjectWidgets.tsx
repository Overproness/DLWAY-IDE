// dashboard/ObjectWidgets.tsx
// The things on a dashboard that are not charts: a container that lays visuals out, a text box, an image, a shape, a web page, a spacer, and a button that saves a visual's data. They
// draw straight in the page (no chart frame); what they say or show is set in the Marks panel.
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DashboardWidget } from "./types";

/** The widget types that are objects rather than charts. */
export const OBJECT_TYPES = new Set(["container", "textbox", "image", "shape", "webpage", "spacer", "download", "qa", "writeback", "scorecard"]);
export const isObjectType = (chartType: string): boolean => OBJECT_TYPES.has(chartType);

/** Whether an address may be shown in a frame or as a picture: a web address, or a picture written into the page itself. */
export function isSafeSource(url: string | undefined, allowData = false): boolean {
  if (!url) return false;
  return /^https:\/\//i.test(url) || (allowData && /^data:image\/(png|jpeg|gif|webp|svg\+xml)[;,]/i.test(url));
}

/** The data of a visual as a CSV file: a header, then a row for each mark, with a leading apostrophe on text that would otherwise run as a formula in a spreadsheet. */
export function rowsToCsv(rows: readonly Record<string, unknown>[], measureKeys: readonly string[], nameLabel = "name"): string {
  const cell = (v: unknown): string => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [[nameLabel, ...measureKeys].map(cell).join(","), ...rows.map((r) => [r.name, ...measureKeys.map((k) => r[k])].map(cell).join(","))].join("\n");
}

interface ObjectWidgetProps {
  widget: DashboardWidget;
  /** The text of a text box with the parameters and numbers it quotes filled in. */
  text?: string;
  onDownload?: (widget: DashboardWidget) => void;
}

export function ObjectWidget({ widget, text, onDownload }: ObjectWidgetProps) {
  const m = widget.marks;
  switch (widget.chartType) {
    case "container":
      return <div className="h-full w-full rounded-lg border border-dashed border-studio-border/70 bg-muted/10" data-object="container" aria-label="Container" />;
    case "spacer":
      return <div className="h-full w-full" data-object="spacer" aria-hidden="true" />;
    case "textbox":
      return (
        <div
          className="h-full w-full overflow-auto whitespace-pre-wrap break-words p-2"
          data-object="textbox"
          style={{ textAlign: m.textAlign ?? "left", color: m.textColor || undefined, fontSize: m.textSize ?? 14, fontWeight: m.textBold ? 700 : 400 }}
        >
          {text ?? m.text ?? ""}
          {!(text ?? m.text) && <span className="text-muted-foreground/50">Type the text in the Marks panel.</span>}
        </div>
      );
    case "image":
      return isSafeSource(m.imageUrl, true) ? (
        // eslint-disable-next-line @next/next/no-img-element -- a picture the person chose, of any size and address
        <img src={m.imageUrl} alt={m.imageAlt ?? ""} className="h-full w-full" style={{ objectFit: m.imageFit ?? "contain" }} data-object="image" />
      ) : (
        <div className="flex h-full w-full items-center justify-center p-3 text-center text-[11px] text-muted-foreground/60" data-object="image">Choose a picture in the Marks panel (https address or an image file).</div>
      );
    case "shape": {
      const kind = m.shapeKind ?? "rectangle";
      const fill = m.shapeFill ?? "transparent", stroke = m.shapeStroke ?? "currentColor", sw = m.shapeStrokeWidth ?? 2;
      return (
        <svg className="h-full w-full text-muted-foreground" viewBox="0 0 100 100" preserveAspectRatio="none" data-object="shape" data-shape={kind}>
          {kind === "rectangle" && <rect x={sw / 2} y={sw / 2} width={100 - sw} height={100 - sw} rx={3} fill={fill} stroke={stroke} strokeWidth={sw} vectorEffect="non-scaling-stroke" />}
          {kind === "ellipse" && <ellipse cx={50} cy={50} rx={50 - sw / 2} ry={50 - sw / 2} fill={fill} stroke={stroke} strokeWidth={sw} vectorEffect="non-scaling-stroke" />}
          {(kind === "line" || kind === "arrow") && <line x1={0} y1={50} x2={kind === "arrow" ? 92 : 100} y2={50} stroke={stroke} strokeWidth={sw} vectorEffect="non-scaling-stroke" />}
          {kind === "arrow" && <polygon points="100,50 90,42 90,58" fill={stroke} />}
        </svg>
      );
    }
    case "webpage":
      return isSafeSource(m.webUrl) ? (
        // a frame that cannot reach the dashboard: no same-origin access, no top navigation, no forms
        <iframe src={m.webUrl} title={m.title || "Web page"} className="h-full w-full border-0" sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" data-object="webpage" />
      ) : (
        <div className="flex h-full w-full items-center justify-center p-3 text-center text-[11px] text-muted-foreground/60" data-object="webpage">Enter an https:// address in the Marks panel.</div>
      );
    case "download":
      return (
        <div className="flex h-full w-full items-center justify-center p-2" data-object="download">
          <Button size="sm" className="gap-1.5" disabled={!m.downloadTarget} onClick={(e) => { e.stopPropagation(); onDownload?.(widget); }}>
            <Download className="h-3.5 w-3.5" />
            {m.downloadLabel || m.title || "Download data"}
          </Button>
        </div>
      );
    default:
      return null;
  }
}
