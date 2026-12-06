// Whether the open folder is trusted, for the IDE's screens (docs/mvs/decisions.md D-15). Rust keeps the answer
// and enforces it; this follows it and asks for it.
import { useCallback, useEffect, useState } from 'react';
import { onTrustChanged, requestTrust, revokeTrust, trustStatus, UNTRUSTED_EVENT } from '../../infrastructure/workspace/trust';

const LEGACY_PREFIX = 'workspace.trusted:';

/** Older builds kept "trusted" in the page's storage, where nothing enforced it. Those answers are not carried over. */
function dropLegacyAnswers(): void {
    try {
        for (const key of Object.keys(localStorage)) if (key.startsWith(LEGACY_PREFIX)) localStorage.removeItem(key);
    } catch {
        // Storage unavailable: nothing to clean.
    }
}

export interface WorkspaceTrust {
    /** null while unknown (no folder, or not asked yet). */
    trusted: boolean | null;
    /** Counts refusals of the folder's code since it opened, so a dismissed banner can come back. */
    refusals: number;
    request(): Promise<boolean>;
    revoke(): Promise<void>;
}

export function useWorkspaceTrust(root: string | null): WorkspaceTrust {
    const [trusted, setTrusted] = useState<boolean | null>(null);
    const [refusals, setRefusals] = useState(0);

    useEffect(() => {
        dropLegacyAnswers();
        setRefusals(0);
        if (!root) {
            setTrusted(null);
            return;
        }
        let live = true;
        const refresh = () =>
            trustStatus(root)
                .then((value) => live && setTrusted(value))
                .catch(() => live && setTrusted(null));
        void refresh();
        const unlisten = onTrustChanged(() => void refresh());
        const refused = () => live && setRefusals((n) => n + 1);
        window.addEventListener(UNTRUSTED_EVENT, refused);
        return () => {
            live = false;
            window.removeEventListener(UNTRUSTED_EVENT, refused);
            void unlisten.then((stop) => stop()).catch(() => {});
        };
    }, [root]);

    const request = useCallback(async () => {
        if (!root) return false;
        const yes = await requestTrust(root);
        if (yes) setTrusted(true);
        return yes;
    }, [root]);

    const revoke = useCallback(async () => {
        if (!root) return;
        await revokeTrust(root);
        setTrusted(false);
    }, [root]);

    return { trusted, refusals, request, revoke };
}
