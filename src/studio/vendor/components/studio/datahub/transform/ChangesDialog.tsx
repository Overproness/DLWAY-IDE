// ChangesDialog.tsx
// Show changes: what has been done to the table, cell by cell for the cells edited by hand, with when, and a file of it.
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HubButton } from "../ui/hub";
import { changeLogCsv, type ChangeEntry } from "@/lib/dataHub/transform/changeLog";

export function ChangesDialog({ entries, onClose }: { entries: ChangeEntry[]; onClose: () => void }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([changeLogCsv(entries)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "changes.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl" data-testid="changes">
        <DialogHeader>
          <DialogTitle>Changes</DialogTitle>
          <DialogDescription>Every step of the recipe, in order; the cells edited by hand one by one.</DialogDescription>
        </DialogHeader>
        {entries.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing has been changed yet.</p>
        ) : (
          <ol className="max-h-80 space-y-1 overflow-auto text-xs">
            {entries.map((e, i) => (
              <li key={i} className={e.disabled ? "text-muted-foreground line-through" : ""}>
                <span className="mr-2 text-muted-foreground">{e.at ? new Date(e.at).toLocaleString() : "earlier"}</span>
                {e.text}
              </li>
            ))}
          </ol>
        )}
        <HubButton variant="outline" size="sm" disabled={entries.length === 0} onClick={save}>Save as CSV</HubButton>
      </DialogContent>
    </Dialog>
  );
}
