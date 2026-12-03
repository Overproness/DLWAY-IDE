// governance/ViewAsSelect.tsx
// "Looking as": the owner sees everything; choosing a role shows the data the way that role sees it, with its masks. Only shown where a table has masking rules.
import { Eye } from "lucide-react";
import { OTHERS_ROLE } from "@/lib/governance/viewAs";
import { rolesOf } from "@/lib/governance/masking";
import { useViewAs } from "./useViewAs";

export function ViewAsSelect({ assetIds }: { assetIds: readonly string[] }) {
  const { role, rules, choose, hasMasks } = useViewAs(assetIds);
  if (!hasMasks) return null;
  const roles = [...new Set([...Object.values(rules).flatMap(rolesOf), OTHERS_ROLE])];
  return (
    <label className="inline-flex items-center gap-1 text-xs text-muted-foreground" title="Show the data the way this role sees it">
      <Eye className="h-3 w-3" />
      <select className="h-8 rounded-md border border-border bg-background px-1.5 text-xs" aria-label="Looking as" value={role ?? ""} onChange={(e) => choose(e.target.value || null)}>
        <option value="">Owner (everything)</option>
        {roles.map((r) => <option key={r}>{r}</option>)}
      </select>
    </label>
  );
}
