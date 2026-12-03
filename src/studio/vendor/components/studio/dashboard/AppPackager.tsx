// dashboard/AppPackager.tsx
// The toolbar button that packages the dashboard as an app: the audiences (Executive, Regional, Analyst), the pages each one gets and the role each is shown as. The definition is kept with the project in this browser.
import { useEffect, useState } from "react";
import { PackageOpen, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToolButton } from "./toolbar/ToolButton";
import { getActiveProjectId } from "@/lib/project-store";
import { kvRead, kvWrite } from "@/lib/governance/kv";
import type { AppAudience } from "@/lib/export/appBundle";

interface AppPackagerProps {
  pages: { id: string; name: string; hidden?: boolean }[];
  /** The roles a masking rule names, to show an audience as one of them. */
  roles: string[];
  busy: boolean;
  /** Packages the app: the pages each audience wants are photographed (as its role) and written as files. */
  onBuild: (audiences: AppAudience[]) => void;
}

const keyOf = (projectId: string | null): string => `appAudiences:${projectId ?? "none"}`;

export function AppPackager({ pages, roles, busy, onBuild }: AppPackagerProps) {
  const [audiences, setAudiences] = useState<AppAudience[]>([]);
  const [name, setName] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    void kvRead<AppAudience[]>(keyOf(getActiveProjectId()), []).then((saved) => { if (live) { setAudiences(saved); setLoaded(true); } });
    return () => { live = false; };
  }, []);
  const change = (next: AppAudience[]) => {
    setAudiences(next);
    if (loaded) void kvWrite(keyOf(getActiveProjectId()), next).catch(() => {});
  };
  const patch = (id: string, p: Partial<AppAudience>) => change(audiences.map((a) => (a.id === id ? { ...a, ...p } : a)));
  const shown = pages.filter((p) => !p.hidden);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolButton icon={PackageOpen} label="App" hint="Package the dashboard as an app with a folder of pages for each audience" />
      </PopoverTrigger>
      <PopoverContent className="w-[26rem] max-h-[70vh] overflow-auto p-3" align="end">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Audiences</div>
        <p className="mb-2 text-[11px] text-muted-foreground">Each audience gets a folder of web pages with only the pages chosen for it. The pages are pictures of the dashboard as it is now, so refresh the data first.</p>
        <ul className="space-y-2">
          {audiences.map((a) => (
            <li key={a.id} className="rounded border border-border/60 p-2">
              <div className="flex items-center gap-1.5">
                <Input className="h-7 text-xs" aria-label="Audience name" value={a.name} onChange={(e) => patch(a.id, { name: e.target.value })} />
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove ${a.name}`} onClick={() => change(audiences.filter((x) => x.id !== a.id))}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5">
                {shown.map((p) => (
                  <label key={p.id} className="flex items-center gap-1.5 text-[11px]">
                    <input type="checkbox" checked={a.pageIds.includes(p.id)} onChange={(e) => patch(a.id, { pageIds: e.target.checked ? [...a.pageIds, p.id] : a.pageIds.filter((x) => x !== p.id) })} /> {p.name}
                  </label>
                ))}
              </div>
              {roles.length > 0 && (
                <select className="mt-1.5 h-7 w-full rounded border border-studio-border bg-studio-bg px-1 text-xs" aria-label={`Show ${a.name} as`} value={a.role ?? ""} onChange={(e) => patch(a.id, { role: e.target.value || undefined })}>
                  <option value="">Shown as the author sees it</option>
                  {roles.map((r) => <option key={r} value={r}>Shown as {r}</option>)}
                </select>
              )}
            </li>
          ))}
        </ul>
        <form
          className="mt-2 flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = name.trim();
            if (!trimmed) return;
            change([...audiences, { id: crypto.randomUUID(), name: trimmed, pageIds: shown.map((p) => p.id) }]);
            setName("");
          }}
        >
          <Input className="h-7 text-xs" placeholder="New audience (Executive, Regional…)" aria-label="New audience" value={name} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" size="sm" variant="outline" className="h-7 gap-1"><Plus className="h-3 w-3" /> Add</Button>
        </form>
        <Button className="mt-3 w-full" size="sm" disabled={busy || audiences.length === 0 || audiences.every((a) => a.pageIds.length === 0)} onClick={() => onBuild(audiences)}>
          {busy ? "Packaging…" : "Build the app (.zip)"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
