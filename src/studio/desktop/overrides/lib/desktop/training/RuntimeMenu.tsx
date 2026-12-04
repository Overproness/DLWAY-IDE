// The Model Builder's "Train on" menu on the desktop (docs/native-port/02 A): the web's two choices, TF.js in the page
// and Keras on an attached Jupyter kernel, plus "PyTorch · this computer". ModelBuilder.tsx imports this in place of
// the web's RuntimeMenu (a build patch, scripts/vite-studio.mjs).
import { Check, ChevronDown } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Dot } from '@/components/studio/datahub/ui/hub';
import { cn } from '@/lib/utils';
import type { RemoteRuntimeStatus, RuntimeTarget } from '@/components/studio/builder/types';
import { hostIde } from '../../../../bridge';
import { useDesktopTraining, type DesktopEngine } from './engine';

const PILL = 'flex h-8 min-w-0 shrink items-center gap-2 rounded-[9px] border border-border bg-foreground/[0.03] px-2.5 text-left transition-colors hover:bg-foreground/[0.07]';

interface RuntimeMenuProps {
    target: RuntimeTarget;
    remoteAttached: boolean;
    remoteStatus: RemoteRuntimeStatus;
    onChange: (target: RuntimeTarget) => void;
    onConnect: () => void;
}

export function RuntimeMenu({ target, remoteAttached, remoteStatus, onChange, onConnect }: RuntimeMenuProps) {
    const { engine, readiness, choose } = useDesktopTraining();
    const shown: DesktopEngine = engine === 'pytorch' ? 'pytorch' : target === 'remote' ? 'remote' : 'browser';
    const pick = (next: DesktopEngine) => {
        choose(next);
        onChange(next === 'remote' ? 'remote' : 'browser');
    };
    const label = shown === 'pytorch' ? 'PyTorch' : shown === 'remote' ? 'Jupyter' : 'TF.js';
    const title = shown === 'pytorch' ? `Trains with PyTorch in the project's Python: ${readiness?.label ?? 'checking…'}` : shown === 'remote' ? `Trains on the attached Jupyter kernel: ${remoteStatus}` : 'Trains in this window, on TF.js';
    const tone = shown === 'pytorch' ? (readiness?.ready ? 'success' : 'warn') : shown === 'browser' ? 'success' : remoteStatus === 'ready' ? 'success' : remoteStatus === 'error' ? 'danger' : 'warn';
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`Training runtime: ${label}`} title={title} className={cn(PILL, 'shrink-0')}>
                    <Dot tone={tone} />
                    <span className="font-mono text-[11.5px] text-foreground/90">{label}</span>
                    <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[300px]">
                <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground">Train on</DropdownMenuLabel>
                <DropdownMenuItem disabled={readiness?.ready === false} onSelect={() => pick('pytorch')} className="items-start gap-2.5">
                    <Check aria-hidden className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-primary', shown !== 'pytorch' && 'invisible')} />
                    <span>
                        <span className="block text-[12.5px] font-medium">{readiness?.label ?? 'PyTorch · this computer'}</span>
                        <span className="block text-[11.5px] text-muted-foreground">{readiness ? (readiness.note ?? "In the project's Python. The run and its weights are saved in the project folder.") : 'Checking the project’s Python…'}</span>
                    </span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => pick('browser')} className="items-start gap-2.5">
                    <Check aria-hidden className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-primary', shown !== 'browser' && 'invisible')} />
                    <span>
                        <span className="block text-[12.5px] font-medium">Browser · TF.js</span>
                        <span className="block text-[11.5px] text-muted-foreground">Trains in this window, in a worker.</span>
                    </span>
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!remoteAttached} onSelect={() => pick('remote')} className="items-start gap-2.5">
                    <Check aria-hidden className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-primary', shown !== 'remote' && 'invisible')} />
                    <span>
                        <span className="block text-[12.5px] font-medium">Jupyter · Keras</span>
                        <span className="block text-[11.5px] text-muted-foreground">{remoteAttached ? `Keras on the attached kernel (needs TensorFlow there): ${remoteStatus}.` : 'No kernel is attached.'}</span>
                    </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {readiness && !readiness.ready && (
                    <DropdownMenuItem onSelect={() => hostIde()?.requestPython()} className="pl-[34px] text-[12.5px]">
                        Set up Python for PyTorch…
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={onConnect} className="pl-[34px] text-[12.5px]">
                    {remoteAttached ? 'Manage the Jupyter connection…' : 'Connect a Jupyter kernel…'}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
