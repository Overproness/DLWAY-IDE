import { beforeEach, describe, expect, it, vi } from 'vitest';

// Settings live in memory for these tests (node env, no Tauri backend).
vi.mock('../../../tauri_bridge', () => ({ invoke: vi.fn(async () => undefined) }));

import { _resetCacheForTests } from '../../../infrastructure/SettingsRepository';
import {
    getKeybindingLabel,
    getKeymapPreset,
    resetUserKeybinding,
    resolveKeybinding,
    setKeymapPreset,
    setUserKeybinding,
    shouldTerminalSkipShell,
    type FocusContext,
} from '../keybindingService';

const elsewhere: FocusContext = { editorFocus: false, terminalFocus: false, textInputFocus: false };
const chatBox: FocusContext = { editorFocus: false, terminalFocus: false, textInputFocus: true };
const editor: FocusContext = { editorFocus: true, terminalFocus: false, textInputFocus: false };
const terminal: FocusContext = { editorFocus: false, terminalFocus: true, textInputFocus: false };

function keydown(code: string, key: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) {
    return { type: 'keydown', code, key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods } as KeyboardEvent;
}

beforeEach(() => {
    _resetCacheForTests();
});

describe('resolveKeybinding', () => {
    it('runs workbench shortcuts while typing in a text box (the chat box used to block them)', () => {
        expect(resolveKeybinding('ctrl+b', chatBox)).toBe('workbench.action.toggleSidebarVisibility');
        expect(resolveKeybinding('ctrl+j', chatBox)).toBe('workbench.action.togglePanel');
        expect(resolveKeybinding('ctrl+w', chatBox)).toBe('workbench.action.closeActiveEditor');
    });

    it('leaves find / go to line to the code editor when it has focus', () => {
        expect(resolveKeybinding('ctrl+f', editor)).toBeNull();
        expect(resolveKeybinding('ctrl+g', editor)).toBeNull();
        expect(resolveKeybinding('ctrl+f', elsewhere)).toBe('actions.find');
    });

    it('leaves shell keys to the terminal but still takes workbench keys there', () => {
        expect(resolveKeybinding('ctrl+w', terminal)).toBeNull();
        expect(resolveKeybinding('ctrl+l', terminal)).toBeNull();
        expect(resolveKeybinding('ctrl+b', terminal)).toBe('workbench.action.toggleSidebarVisibility');
        expect(resolveKeybinding('ctrl+`', terminal)).toBe('workbench.action.terminal.toggleTerminal');
    });

    it('resolves two-step chords and Shift+symbol keys', () => {
        expect(resolveKeybinding('ctrl+k ctrl+o', elsewhere)).toBe('explorer.openFolder');
        expect(resolveKeybinding('ctrl+shift+`', elsewhere)).toBe('terminal.new');
    });

    it('keeps Alt+Z (word wrap) out of text boxes', () => {
        expect(resolveKeybinding('alt+z', elsewhere)).toBe('editor.action.wordWrap');
        expect(resolveKeybinding('alt+z', chatBox)).toBeNull();
    });
});

describe('shouldTerminalSkipShell', () => {
    it('lets workbench shortcuts out of the terminal', () => {
        expect(shouldTerminalSkipShell(keydown('KeyB', 'b', { ctrlKey: true }), false)).toBe(true);
        expect(shouldTerminalSkipShell(keydown('KeyP', 'P', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    });

    it('keeps shell control keys in the shell', () => {
        expect(shouldTerminalSkipShell(keydown('KeyL', 'l', { ctrlKey: true }), false)).toBe(false);
        expect(shouldTerminalSkipShell(keydown('KeyW', 'w', { ctrlKey: true }), false)).toBe(false);
        expect(shouldTerminalSkipShell(keydown('KeyR', 'r', { ctrlKey: true }), false)).toBe(false);
    });

    it('copies with Ctrl+C only when text is selected, and always pastes / finds in the terminal', () => {
        expect(shouldTerminalSkipShell(keydown('KeyC', 'c', { ctrlKey: true }), true)).toBe(true);
        expect(shouldTerminalSkipShell(keydown('KeyC', 'c', { ctrlKey: true }), false)).toBe(false);
        expect(shouldTerminalSkipShell(keydown('KeyV', 'v', { ctrlKey: true }), false)).toBe(true);
        expect(shouldTerminalSkipShell(keydown('KeyF', 'f', { ctrlKey: true }), false)).toBe(true);
    });
});

describe('user keybindings', () => {
    it('replace the default key and apply immediately', async () => {
        expect(await setUserKeybinding('workbench.action.togglePanel', 'Ctrl+Alt+J')).toBe(true);
        expect(resolveKeybinding('ctrl+alt+j', elsewhere)).toBe('workbench.action.togglePanel');
        expect(resolveKeybinding('ctrl+j', elsewhere)).toBeNull();
        expect(getKeybindingLabel('workbench.action.togglePanel')).toBe('Ctrl+Alt+J');

        await resetUserKeybinding('workbench.action.togglePanel');
        expect(resolveKeybinding('ctrl+j', elsewhere)).toBe('workbench.action.togglePanel');
    });

    it('unbind a command with an empty key and reject unreadable text', async () => {
        await setUserKeybinding('workbench.action.toggleSidebarVisibility', '');
        expect(resolveKeybinding('ctrl+b', elsewhere)).toBeNull();
        expect(await setUserKeybinding('workbench.action.toggleSidebarVisibility', 'hyper+b')).toBe(false);
    });
});

describe('keymaps', () => {
    const inChat: FocusContext = { editorFocus: false, terminalFocus: false, textInputFocus: true, chatFocus: true };

    it('default to VS Code’s keys', () => {
        expect(getKeymapPreset()).toBe('vscode');
        expect(resolveKeybinding('ctrl+alt+i', elsewhere)).toBe('agent.action.focusChat');
        expect(resolveKeybinding('ctrl+t', elsewhere)).toBe('workbench.action.showAllSymbols');
        expect(resolveKeybinding('ctrl+l', elsewhere)).toBeNull();
        expect(resolveKeybinding('ctrl+l', inChat)).toBe('agent.action.newSession');
        expect(resolveKeybinding('ctrl+k ctrl+t', elsewhere)).toBe('workbench.action.selectTheme');
        expect(getKeybindingLabel('agent.action.focusChat')).toBe('Ctrl+Alt+I');
    });

    it('switch to Cursor’s AI keys and back', async () => {
        await setKeymapPreset('cursor');
        expect(resolveKeybinding('ctrl+l', elsewhere)).toBe('agent.action.focusChat');
        expect(resolveKeybinding('ctrl+t', elsewhere)).toBe('agent.action.newSession');
        expect(resolveKeybinding('ctrl+shift+l', elsewhere)).toBe('agent.action.addSelectionToChat');
        expect(getKeybindingLabel('agent.action.focusChat')).toBe('Ctrl+L');
        // Shared VS Code keys stay
        expect(resolveKeybinding('ctrl+shift+p', elsewhere)).toBe('workbench.action.showCommands');

        await setKeymapPreset('vscode');
        expect(resolveKeybinding('ctrl+t', elsewhere)).toBe('workbench.action.showAllSymbols');
    });
});
