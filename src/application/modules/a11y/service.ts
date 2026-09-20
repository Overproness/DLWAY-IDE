// Accessibility Checker pure helpers: rule metadata (WCAG success
// criterion/level/fix guidance for every rule_id the backend can emit),
// the axe-core runtime-audit JobSpec builder, CVD (color-vision-deficiency)
// simulation matrices for the Contrast tab's swatch preview, and the
// Finding → Monaco marker mapping used for in-editor squiggles.

import type { Finding, FindingSeverity } from '../../../domain/modules/findings';
import type { JobSpec } from '../../../domain/modules/jobs';

// --- rule metadata -------------------------------------------------------

export interface A11yRuleMeta {
    id: string;
    sc: string;
    level: 'A' | 'AA' | 'AAA';
    title: string;
    help: string;
    helpUrl: string;
}

const WCAG_BASE = 'https://www.w3.org/WAI/WCAG21/Understanding/';

export const A11Y_RULES: Record<string, A11yRuleMeta> = {
    'img-alt': {
        id: 'img-alt',
        sc: '1.1.1',
        level: 'A',
        title: 'Image has no alt text',
        help: 'Add an alt attribute describing the image, or mark it decorative with role="presentation" or aria-hidden="true".',
        helpUrl: `${WCAG_BASE}non-text-content.html`,
    },
    'label-control': {
        id: 'label-control',
        sc: '1.3.1',
        level: 'A',
        title: 'Form control has no associated label',
        help: 'Associate the control with a <label> (wrapping, or htmlFor/id), or add aria-label/aria-labelledby.',
        helpUrl: `${WCAG_BASE}info-and-relationships.html`,
    },
    'button-name': {
        id: 'button-name',
        sc: '4.1.2',
        level: 'A',
        title: 'Button or link has no accessible name',
        help: 'Add visible text, an aria-label, or an aria-labelledby reference.',
        helpUrl: `${WCAG_BASE}name-role-value.html`,
    },
    'heading-order': {
        id: 'heading-order',
        sc: '1.3.1',
        level: 'A',
        title: 'Heading levels skip a level',
        help: 'Use consecutive heading levels (h1, h2, h3, …) so the document outline stays intact for screen reader navigation.',
        helpUrl: `${WCAG_BASE}info-and-relationships.html`,
    },
    'tabindex-positive': {
        id: 'tabindex-positive',
        sc: '2.4.3',
        level: 'A',
        title: 'Positive tabindex disrupts natural tab order',
        help: 'Use tabindex="0" (or no tabindex) and restructure the DOM/component order instead of a positive value.',
        helpUrl: `${WCAG_BASE}focus-order.html`,
    },
    'color-contrast': {
        id: 'color-contrast',
        sc: '1.4.3',
        level: 'AA',
        title: 'Insufficient color contrast',
        help: 'Increase the contrast ratio between text and background to at least 4.5:1 (3:1 for large text) for AA, or 7:1 for AAA.',
        helpUrl: `${WCAG_BASE}contrast-minimum.html`,
    },
    'html-lang': {
        id: 'html-lang',
        sc: '3.1.1',
        level: 'A',
        title: 'Document has no lang attribute',
        help: 'Add lang="en" (or the appropriate language code) to the <html> element so assistive tech uses correct pronunciation.',
        helpUrl: `${WCAG_BASE}language-of-page.html`,
    },
    'aria-valid': {
        id: 'aria-valid',
        sc: '4.1.2',
        level: 'A',
        title: 'Invalid ARIA role or attribute',
        help: 'Fix the typo or remove it — unrecognized roles/aria-* attributes are ignored by assistive technology.',
        helpUrl: `${WCAG_BASE}name-role-value.html`,
    },
    'anchor-href': {
        id: 'anchor-href',
        sc: '4.1.2',
        level: 'A',
        title: 'Link used as a button has no href',
        help: 'A hrefless <a> is not keyboard-focusable by default — use a <button> instead, or add tabindex="0" and a keydown handler.',
        helpUrl: `${WCAG_BASE}name-role-value.html`,
    },
    'viewport-scalable': {
        id: 'viewport-scalable',
        sc: '1.4.4',
        level: 'AA',
        title: 'Viewport disables user scaling',
        help: 'Remove user-scalable=no so low-vision users can pinch-zoom to resize text.',
        helpUrl: `${WCAG_BASE}resize-text.html`,
    },
};

export function ruleMeta(ruleId: string): A11yRuleMeta | undefined {
    return A11Y_RULES[ruleId];
}

export interface A11yFindingExtra {
    wcag_sc?: string;
    level?: string;
    kind?: 'static' | 'runtime';
    help_url?: string;
    target?: string;
    contrast?: { fg: string; bg: string; ratio: number; required: number };
}

export function findingExtra(finding: Finding): A11yFindingExtra {
    try {
        return JSON.parse(finding.extra) as A11yFindingExtra;
    } catch {
        return {};
    }
}

export function isRuntimeFinding(finding: Finding): boolean {
    return findingExtra(finding).kind === 'runtime';
}

// --- axe-core runtime audit job ------------------------------------------

export interface AxeJobParams {
    url: string;
}

/** `npx --yes @axe-core/cli <url> --stdout` — avoids a browser-automation
 * dependency (v1 decision, see plan §1); output is parsed from the job's
 * accumulated stdout lines once it succeeds. */
export function buildAxeJobSpec(params: AxeJobParams): Omit<JobSpec, 'module_id'> {
    return {
        label: `axe-core: ${params.url}`,
        program: 'npx',
        args: ['--yes', '@axe-core/cli', params.url, '--stdout'],
    };
}

export function joinJobStdout(lines: Array<{ stream: 'out' | 'err'; text: string }>): string {
    return lines
        .filter((l) => l.stream === 'out')
        .map((l) => l.text)
        .join('\n');
}

// --- CVD (color vision deficiency) simulation -----------------------------
// Simplified Brettel/Viénot-derived linear approximations, applied directly
// to sRGB values for an informative "how might this look" swatch preview —
// not a diagnostic tool (see plan §3's "simulate deuteranopia" control).

export type CvdType = 'none' | 'protanopia' | 'deuteranopia' | 'tritanopia';

const CVD_MATRICES: Record<Exclude<CvdType, 'none'>, [number, number, number][]> = {
    protanopia: [
        [0.567, 0.433, 0],
        [0.558, 0.442, 0],
        [0, 0.242, 0.758],
    ],
    deuteranopia: [
        [0.625, 0.375, 0],
        [0.7, 0.3, 0],
        [0, 0.3, 0.7],
    ],
    tritanopia: [
        [0.95, 0.05, 0],
        [0, 0.433, 0.567],
        [0, 0.475, 0.525],
    ],
};

function clamp255(v: number): number {
    return Math.max(0, Math.min(255, Math.round(v)));
}

export function simulateCvd(rgb: [number, number, number], type: CvdType): [number, number, number] {
    if (type === 'none') return rgb;
    const m = CVD_MATRICES[type];
    const [r, g, b] = rgb;
    const apply = (row: [number, number, number]) => row[0] * r + row[1] * g + row[2] * b;
    return [clamp255(apply(m[0])), clamp255(apply(m[1])), clamp255(apply(m[2]))];
}

export function hexToRgb(hex: string): [number, number, number] {
    const clean = hex.replace('#', '');
    const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const num = parseInt(full, 16) || 0;
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(rgb: [number, number, number]): string {
    return '#' + rgb.map((v) => clamp255(v).toString(16).padStart(2, '0')).join('');
}

// --- Monaco marker mapping -------------------------------------------------

export interface A11yMarker {
    startLineNumber: number;
    endLineNumber: number;
    startColumn: number;
    endColumn: number;
    message: string;
    severity: number; // monaco.MarkerSeverity: Error=8, Warning=4, Info=2, Hint=1
    source: string;
    code: string;
}

const MONACO_SEVERITY: Record<FindingSeverity, number> = {
    critical: 8,
    high: 8,
    medium: 4,
    low: 2,
    info: 1,
};

/** Groups a findings list into Monaco marker arrays keyed by absolute file
 * path — the shape the "a11y:set-markers" editor event expects, so every
 * open model (including ones for files with zero findings, which get an
 * empty array to clear stale markers) can be updated in one pass. */
export function findingsToMarkersByFile(findings: Finding[]): Record<string, A11yMarker[]> {
    const byFile: Record<string, A11yMarker[]> = {};
    for (const f of findings) {
        if (!f.file || f.line == null) continue;
        const marker: A11yMarker = {
            startLineNumber: f.line,
            endLineNumber: f.line,
            startColumn: 1,
            endColumn: 1000,
            message: f.detail ? `${f.title} — ${f.detail}` : f.title,
            severity: MONACO_SEVERITY[f.severity] ?? 4,
            source: 'a11y',
            code: f.rule_id,
        };
        (byFile[f.file] ??= []).push(marker);
    }
    return byFile;
}
