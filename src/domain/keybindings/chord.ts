/**
 * Keyboard chords: turning a keydown event into a canonical string, parsing the
 * strings people write ("Ctrl+Shift+P", "mod+k mod+o"), and formatting them for
 * display.
 *
 * Canonical form: lower-case modifiers in the fixed order ctrl, shift, alt, meta,
 * then the key, joined by "+". A two-step chord is two of those separated by a
 * space: "ctrl+k ctrl+o".
 *
 * Pure (no DOM), so it runs under vitest's node environment.
 */

/** The fields of a KeyboardEvent the chord helpers read. */
export interface KeyEventLike {
    key: string;
    code: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
}

const MODIFIER_ORDER = ['ctrl', 'shift', 'alt', 'meta'] as const;

/** Keys that never form a chord on their own. */
const IGNORED_KEYS = new Set([
    'Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS', 'Hyper', 'Super',
    'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Dead', 'Process', 'Unidentified',
]);

/**
 * Punctuation keys are read from the physical key (`code`): with Shift held,
 * `key` changes ("`" becomes "~", "5" becomes "%"), which broke every
 * Ctrl+Shift+<symbol> shortcut that compared `key`.
 */
const CODE_TO_KEY: Record<string, string> = {
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Space: 'space',
    NumpadAdd: '=',
    NumpadSubtract: '-',
    NumpadEnter: 'enter',
};

const MODIFIER_ALIASES: Record<string, (typeof MODIFIER_ORDER)[number] | 'mod'> = {
    ctrl: 'ctrl',
    control: 'ctrl',
    shift: 'shift',
    alt: 'alt',
    option: 'alt',
    opt: 'alt',
    meta: 'meta',
    cmd: 'meta',
    command: 'meta',
    win: 'meta',
    super: 'meta',
    mod: 'mod',
};

const KEY_ALIASES: Record<string, string> = {
    esc: 'escape',
    left: 'arrowleft',
    right: 'arrowright',
    up: 'arrowup',
    down: 'arrowdown',
    del: 'delete',
    ins: 'insert',
    return: 'enter',
    backtick: '`',
    plus: '=',
    ' ': 'space',
};

/** The key part of a chord, or null for a modifier-only or unidentifiable press. */
export function keyFromEvent(e: KeyEventLike): string | null {
    if (IGNORED_KEYS.has(e.key)) return null;
    const code = e.code || '';

    if (/^Key[A-Z]$/.test(code)) {
        // Prefer the layout's letter so AZERTY/Dvorak users get the letter printed on
        // the key; fall back to the physical key when the layout gives a non-Latin one.
        const letter = e.key.length === 1 ? e.key.toLowerCase() : '';
        return /^[a-z]$/.test(letter) ? letter : code.slice(3).toLowerCase();
    }
    if (/^Digit\d$/.test(code)) return code.slice(5);
    if (/^Numpad\d$/.test(code)) return code.slice(6);
    if (code in CODE_TO_KEY) return CODE_TO_KEY[code];
    if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();

    const key = e.key || code;
    if (!key) return null;
    const lower = key.toLowerCase();
    return KEY_ALIASES[lower] ?? lower;
}

/** Canonical chord for a keydown, e.g. "ctrl+shift+p"; null for a bare modifier press. */
export function chordFromEvent(e: KeyEventLike): string | null {
    const key = keyFromEvent(e);
    if (!key) return null;
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('ctrl');
    if (e.shiftKey) parts.push('shift');
    if (e.altKey) parts.push('alt');
    if (e.metaKey) parts.push('meta');
    parts.push(key);
    return parts.join('+');
}

function normalizeChord(part: string, isMac: boolean): string | null {
    let text = part.trim().toLowerCase();
    if (!text) return null;
    // "ctrl++" binds the plus key itself.
    let key: string | null = null;
    if (text.endsWith('++')) {
        key = '=';
        text = text.slice(0, -2);
    }
    const pieces = text.split('+').filter(Boolean);
    if (key === null) key = pieces.pop() ?? null;
    if (!key) return null;
    key = KEY_ALIASES[key] ?? key;

    const modifiers = new Set<string>();
    for (const piece of pieces) {
        const alias = MODIFIER_ALIASES[piece];
        if (!alias) return null;
        modifiers.add(alias === 'mod' ? (isMac ? 'meta' : 'ctrl') : alias);
    }
    return [...MODIFIER_ORDER.filter((m) => modifiers.has(m)), key].join('+');
}

/**
 * Canonical form of a written keybinding: "Ctrl+Shift+P" → "ctrl+shift+p",
 * "mod+k mod+o" → "ctrl+k ctrl+o" (or "meta+k meta+o" on macOS).
 * Returns null when the text is empty or names an unknown modifier.
 */
export function normalizeKeybinding(text: string, isMac: boolean): string | null {
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0 || parts.length > 2) return null;
    const chords: string[] = [];
    for (const part of parts) {
        const chord = normalizeChord(part, isMac);
        if (!chord) return null;
        chords.push(chord);
    }
    return chords.join(' ');
}

const KEY_LABELS: Record<string, string> = {
    arrowleft: 'Left',
    arrowright: 'Right',
    arrowup: 'Up',
    arrowdown: 'Down',
    escape: 'Esc',
    space: 'Space',
    enter: 'Enter',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    insert: 'Insert',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
};

function formatChord(chord: string, isMac: boolean): string {
    const pieces = chord.split('+');
    // A trailing empty piece means the key was "+" (written "ctrl++").
    const key = pieces.pop() || '+';
    const labels = pieces.map((m) => {
        if (m === 'ctrl') return 'Ctrl';
        if (m === 'shift') return 'Shift';
        if (m === 'alt') return isMac ? 'Option' : 'Alt';
        if (m === 'meta') return isMac ? 'Cmd' : 'Win';
        return m;
    });
    const keyLabel = KEY_LABELS[key] ?? (/^f\d{1,2}$/.test(key) ? key.toUpperCase() : key.length === 1 ? key.toUpperCase() : key);
    return [...labels, keyLabel].join('+');
}

/** Display label for a canonical keybinding: "ctrl+k ctrl+o" → "Ctrl+K Ctrl+O". */
export function formatKeybinding(canonical: string, isMac: boolean): string {
    return canonical.split(' ').map((chord) => formatChord(chord, isMac)).join(' ');
}

/** Whether a `when` clause holds. Supports `name`, `!name` and `&&`; unknown names are false. */
export function evaluateWhen(when: string | undefined, context: Record<string, boolean>): boolean {
    if (!when || !when.trim()) return true;
    return when.split('&&').every((term) => {
        const t = term.trim();
        if (!t) return true;
        const negated = t.startsWith('!');
        const name = (negated ? t.slice(1) : t).trim();
        const value = Boolean(context[name]);
        return negated ? !value : value;
    });
}
