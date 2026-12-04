/**
 * The IDE's keyboard shortcuts: one table, one window keydown listener.
 *
 * Shortcuts work wherever focus is (code editor, terminal, chat box, sidebar),
 * as in VS Code. Three rules decide who gets a key:
 *  - The code editor (Monaco) handles its own keys first (Ctrl+F, Ctrl+L, Ctrl+K…)
 *    and stops them, so a binding here only sees keys Monaco left alone.
 *  - Anything that already called preventDefault() has handled the key.
 *  - The terminal hands a key to the shell unless a binding here claims it while
 *    the terminal has focus (see `shouldTerminalSkipShell`).
 *
 * Unbound keys that WebView2 would act on (Ctrl+F find bar, Ctrl+P print, Ctrl+R
 * and F5 reload, Alt+Left back) are swallowed so the browser never acts on them.
 *
 * Two keymaps: VS Code's (default) and Cursor's AI keys (Ctrl+K inline edit,
 * Ctrl+L chat, Ctrl+T new chat), chosen in onboarding or Settings → Keyboard
 * Shortcuts and stored as `keybindings.preset`. People also rebind single
 * commands; those are stored as `keybindings.user` ({ [commandId]: key }, "" = unbound).
 */
import {
    chordFromEvent,
    evaluateWhen,
    formatKeybinding,
    normalizeKeybinding,
} from '../../domain/keybindings/chord';
import * as settings from '../../infrastructure/SettingsRepository';

export interface KeybindingRule {
    /** Written form, e.g. "mod+shift+p" or "mod+k mod+o". `mod` is Ctrl, or Cmd on macOS. */
    key: string;
    command: string;
    /**
     * When the binding applies: `editorFocus`, `terminalFocus`, `textInputFocus`
     * and `chatFocus` joined with `&&`, each optionally negated. Without `!terminalFocus` the
     * binding also takes the key away from the shell in the terminal.
     */
    when?: string;
}

export interface FocusContext {
    editorFocus: boolean;
    terminalFocus: boolean;
    textInputFocus: boolean;
    /** Focus is somewhere in the chat panel. */
    chatFocus?: boolean;
}

export type KeymapPreset = 'vscode' | 'cursor';

export const KEYMAP_PRESETS: readonly { id: KeymapPreset; label: string; description: string }[] = [
    {
        id: 'vscode',
        label: 'VS Code',
        description: 'VS Code’s keys: Ctrl+I inline edit, Ctrl+Alt+I chat, Ctrl+K chords (Ctrl+K Ctrl+C comment…), Ctrl+T go to symbol.',
    },
    {
        id: 'cursor',
        label: 'Cursor',
        description: 'Cursor’s AI keys: Ctrl+K inline edit, Ctrl+L chat with the selection, Ctrl+I composer, Ctrl+T new chat.',
    },
];

/** Keys the shell needs (Ctrl+W delete word, Ctrl+L clear, Ctrl+K kill line…) stay with it. */
const NOT_TERMINAL = '!terminalFocus';
/** Keys the code editor already handles itself. */
const NOT_EDITOR_OR_TERMINAL = '!editorFocus && !terminalFocus';

/** Keys both keymaps share (VS Code's). */
const COMMON_KEYBINDINGS: readonly KeybindingRule[] = [
    // Command palette / quick open
    { key: 'mod+shift+p', command: 'workbench.action.showCommands' },
    { key: 'f1', command: 'workbench.action.showCommands' },
    { key: 'mod+p', command: 'workbench.action.quickOpen' },

    // Layout
    { key: 'mod+b', command: 'workbench.action.toggleSidebarVisibility' },
    { key: 'mod+alt+b', command: 'workbench.action.toggleChat' },
    { key: 'mod+j', command: 'workbench.action.togglePanel' },
    { key: 'ctrl+`', command: 'workbench.action.terminal.toggleTerminal' },
    { key: 'ctrl+shift+`', command: 'terminal.new' },
    { key: 'mod+k z', command: 'workbench.action.toggleZenMode', when: NOT_TERMINAL },
    { key: 'mod+shift+m', command: 'workbench.actions.view.problems' },
    { key: 'mod+shift+u', command: 'workbench.action.output.toggleOutput' },
    { key: 'mod+shift+y', command: 'workbench.debug.action.toggleRepl' },

    // Views
    { key: 'mod+shift+e', command: 'workbench.view.explorer' },
    { key: 'mod+shift+f', command: 'workbench.action.findInFiles' },
    { key: 'mod+shift+h', command: 'workbench.action.replaceInFiles' },
    { key: 'mod+shift+g', command: 'workbench.view.scm' },
    { key: 'mod+shift+d', command: 'workbench.view.debug' },
    { key: 'f5', command: 'workbench.action.debug.start', when: NOT_TERMINAL },
    { key: 'mod+f5', command: 'workbench.action.debug.run', when: NOT_TERMINAL },
    { key: 'mod+shift+x', command: 'workbench.view.extensions' },
    { key: 'mod+shift+j', command: 'workbench.view.jsonVisualizer' },
    { key: 'mod+,', command: 'workbench.action.openSettings' },
    { key: 'mod+k mod+s', command: 'workbench.action.openGlobalKeybindings', when: NOT_TERMINAL },
    { key: 'mod+k mod+t', command: 'workbench.action.selectTheme', when: NOT_TERMINAL },

    // Files and editors
    { key: 'mod+n', command: 'explorer.newFile', when: NOT_TERMINAL },
    { key: 'mod+k mod+o', command: 'explorer.openFolder', when: NOT_TERMINAL },
    { key: 'mod+s', command: 'workbench.action.files.save', when: NOT_TERMINAL },
    { key: 'mod+shift+s', command: 'workbench.action.files.saveAs', when: NOT_TERMINAL },
    { key: 'mod+k s', command: 'workbench.action.files.saveAll', when: NOT_TERMINAL },
    { key: 'mod+w', command: 'workbench.action.closeActiveEditor', when: NOT_TERMINAL },
    { key: 'mod+k mod+w', command: 'workbench.action.closeAllEditors', when: NOT_TERMINAL },
    { key: 'ctrl+tab', command: 'workbench.action.nextEditor' },
    { key: 'ctrl+shift+tab', command: 'workbench.action.previousEditor' },
    { key: 'mod+pagedown', command: 'workbench.action.nextEditor', when: NOT_EDITOR_OR_TERMINAL },
    { key: 'mod+pageup', command: 'workbench.action.previousEditor', when: NOT_EDITOR_OR_TERMINAL },

    // Find / go to (inside the code editor, Monaco's own bindings handle these)
    { key: 'mod+f', command: 'actions.find', when: NOT_EDITOR_OR_TERMINAL },
    { key: 'mod+h', command: 'editor.action.startFindReplaceAction', when: NOT_EDITOR_OR_TERMINAL },
    { key: 'mod+g', command: 'editor.action.gotoLine', when: NOT_EDITOR_OR_TERMINAL },
    { key: 'mod+shift+o', command: 'workbench.action.gotoSymbol', when: NOT_EDITOR_OR_TERMINAL },
    { key: 'alt+z', command: 'editor.action.wordWrap', when: '!terminalFocus && !textInputFocus' },

    // Build / zoom
    { key: 'mod+shift+b', command: 'workbench.action.tasks.build' },
    { key: 'mod+=', command: 'workbench.action.zoomIn' },
    { key: 'mod+shift+=', command: 'workbench.action.zoomIn' },
    { key: 'mod+-', command: 'workbench.action.zoomOut' },
    { key: 'mod+0', command: 'workbench.action.zoomReset' },
];

/**
 * Keys that differ between the keymaps. In the code editor, Ctrl+I (both) and
 * Ctrl+K / Ctrl+L (Cursor) are bound by Editor.tsx, which follows the same setting.
 */
const PRESET_KEYBINDINGS: Record<KeymapPreset, readonly KeybindingRule[]> = {
    vscode: [
        { key: 'mod+alt+i', command: 'agent.action.focusChat' },
        { key: 'mod+l', command: 'agent.action.newSession', when: 'chatFocus' },
        { key: 'mod+i', command: 'agent.action.toggleComposer', when: NOT_EDITOR_OR_TERMINAL },
        { key: 'mod+t', command: 'workbench.action.showAllSymbols', when: NOT_TERMINAL },
    ],
    cursor: [
        { key: 'mod+l', command: 'agent.action.focusChat', when: NOT_TERMINAL },
        { key: 'mod+t', command: 'agent.action.newSession', when: NOT_TERMINAL },
        { key: 'mod+i', command: 'agent.action.toggleComposer', when: NOT_EDITOR_OR_TERMINAL },
        { key: 'mod+shift+l', command: 'agent.action.addSelectionToChat', when: NOT_TERMINAL },
        { key: 'mod+alt+i', command: 'agent.action.focusChat' },
    ],
};

export const KEYMAP_PRESET_KEY = 'keybindings.preset';
export const KEYMAP_PRESET_EVENT = 'keybindings:preset-changed';

export function getKeymapPreset(): KeymapPreset {
    return settings.get<string>(KEYMAP_PRESET_KEY) === 'cursor' ? 'cursor' : 'vscode';
}

/** Switch keymaps; the code editor and the shortcut table follow at once. */
export async function setKeymapPreset(preset: KeymapPreset): Promise<void> {
    await settings.set(KEYMAP_PRESET_KEY, preset);
    try {
        window.dispatchEvent(new CustomEvent(KEYMAP_PRESET_EVENT, { detail: { preset } }));
    } catch { /* non-browser context (tests) */ }
}

/** The built-in bindings of a keymap (before the user's own changes). */
export function defaultKeybindings(preset: KeymapPreset = getKeymapPreset()): readonly KeybindingRule[] {
    return [...PRESET_KEYBINDINGS[preset], ...COMMON_KEYBINDINGS];
}

/** Terminal-owned keys that must reach the terminal's own handlers instead of the shell. */
const TERMINAL_OWN_KEYS = ['mod+f', 'mod+v', 'mod+shift+c', 'mod+shift+v'];

/**
 * Keys WebView2 turns into browser actions when nothing handles them: the find
 * bar, print, reload, history back/forward, caret browsing. Reload stays
 * available in dev builds.
 */
const BROWSER_KEYS = [
    'ctrl+f', 'ctrl+g', 'ctrl+shift+g', 'f3', 'shift+f3',
    'ctrl+p', 'ctrl+shift+p',
    'alt+arrowleft', 'alt+arrowright', 'browserback', 'browserforward', 'browsersearch',
    'f7',
    'ctrl+=', 'ctrl+shift+=', 'ctrl+-', 'ctrl+shift+-', 'ctrl+0',
];
const RELOAD_KEYS = ['ctrl+r', 'ctrl+shift+r', 'f5', 'ctrl+f5', 'shift+f5', 'browserrefresh'];

/** How long the first half of a two-step chord (Ctrl+K …) waits for the second. */
const CHORD_TIMEOUT_MS = 3000;

export const USER_KEYBINDINGS_KEY = 'keybindings.user';

export type UserKeybindings = Record<string, string>;

interface CompiledRule {
    /** Canonical chord sequence, e.g. "ctrl+k ctrl+o". */
    key: string;
    command: string;
    when?: string;
    source: 'default' | 'user';
}

function isMac(): boolean {
    try {
        return /mac/i.test(navigator.platform || navigator.userAgent);
    } catch {
        return false;
    }
}

function isDevBuild(): boolean {
    try {
        return Boolean((import.meta as any).env?.DEV);
    } catch {
        return false;
    }
}

export function getUserKeybindings(): UserKeybindings {
    const stored = settings.get<UserKeybindings>(USER_KEYBINDINGS_KEY);
    return stored && typeof stored === 'object' ? stored : {};
}

let compiledFor: { overrides: UserKeybindings; mac: boolean; preset: KeymapPreset } | null = null;
let compiled: CompiledRule[] = [];

/** User rules first: the first rule that matches a key and its `when` wins. */
function compileRules(overrides: UserKeybindings, mac: boolean, preset: KeymapPreset): CompiledRule[] {
    const defaults = defaultKeybindings(preset);
    const rules: CompiledRule[] = [];
    for (const [command, key] of Object.entries(overrides)) {
        if (!key) continue;
        const canonical = normalizeKeybinding(key, mac);
        if (!canonical) continue;
        // Keep the default binding's context (e.g. "not in the terminal").
        const when = defaults.find((r) => r.command === command)?.when;
        rules.push({ key: canonical, command, when, source: 'user' });
    }
    for (const rule of defaults) {
        if (rule.command in overrides) continue;
        const canonical = normalizeKeybinding(rule.key, mac);
        if (canonical) rules.push({ key: canonical, command: rule.command, when: rule.when, source: 'default' });
    }
    return rules;
}

function activeRules(): CompiledRule[] {
    const overrides = getUserKeybindings();
    const mac = isMac();
    const preset = getKeymapPreset();
    if (!compiledFor || compiledFor.overrides !== overrides || compiledFor.mac !== mac || compiledFor.preset !== preset) {
        compiled = compileRules(overrides, mac, preset);
        compiledFor = { overrides, mac, preset };
    }
    return compiled;
}

function contextRecord(ctx: FocusContext): Record<string, boolean> {
    return { ...ctx };
}

/** The command bound to a full chord sequence in this focus context, if any. */
export function resolveKeybinding(sequence: string, ctx: FocusContext): string | null {
    const record = contextRecord(ctx);
    const rule = activeRules().find(
        (r) => r.key === sequence && evaluateWhen(r.when, record) && hasCommand(r.command),
    );
    return rule ? rule.command : null;
}

/** Whether `chord` starts a two-step binding that applies in this context. */
function isChordPrefix(chord: string, ctx: FocusContext): boolean {
    const record = contextRecord(ctx);
    return activeRules().some(
        (r) => r.key.startsWith(`${chord} `) && evaluateWhen(r.when, record) && hasCommand(r.command),
    );
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'password', 'url', 'tel', 'number']);

export function readFocusContext(target: EventTarget | null): FocusContext {
    const el = (target instanceof Element ? target : null) ?? (document.activeElement as Element | null);
    if (!el) return { editorFocus: false, terminalFocus: false, textInputFocus: false };
    const editorFocus = el.closest('.monaco-editor') !== null;
    const chatFocus = el.closest('.cx-root, .chat-panel, .right-sidebar') !== null;
    const terminalFocus = !editorFocus && el.closest('.xterm, .terminal-instance-wrapper') !== null;
    let textInputFocus = false;
    if (!editorFocus && !terminalFocus) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'textarea' || tag === 'select') textInputFocus = true;
        else if (tag === 'input') textInputFocus = TEXT_INPUT_TYPES.has(((el as HTMLInputElement).type || '').toLowerCase());
        else textInputFocus = (el as HTMLElement).isContentEditable === true;
    }
    return { editorFocus, terminalFocus, textInputFocus, chatFocus };
}

let pendingChord: { chord: string; at: number } | null = null;
let runCommand: (id: string) => void = () => {};
/** Bindings to commands that are not registered (e.g. a hidden feature) never take a key. */
let hasCommand: (id: string) => boolean = () => true;

function isBrowserKey(chord: string): boolean {
    if (isMac()) return false; // WKWebView has no such browser shortcuts
    if (BROWSER_KEYS.includes(chord)) return true;
    return !isDevBuild() && RELOAD_KEYS.includes(chord);
}

function handleKeydown(e: KeyboardEvent): void {
    if (e.defaultPrevented || e.isComposing) return;
    const chord = chordFromEvent(e);
    if (!chord) return; // a modifier on its own
    const ctx = readFocusContext(e.target);

    if (pendingChord && Date.now() - pendingChord.at < CHORD_TIMEOUT_MS) {
        const sequence = `${pendingChord.chord} ${chord}`;
        pendingChord = null;
        const command = resolveKeybinding(sequence, ctx);
        if (command) {
            e.preventDefault();
            runCommand(command);
        } else if (e.ctrlKey || e.altKey || e.metaKey) {
            // Not a chord: swallow a modified key, but let a plain one type as usual.
            e.preventDefault();
        }
        return;
    }
    pendingChord = null;

    const command = resolveKeybinding(chord, ctx);
    if (command) {
        e.preventDefault();
        runCommand(command);
        return;
    }
    if (isChordPrefix(chord, ctx)) {
        e.preventDefault();
        pendingChord = { chord, at: Date.now() };
        return;
    }
    if (isBrowserKey(chord)) e.preventDefault();
}

let installed = false;

/**
 * Start listening. Bubble phase on window, so the code editor, the terminal and
 * focused widgets see a key first; registered once.
 */
export function installKeybindingDispatcher(commands: {
    run: (commandId: string) => void;
    has: (commandId: string) => boolean;
}): void {
    runCommand = commands.run;
    hasCommand = commands.has;
    if (installed) return;
    installed = true;
    window.addEventListener('keydown', handleKeydown);
}

/**
 * For xterm's custom key handler: true when a key should skip the shell and
 * bubble to the IDE (a workbench shortcut, terminal find, copy with a
 * selection, paste). xterm otherwise turns Ctrl+<letter> into a control
 * character and stops the event.
 */
export function shouldTerminalSkipShell(e: KeyboardEvent, hasSelection: boolean): boolean {
    if (e.type !== 'keydown') return false;
    const chord = chordFromEvent(e);
    if (!chord) return false;
    const mac = isMac();
    if (TERMINAL_OWN_KEYS.some((k) => normalizeKeybinding(k, mac) === chord)) return true;
    if (hasSelection && chord === normalizeKeybinding('mod+c', mac)) return true;
    const ctx: FocusContext = { editorFocus: false, terminalFocus: true, textInputFocus: false };
    return resolveKeybinding(chord, ctx) !== null || isChordPrefix(chord, ctx);
}

/** Display label of the first key bound to a command ("Ctrl+Shift+P"), or undefined. */
export function getKeybindingLabel(commandId: string): string | undefined {
    const rule = activeRules().find((r) => r.command === commandId);
    return rule ? formatKeybinding(rule.key, isMac()) : undefined;
}

export interface KeybindingRow {
    command: string;
    /** Display labels of every key bound to the command. */
    keys: string[];
    when?: string;
    source: 'default' | 'user' | 'none';
}

/** One row per command for the Keyboard Shortcuts editor, bound commands first. */
export function listKeybindingRows(commandIds: string[]): KeybindingRow[] {
    const mac = isMac();
    const overrides = getUserKeybindings();
    const rules = activeRules();
    const defaults = defaultKeybindings();
    const ids = [...new Set([...defaults.map((r) => r.command), ...commandIds])];
    const rows = ids.map((command): KeybindingRow => {
        const bound = rules.filter((r) => r.command === command);
        const defaultRule = defaults.find((r) => r.command === command);
        return {
            command,
            keys: bound.map((r) => formatKeybinding(r.key, mac)),
            when: bound[0]?.when ?? defaultRule?.when,
            source: command in overrides ? 'user' : bound.length > 0 ? 'default' : 'none',
        };
    });
    return rows.sort((a, b) => Number(b.keys.length > 0) - Number(a.keys.length > 0));
}

/**
 * Bind `command` to `key` for this user, replacing its default keys. An empty
 * key unbinds it. Returns false when the key text cannot be understood.
 */
export async function setUserKeybinding(command: string, key: string): Promise<boolean> {
    const trimmed = key.trim();
    const canonical = trimmed ? normalizeKeybinding(trimmed, isMac()) : '';
    if (canonical === null) return false;
    await settings.set(USER_KEYBINDINGS_KEY, { ...getUserKeybindings(), [command]: canonical });
    return true;
}

/** Drop the user's binding for `command`, restoring its default keys. */
export async function resetUserKeybinding(command: string): Promise<void> {
    const next = { ...getUserKeybindings() };
    delete next[command];
    await settings.set(USER_KEYBINDINGS_KEY, next);
}
