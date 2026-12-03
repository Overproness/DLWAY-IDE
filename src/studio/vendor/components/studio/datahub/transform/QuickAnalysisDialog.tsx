// QuickAnalysisDialog.tsx
// Quick Analysis of the cells selected in the grid: the totals of each column of numbers (with the step that adds one as a column), formatting worth trying, and the charts that suit the selection.
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "../ui/hub";
import type { QuickAnalysis } from "@/components/studio/grid/special";

const fmt = (n: number): string => (Math.abs(n) >= 1000 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 100) / 100));

export function QuickAnalysisDialog({ analysis, onClose, onAddTotal, onAddChart }: { analysis: QuickAnalysis; onClose: () => void; onAddTotal: (column: string) => void; onAddChart?: (chart: QuickAnalysis["charts"][number]) => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg" data-testid="quick-analysis">
        <DialogHeader>
          <DialogTitle>Quick analysis</DialogTitle>
          <DialogDescription>Suggestions for the cells selected.</DialogDescription>
        </DialogHeader>
        {analysis.totals.length === 0 ? (
          <p className="text-xs text-muted-foreground">The cells selected hold no numbers, so there is nothing to total. Select a column of numbers.</p>
        ) : (
          <section>
            <h4 className="mb-1 text-xs font-semibold">Totals</h4>
            <table className="w-full text-xs">
              <thead><tr className="text-left text-muted-foreground"><th>Column</th><th className="text-right">Sum</th><th className="text-right">Average</th><th className="text-right">Count</th><th className="text-right">Min</th><th className="text-right">Max</th><th /></tr></thead>
              <tbody>
                {analysis.totals.map((t) => (
                  <tr key={t.column}>
                    <td>{t.column}</td><td className="text-right tabular-nums">{fmt(t.sum)}</td><td className="text-right tabular-nums">{fmt(t.average)}</td><td className="text-right tabular-nums">{t.count}</td><td className="text-right tabular-nums">{fmt(t.min)}</td><td className="text-right tabular-nums">{fmt(t.max)}</td>
                    <td className="text-right"><HubButton variant="ghost" size="xs" onClick={() => onAddTotal(t.column)}>Add as a column</HubButton></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {analysis.formatting.length > 0 && (
          <section>
            <h4 className="mb-1 text-xs font-semibold">Formatting</h4>
            <p className="text-xs text-muted-foreground">{analysis.formatting.map((f) => f.label).join(" · ")} — set in the Marks panel of a table or matrix visual (Cell rules).</p>
          </section>
        )}
        {analysis.charts.length > 0 && (
          <section>
            <h4 className="mb-1 text-xs font-semibold">Charts</h4>
            <ul className="space-y-1 text-xs">
              {analysis.charts.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-2">
                  <span>{c.label}: {[c.dimension, ...c.measures].filter(Boolean).join(", ")}</span>
                  {onAddChart && <HubButton variant="outline" size="xs" onClick={() => onAddChart(c)}>Add to the dashboard</HubButton>}
                </li>
              ))}
            </ul>
          </section>
        )}
        {analysis.sparklines && <p className="text-xs text-muted-foreground">With several columns of numbers selected, a table or matrix visual can draw a small trend line for each row (Sparklines in its Marks panel).</p>}
      </DialogContent>
    </Dialog>
  );
}
