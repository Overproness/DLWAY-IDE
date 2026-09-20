import { describe, it, expect } from 'vitest';
import { buildRunJobSpec, outputDirFor, statusGlyph } from '../service';

describe('buildRunJobSpec', () => {
    it('builds typedoc argv via npx', () => {
        const spec = buildRunJobSpec('typedoc', '/repo');
        expect(spec.program).toBe('npx');
        expect(spec.args).toEqual(['--yes', 'typedoc']);
        expect(spec.cwd).toBe('/repo');
    });

    it('builds sphinx argv via python -m sphinx', () => {
        const spec = buildRunJobSpec('sphinx', '/repo');
        expect(spec.program).toBe('python');
        expect(spec.args).toEqual(['-m', 'sphinx', '-b', 'html', 'docs/sphinx', 'docs/sphinx/_build/html']);
    });

    it('builds rustdoc argv via cargo doc --no-deps', () => {
        const spec = buildRunJobSpec('rustdoc', '/repo');
        expect(spec.program).toBe('cargo');
        expect(spec.args).toEqual(['doc', '--no-deps']);
    });

    it('builds jsdoc argv via npx', () => {
        const spec = buildRunJobSpec('jsdoc', '/repo');
        expect(spec.program).toBe('npx');
        expect(spec.args).toContain('jsdoc');
    });

    it('every builder sets module_id to code-docs-generator', () => {
        for (const runner of ['typedoc', 'jsdoc', 'sphinx', 'rustdoc'] as const) {
            expect(buildRunJobSpec(runner, '/x').module_id).toBe('code-docs-generator');
        }
    });
});

describe('outputDirFor', () => {
    it('maps each runner to its conventional output dir', () => {
        expect(outputDirFor('typedoc')).toBe('docs/api');
        expect(outputDirFor('rustdoc')).toBe('target/doc');
        expect(outputDirFor('sphinx')).toBe('docs/sphinx/_build/html');
    });
});

describe('statusGlyph', () => {
    it('is "na" when not applicable regardless of other fields', () => {
        expect(statusGlyph('typedoc', { applicable: false, tool_available: true, config_path: 'x' })).toBe('na');
    });

    it('is "tool-missing" when the tool is not on PATH', () => {
        expect(statusGlyph('sphinx', { applicable: true, tool_available: false })).toBe('tool-missing');
    });

    it('is "needs-config" for sphinx without a detected conf.py', () => {
        expect(statusGlyph('sphinx', { applicable: true, tool_available: true, config_path: null })).toBe('needs-config');
    });

    it('rustdoc is "ready" with no config at all', () => {
        expect(statusGlyph('rustdoc', { applicable: true, tool_available: true, config_path: null })).toBe('ready');
    });

    it('is "ready" once a config is detected', () => {
        expect(statusGlyph('typedoc', { applicable: true, tool_available: true, config_path: 'typedoc.json' })).toBe('ready');
    });
});
