// The question PrepFlow asks when the project's Python lacks packages its generated code needs (prepflowRuntime.ts):
// install them into that environment, so flows run in Python (faster on large tables), or keep the browser. Shown under
// PrepFlow's header (a build patch in scripts/vite-studio.mjs), once per environment, and again when the person chooses
// "Jupyter · Python" while packages are still missing.
import { Loader2, PackagePlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    cancelPrepFlowInstall,
    clearPrepFlowInstallError,
    declineInstall,
    declinedInstall,
    installPrepFlowPackages,
    usePrepFlowPython,
} from './prepflowRuntime';

const box = 'mx-3 mt-2 flex flex-wrap items-center gap-2 rounded border border-studio-border bg-studio-panel px-2.5 py-1.5 text-xs';

export function PrepFlowInstallOffer({ chosen, keepBrowser }: { chosen: 'browser' | 'remote' | null; keepBrowser: () => void }) {
    const { check, installing } = usePrepFlowPython();
    if (installing && installing.error === null) {
        return (
            <div className={box} role="status">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={installing.line}>
                    {installing.line}
                </span>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={cancelPrepFlowInstall}>
                    Stop
                </Button>
            </div>
        );
    }
    if (installing?.error) {
        return (
            <div className={box} role="alert">
                <span className="min-w-0 flex-1 text-muted-foreground">
                    The packages were not installed, so PrepFlow keeps the browser. {installing.error.split('\n')[0]}
                </span>
                <Button size="sm" variant="ghost" className="h-6 w-6 p-0" title="Dismiss" onClick={clearPrepFlowInstallError}>
                    <X className="h-3.5 w-3.5" />
                </Button>
            </div>
        );
    }
    if (!check?.env || check.missing.length === 0 || chosen === 'browser') return null;
    if (chosen !== 'remote' && declinedInstall(check.env.python)) return null;
    const env = check.env;
    const list = check.missing.join(', ');
    return (
        <div className={box} role="region" aria-label="Install PrepFlow's Python packages">
            <PackagePlus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
                PrepFlow runs faster in Python, but <span className="font-medium" title={env.python}>{env.name}</span> lacks {list}.
                Install {check.missing.length === 1 ? 'it' : 'them'} there? pip may also update packages they depend on. Or keep the browser (slower on large tables).
            </span>
            <Button size="sm" className="h-6 px-2 text-xs" onClick={() => void installPrepFlowPackages()}>
                Install
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => {
                    declineInstall(env.python);
                    if (chosen === 'remote') keepBrowser();
                }}>
                Use the browser
            </Button>
        </div>
    );
}
