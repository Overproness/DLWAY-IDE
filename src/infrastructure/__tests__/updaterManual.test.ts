import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));

import { manualUpdateReason } from '../updater/updaterRepository';

const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15';

describe('manualUpdateReason', () => {
    it('lets the .deb, .rpm and AppImage update themselves', () => {
        for (const kind of ['deb', 'rpm', 'appimage']) expect(manualUpdateReason(kind, '0.2.5', LINUX)).toBe('');
    });

    it('sends a copy installed some other way on Linux (the Arch package) to its package manager', () => {
        const reason = manualUpdateReason('unknown', '0.2.5', LINUX);
        expect(reason).toContain('sudo pacman -U dlway-0.2.5-1-x86_64.pkg.tar.zst');
        expect(reason).toContain('/releases/tag/v0.2.5');
    });

    it('leaves Windows and macOS alone', () => {
        expect(manualUpdateReason('nsis', '0.2.5', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('');
        expect(manualUpdateReason('unknown', '0.2.5', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('');
    });
});
