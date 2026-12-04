// The web's Jupyter connection helpers, with the desktop's own server named "This computer" (docs/native-port/06).
import { connectionLabel as webConnectionLabel } from '../../../../../vendor/lib/runtime/jupyter/connection';
import type { JupyterConnectionConfig } from '../../../../../vendor/lib/runtime/jupyter/types';
import { localRuntime } from '../../../../platform/python/localJupyter';

export * from '../../../../../vendor/lib/runtime/jupyter/connection';

export function connectionLabel(config: JupyterConnectionConfig): string {
    const local = localRuntime();
    if (local && config.baseUrl.replace(/\/$/, '') === local.url.replace(/\/$/, '')) return `This computer · ${local.name}`;
    return webConnectionLabel(config);
}
