// grid/PrintDialog.tsx
// Print setup for a grid, as a spreadsheet has it: paper and orientation, whether the table is narrowed to the page or continued on pages across, the column names repeated on each page, grid lines,
// row numbers, text for the top and bottom of every page (&P page, &N pages, &D date, &T title), page breaks, and a sensitivity label — and a PDF to save.
import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { printTable, type PrintColumn, type PrintSetup } from "@/lib/export/printTable";
import type { CellValue } from "@/lib/ml/preprocessing/types";
import { HubButton } from "../datahub/ui/hub";

interface PrintDialogProps {
  title: string;
  columns: PrintColumn[];
  rows: readonly (readonly CellValue[])[];
  /** The columns the person has selected, by name: printing only those is offered. */
  selectedColumns?: string[];
  /** The sensitivity label of the table, put at the top of every page. */
  label?: string;
  onClose: () => void;
}

const SELECT = "h-8 w-full rounded-md border border-border bg-background px-2 text-xs";

export function PrintDialog({ title, columns, rows, selectedColumns = [], label, onClose }: PrintDialogProps) {
  const [paper, setPaper] = useState<NonNullable<PrintSetup["paper"]>>("A4");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [fit, setFit] = useState(true);
  const [repeat, setRepeat] = useState(true);
  const [grid, setGrid] = useState(true);
  const [numbers, setNumbers] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [header, setHeader] = useState("&T");
  const [footer, setFooter] = useState("Page &P of &N");
  const [breaks, setBreaks] = useState("");

  const setup = useMemo((): PrintSetup => {
    const picked = onlySelected && selectedColumns.length > 0 ? columns.map((c, i) => ({ c, i })).filter(({ c }) => selectedColumns.includes(c.name)).map(({ i }) => i) : [];
    return {
      title,
      paper,
      ...(orientation !== "auto" ? { orientation } : {}),
      fitToWidth: fit,
      repeatHeader: repeat,
      gridLines: grid,
      rowNumbers: numbers,
      header: header ? { left: header, right: "&D" } : undefined,
      footer: footer ? { center: footer } : undefined,
      pageBreaks: breaks.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0).map((n) => n - 1),
      label,
      ...(picked.length > 0 ? { area: { r0: 0, r1: Math.max(0, rows.length - 1), c0: Math.min(...picked), c1: Math.max(...picked) } } : {}),
    };
  }, [title, paper, orientation, fit, repeat, grid, numbers, onlySelected, selectedColumns, columns, rows.length, header, footer, breaks, label]);

  const save = () => {
    const result = printTable(columns, rows, setup);
    const url = URL.createObjectURL(new Blob([result.bytes as BlobPart], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\w.-]+/g, "_") || "table"}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" data-testid="print-setup">
        <DialogHeader>
          <DialogTitle>Print setup</DialogTitle>
          <DialogDescription>{rows.length.toLocaleString()} rows, {columns.length} columns. The table is saved as a PDF.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label className="space-y-1">
            <span>Paper</span>
            <select className={SELECT} aria-label="Paper" value={paper} onChange={(e) => setPaper(e.target.value as typeof paper)}>
              {["A4", "A3", "A5", "Letter", "Legal"].map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span>Orientation</span>
            <select className={SELECT} aria-label="Orientation" value={orientation} onChange={(e) => setOrientation(e.target.value as typeof orientation)}>
              <option value="auto">Automatic</option>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label className="space-y-1">
            <span>Top of each page</span>
            <Input className="h-8 text-xs" aria-label="Top of each page" value={header} onChange={(e) => setHeader(e.target.value)} />
          </label>
          <label className="space-y-1">
            <span>Bottom of each page</span>
            <Input className="h-8 text-xs" aria-label="Bottom of each page" value={footer} onChange={(e) => setFooter(e.target.value)} />
          </label>
          <label className="col-span-2 space-y-1">
            <span>Start a new page after row (numbers, separated by commas)</span>
            <Input className="h-8 text-xs" aria-label="Page breaks" value={breaks} placeholder="25, 50" onChange={(e) => setBreaks(e.target.value)} />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-1 text-xs">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} /> Fit all columns on the page</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} /> Repeat the column names</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grid lines</label>
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={numbers} onChange={(e) => setNumbers(e.target.checked)} /> Row numbers</label>
          {selectedColumns.length > 0 && <label className="col-span-2 flex items-center gap-1.5"><input type="checkbox" checked={onlySelected} onChange={(e) => setOnlySelected(e.target.checked)} /> Only the selected columns</label>}
        </div>
        <div className="flex justify-end gap-2">
          <HubButton variant="ghost" size="sm" onClick={onClose}>Close</HubButton>
          <HubButton variant="outline" size="sm" onClick={save}>Save as PDF</HubButton>
        </div>
      </DialogContent>
    </Dialog>
  );
}
