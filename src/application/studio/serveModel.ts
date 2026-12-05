// "Serve on This Computer" for an ONNX model (docs/native-port/10 step 2): the model answers on 127.0.0.1 through
// ONNX Runtime, to try it as an API before deploying it. A tab shows the address and how to call it.
import { open } from '@tauri-apps/plugin-dialog';
import { useStore } from '../../store';
import type { EditorTab } from '../../store/types';
import { serveModel, servedModels, stopServedModel, type ServedModel } from '../../infrastructure/infer/serveRepository';

function usage(served: ServedModel): string {
    return [
        `# ${served.model} on this computer`,
        '',
        `Answering at **${served.url}** (only this computer can reach it), on ${served.provider === 'directml' ? 'the graphics card (DirectML)' : 'the processor'}.`,
        `Inputs: ${served.inputs.join(', ') || '?'} · outputs: ${served.outputs.join(', ') || '?'}`,
        '',
        '## Try it',
        '',
        '```bash',
        `curl -s ${served.url}/predict -H "Content-Type: application/json" -d '{"inputs": [[5.1, 3.5, 1.4, 0.2]]}'`,
        '```',
        '',
        '```python',
        'import requests',
        `print(requests.post("${served.url}/predict", json={"inputs": [[5.1, 3.5, 1.4, 0.2]]}).json())`,
        '```',
        '',
        `One list of numbers per row, the model's features in order. \`GET ${served.url}/\` describes the model.`,
        'Stop it with "DLWAY: Stop Serving Models".',
        '',
    ].join('\n');
}

export async function serveOnThisComputer(path?: string): Promise<ServedModel | null> {
    const picked = path ?? (await open({ title: 'Serve an ONNX model on this computer', multiple: false, directory: false, filters: [{ name: 'ONNX model', extensions: ['onnx'] }] }));
    if (typeof picked !== 'string') return null;
    const served = await serveModel(picked);
    const id = `tab-serve-${served.id}`;
    const tab: EditorTab = { id, filename: `${served.model} (served).md`, path: `untitled:${served.model} served ${served.id.slice(0, 8)}.md`, content: usage(served), isModified: false, language: 'markdown' };
    useStore.setState((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
    return served;
}

export async function stopServing(): Promise<number> {
    const all = await servedModels();
    for (const s of all) await stopServedModel(s.id);
    return all.length;
}
