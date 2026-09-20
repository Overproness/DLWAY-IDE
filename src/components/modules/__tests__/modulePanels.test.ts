import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODULE_PANELS } from '../modulePanels';

// pytorch-studio is a full workbench layout mode, not an overlay panel — it
// is intentionally handled outside the MODULE_PANELS registry (see
// moduleLauncher.ts). Every other catalog `component` entry must register
// a panel here or moduleLauncher throws by design when launched.
const SPECIAL_CASED_COMPONENTS = new Set(['pytorch-studio']);

function loadCatalog(): { modules: Array<{ id: string; kind: string }> } {
    const path = join(__dirname, '../../../../catalog/dlway-modules.json');
    return JSON.parse(readFileSync(path, 'utf8'));
}

describe('MODULE_PANELS registry', () => {
    it('keys equal their meta id', () => {
        for (const [key, meta] of Object.entries(MODULE_PANELS)) {
            expect(meta.id).toBe(key);
        }
    });

    it('every registered panel has a title and codicon', () => {
        for (const meta of Object.values(MODULE_PANELS)) {
            expect(meta.title.length).toBeGreaterThan(0);
            expect(meta.codicon.length).toBeGreaterThan(0);
        }
    });

    it('every catalog component (except special-cased ones) has a registry entry', () => {
        const catalog = loadCatalog();
        const missing = catalog.modules
            .filter((m) => m.kind === 'component' && !SPECIAL_CASED_COMPONENTS.has(m.id))
            .filter((m) => !MODULE_PANELS[m.id])
            .map((m) => m.id);
        expect(missing).toEqual([]);
    });
});
