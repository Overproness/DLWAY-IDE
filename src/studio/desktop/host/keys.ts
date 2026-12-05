// Key presses inside the Studio frame do not reach the IDE window, so the IDE's global shortcuts are
// handed up to it.
import { hostIde } from '../bridge';

function belongsToIde(event: KeyboardEvent): boolean {
    if (event.key === 'F1') return true;
    const command = event.ctrlKey || event.metaKey;
    if (!command) return false;
    const key = event.key.toLowerCase();
    if (event.shiftKey) return ['p', 'e', 'f', 'g', 'x', 'd', 'm'].includes(key);
    return key === 'p' || key === '`' || key === 'j' || key === ',' || key === 'b';
}

export function installKeyForwarding(): () => void {
    const onKey = (event: KeyboardEvent) => {
        if (!belongsToIde(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const { key, code, ctrlKey, shiftKey, altKey, metaKey } = event;
        hostIde()?.forwardKey({ key, code, ctrlKey, shiftKey, altKey, metaKey, bubbles: true, cancelable: true });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
}
