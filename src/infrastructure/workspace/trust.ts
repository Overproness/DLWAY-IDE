// Workspace trust, kept by Rust (src-tauri/src/domain/workspace/trust.rs; docs/mvs/decisions.md D-15). The page
// can ask and can stop trusting; only the person's click in Rust's own dialog grants trust.
import { ipc } from '../tauri/ipc';

export { parseUntrusted, trustAware, UNTRUSTED_EVENT } from '../tauri/untrusted';

export interface TrustChange {
    root: string;
    trusted: boolean;
}

export const trustStatus = (root: string) => ipc().invoke<boolean>('workspace_trust_status', { root });
/** Shows Rust's dialog; true when the person trusted the folder. */
export const requestTrust = (root: string) => ipc().invoke<boolean>('workspace_trust_request', { root });
export const revokeTrust = (root: string) => ipc().invoke<void>('workspace_trust_revoke', { root });
export const onTrustChanged = (handler: (change: TrustChange) => void) => ipc().listen<TrustChange>('workspace-trust-changed', (event) => handler(event.payload));
