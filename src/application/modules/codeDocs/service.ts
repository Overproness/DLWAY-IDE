// Pure JobSpec builders for each code-docs runner — kept separate from the
// panel so the exact argv per runner is snapshot-testable. The job runner
// (Phase 0 §4.4) resolves the program via `which` and enforces the
// allowlist; these builders only ever say "npx"/"cargo"/"python", never a
// shell string.

import type { JobSpec } from '../../../domain/modules/jobs';
import type { RunnerId } from '../../../domain/modules/codeDocs';

const MODULE_ID = 'code-docs-generator';

export function buildRunJobSpec(runner: RunnerId, root: string): JobSpec {
    switch (runner) {
        case 'typedoc':
            return { module_id: MODULE_ID, label: 'TypeDoc', program: 'npx', args: ['--yes', 'typedoc'], cwd: root };
        case 'jsdoc':
            return { module_id: MODULE_ID, label: 'JSDoc', program: 'npx', args: ['--yes', 'jsdoc', '-c', 'jsdoc.json'], cwd: root };
        case 'sphinx':
            return {
                module_id: MODULE_ID,
                label: 'Sphinx',
                program: 'python',
                args: ['-m', 'sphinx', '-b', 'html', 'docs/sphinx', 'docs/sphinx/_build/html'],
                cwd: root,
            };
        case 'rustdoc':
            return { module_id: MODULE_ID, label: 'rustdoc', program: 'cargo', args: ['doc', '--no-deps'], cwd: root };
        default:
            throw new Error(`unknown runner '${runner}'`);
    }
}

export function outputDirFor(runner: RunnerId): string {
    switch (runner) {
        case 'typedoc':
            return 'docs/api';
        case 'jsdoc':
            return 'docs/jsdoc';
        case 'sphinx':
            return 'docs/sphinx/_build/html';
        case 'rustdoc':
            return 'target/doc';
        default:
            return '';
    }
}

export type RunnerGlyph = 'ready' | 'needs-config' | 'tool-missing' | 'na';

/** rustdoc runs with zero config; every other runner needs a scaffolded config file to produce useful output. */
export function statusGlyph(
    runnerId: string,
    status: { applicable: boolean; tool_available: boolean; config_path?: string | null },
): RunnerGlyph {
    if (!status.applicable) return 'na';
    if (!status.tool_available) return 'tool-missing';
    const needsConfig = runnerId !== 'rustdoc' && !status.config_path;
    return needsConfig ? 'needs-config' : 'ready';
}
