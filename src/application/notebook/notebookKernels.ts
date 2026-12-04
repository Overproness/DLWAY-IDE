// One kernel per open notebook, kept while its tab is open (the editor itself is unmounted when another tab is
// shown) and shut down when the tab closes (docs/native-port/15 item 5).
import { useStore } from '../../store';
import { NotebookKernel } from './kernelSession';

const kernels = new Map<string, NotebookKernel>();
let watching = false;

function watchTabs(): void {
    if (watching) return;
    watching = true;
    useStore.subscribe((state, previous) => {
        if (state.tabs === previous.tabs) return;
        const open = new Set(state.tabs.map((t) => t.path));
        for (const [path, kernel] of kernels) {
            if (!open.has(path)) {
                kernels.delete(path);
                void kernel.shutdown();
            }
        }
    });
}

export function kernelFor(path: string, root: string): NotebookKernel {
    watchTabs();
    let kernel = kernels.get(path);
    if (!kernel) {
        kernel = new NotebookKernel(root);
        kernels.set(path, kernel);
    }
    return kernel;
}

export function existingKernel(path: string): NotebookKernel | undefined {
    return kernels.get(path);
}
