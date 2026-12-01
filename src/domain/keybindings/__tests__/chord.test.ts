import { describe, expect, it } from 'vitest';
import {
    chordFromEvent,
    evaluateWhen,
    formatKeybinding,
    normalizeKeybinding,
    type KeyEventLike,
} from '../chord';

function ev(partial: Partial<KeyEventLike> & { key: string; code: string }): KeyEventLike {
    return { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...partial };
}

describe('chordFromEvent', () => {
    it('reads letters case-insensitively, so Shift does not change the key', () => {
        expect(chordFromEvent(ev({ key: 'f', code: 'KeyF', ctrlKey: true }))).toBe('ctrl+f');
        expect(chordFromEvent(ev({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+t');
    });

    it('reads shifted digits and symbols from the physical key', () => {
        expect(chordFromEvent(ev({ key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+`');
        expect(chordFromEvent(ev({ key: '%', code: 'Digit5', ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+5');
        expect(chordFromEvent(ev({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+=');
        expect(chordFromEvent(ev({ key: '`', code: 'Backquote', ctrlKey: true }))).toBe('ctrl+`');
    });

    it('uses the layout letter, falling back to the physical key for non-Latin layouts', () => {
        // AZERTY: the key labelled A sits where QWERTY has Q.
        expect(chordFromEvent(ev({ key: 'a', code: 'KeyQ', ctrlKey: true }))).toBe('ctrl+a');
        // Russian layout: Ctrl+F types "а".
        expect(chordFromEvent(ev({ key: 'а', code: 'KeyF', ctrlKey: true }))).toBe('ctrl+f');
    });

    it('names function and navigation keys', () => {
        expect(chordFromEvent(ev({ key: 'F5', code: 'F5' }))).toBe('f5');
        expect(chordFromEvent(ev({ key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }))).toBe('alt+arrowleft');
        expect(chordFromEvent(ev({ key: 'z', code: 'KeyZ', altKey: true }))).toBe('alt+z');
    });

    it('ignores a modifier pressed on its own', () => {
        expect(chordFromEvent(ev({ key: 'Control', code: 'ControlLeft', ctrlKey: true }))).toBeNull();
        expect(chordFromEvent(ev({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }))).toBeNull();
    });

    it('orders modifiers canonically', () => {
        expect(chordFromEvent(ev({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true }))).toBe('ctrl+alt+b');
    });
});

describe('normalizeKeybinding', () => {
    it('expands mod to Ctrl, or Cmd on macOS', () => {
        expect(normalizeKeybinding('mod+shift+p', false)).toBe('ctrl+shift+p');
        expect(normalizeKeybinding('mod+shift+p', true)).toBe('shift+meta+p');
    });

    it('accepts display-style text and two-step chords', () => {
        expect(normalizeKeybinding('Ctrl+Shift+P', false)).toBe('ctrl+shift+p');
        expect(normalizeKeybinding('Shift+Ctrl+P', false)).toBe('ctrl+shift+p');
        expect(normalizeKeybinding('mod+k mod+o', false)).toBe('ctrl+k ctrl+o');
        expect(normalizeKeybinding('Cmd+,', false)).toBe('meta+,');
        expect(normalizeKeybinding('ctrl++', false)).toBe('ctrl+=');
    });

    it('matches what chordFromEvent produces for the same keys', () => {
        const pressed = chordFromEvent(ev({ key: '~', code: 'Backquote', ctrlKey: true, shiftKey: true }));
        expect(normalizeKeybinding('ctrl+shift+`', false)).toBe(pressed);
    });

    it('rejects unknown modifiers and empty text', () => {
        expect(normalizeKeybinding('hyper+x', false)).toBeNull();
        expect(normalizeKeybinding('   ', false)).toBeNull();
        expect(normalizeKeybinding('a b c', false)).toBeNull();
    });
});

describe('formatKeybinding', () => {
    it('renders labels for menus and the palette', () => {
        expect(formatKeybinding('ctrl+shift+p', false)).toBe('Ctrl+Shift+P');
        expect(formatKeybinding('ctrl+k ctrl+o', false)).toBe('Ctrl+K Ctrl+O');
        expect(formatKeybinding('ctrl+`', false)).toBe('Ctrl+`');
        expect(formatKeybinding('alt+arrowleft', false)).toBe('Alt+Left');
        expect(formatKeybinding('shift+meta+p', true)).toBe('Shift+Cmd+P');
    });
});

describe('evaluateWhen', () => {
    const ctx = { editorFocus: false, terminalFocus: true, textInputFocus: false };

    it('treats a missing clause as always', () => {
        expect(evaluateWhen(undefined, ctx)).toBe(true);
    });

    it('supports negation and &&', () => {
        expect(evaluateWhen('!terminalFocus', ctx)).toBe(false);
        expect(evaluateWhen('!editorFocus && terminalFocus', ctx)).toBe(true);
        expect(evaluateWhen('!editorFocus && !terminalFocus', ctx)).toBe(false);
    });

    it('treats unknown names as false', () => {
        expect(evaluateWhen('somethingElse', ctx)).toBe(false);
        expect(evaluateWhen('!somethingElse', ctx)).toBe(true);
    });
});
