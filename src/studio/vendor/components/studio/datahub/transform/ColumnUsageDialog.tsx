// ColumnUsageDialog.tsx
// Where a column is used: the visuals of the dashboard that draw it, the measures and calculated fields built on it, and the people to ask before changing it.
import { useMemo } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadDashboardDocument } from "@/lib/dashboard-store";
import { governanceOf } from "@/lib/governance/assets";
import { DASHBOARD_ASSET_ID } from "@/lib/dashboard-store";
import { usageOfColumn } from "@/lib/governance/usage";
import { measuresAsFields } from "@/lib/formula/datasetMeasures";
import type { DatasetMeasure } from "@/lib/dataHub/model/types";

export function ColumnUsageDialog({ projectId, datasetId, datasetName, headers, measures, column, onClose }: { projectId: string; datasetId: string; datasetName: string; headers: string[]; measures?: DatasetMeasure[]; column: string; onClose: () => void }) {
  const usage = useMemo(() => {
    const doc = loadDashboardDocument(projectId);
    const owner = governanceOf(datasetId, projectId).owner;
    return usageOfColumn({ dataset: datasetId, column }, {
      pages: doc?.pages ?? [],
      calculatedFields: [...(doc?.calculatedFields ?? []), ...measuresAsFields(datasetId, measures)],
      datasets: [{ id: datasetId, name: datasetName, headers, owner }],
      dashboardOwner: governanceOf(DASHBOARD_ASSET_ID, projectId).owner,
    });
  }, [projectId, datasetId, datasetName, headers, measures, column]);
  const nothing = usage.visuals.length === 0 && usage.measures.length === 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" data-testid="column-usage">
        <DialogHeader>
          <DialogTitle>Where “{column}” is used</DialogTitle>
          <DialogDescription>In the dashboard and the measures of {datasetName}.</DialogDescription>
        </DialogHeader>
        {nothing ? (
          <p className="text-xs text-muted-foreground">Nothing reads this column: no visual draws it and no measure uses it. It can be removed without changing a number anywhere.</p>
        ) : (
          <div className="space-y-3 text-xs">
            {usage.visuals.length > 0 && (
              <section>
                <h4 className="mb-1 font-semibold">Visuals ({usage.visuals.length})</h4>
                <ul className="space-y-0.5">{usage.visuals.map((v) => <li key={v.widget}>{v.title} <span className="text-muted-foreground">({v.chartType}, page {v.page})</span></li>)}</ul>
              </section>
            )}
            {usage.measures.length > 0 && (
              <section>
                <h4 className="mb-1 font-semibold">Measures and calculated fields ({usage.measures.length})</h4>
                <ul className="space-y-0.5">{usage.measures.map((m) => <li key={m}>{m}</li>)}</ul>
              </section>
            )}
            {usage.owners.length > 0 && <p>Ask before changing it: {usage.owners.join(", ")}.</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
