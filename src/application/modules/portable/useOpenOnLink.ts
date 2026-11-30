// A dlway:// link (from the web Studio's "Open in Desktop") opens the Portable Projects panel, whatever the IDE was showing, including when the link is what started the app.
// The panel takes the link itself; this only makes sure the panel is the thing on screen.

import { useEffect } from 'react';
import { invoke, listen } from '../../../tauri_bridge';
import { useStore } from '../../../store';

export const PORTABLE_PANEL_ID = 'portable-projects';

export function useOpenOnPortableLink(): void {
    const setActiveModulePanel = useStore((s) => s.setActiveModulePanel);
    useEffect(() => {
        let off = () => {};
        let alive = true;
        void invoke<boolean>('portable_peek_link').then((waiting) => {
            if (alive && waiting) setActiveModulePanel(PORTABLE_PANEL_ID);
        });
        void listen('portable-link', () => setActiveModulePanel(PORTABLE_PANEL_ID)).then((stop) => {
            if (alive) off = stop;
            else stop();
        });
        return () => {
            alive = false;
            off();
        };
    }, [setActiveModulePanel]);
}
