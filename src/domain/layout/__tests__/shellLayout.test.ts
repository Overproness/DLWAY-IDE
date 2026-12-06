import { describe, expect, it } from 'vitest';
import { ACTIVITY_BAR_WIDTH, EDITOR_MIN_WIDTH, SIDEBAR_MIN_WIDTH, shellLayout, type ShellInput } from '../shellLayout';

const both: ShellInput = { sidebarOpen: true, sidebarWidth: 260, chatOpen: true, chatWidth: 440, chatMinWidth: 350 };

/** The editor's width: what the panels drawn beside it leave of the window. */
function editorWidth(window: number, input: ShellInput): number {
    const l = shellLayout(window, input);
    const side = input.sidebarOpen && l.sidebarDocked ? l.sidebarWidth : 0;
    const chat = input.chatOpen && l.chatDocked ? l.chatWidth : 0;
    return window - ACTIVITY_BAR_WIDTH - 2 - side - chat;
}

describe('the side bar and the chat beside the editor', () => {
    it('are drawn as chosen while they and the editor fit, and before the window is measured', () => {
        expect(shellLayout(1440, both)).toEqual({ sidebarWidth: 260, sidebarDocked: true, chatWidth: 440, chatDocked: true });
        expect(shellLayout(0, both)).toEqual({ sidebarWidth: 260, sidebarDocked: true, chatWidth: 440, chatDocked: true });
    });

    it('give way in order as the window narrows: the side bar narrows, then the chat, then the side bar goes over the editor', () => {
        // 1200: the side bar narrows to 230
        expect(shellLayout(1200, both)).toEqual({ sidebarWidth: 230, sidebarDocked: true, chatWidth: 440, chatDocked: true });
        // 1110: the side bar is at its minimum and the chat narrows to 380
        expect(shellLayout(1110, both)).toEqual({ sidebarWidth: 200, sidebarDocked: true, chatWidth: 380, chatDocked: true });
        // 1050: neither fits at its minimum beside the editor: the side bar goes over it and the chat keeps its width
        expect(shellLayout(1050, both)).toEqual({ sidebarWidth: 260, sidebarDocked: false, chatWidth: 440, chatDocked: true });
        // 960 (the desktop window's minimum): the side bar opens over the editor and the chat takes back what it can
        expect(shellLayout(960, both)).toEqual({ sidebarWidth: 260, sidebarDocked: false, chatWidth: 430, chatDocked: true });
        // 760 (a browser only): the chat goes over the editor too
        expect(shellLayout(760, both)).toMatchObject({ sidebarDocked: false, chatDocked: false });
    });

    it('never leave the editor less than its minimum while anything is beside it', () => {
        for (let window = 700; window <= 1800; window += 5) {
            for (const input of [both, { ...both, chatOpen: false }, { ...both, sidebarOpen: false }, { ...both, sidebarWidth: 480, chatWidth: 700 }]) {
                const l = shellLayout(window, input);
                if ((input.sidebarOpen && l.sidebarDocked) || (input.chatOpen && l.chatDocked)) expect(editorWidth(window, input)).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
                expect(l.sidebarWidth).toBeGreaterThanOrEqual(Math.min(SIDEBAR_MIN_WIDTH, input.sidebarWidth));
                if (input.chatOpen && l.chatDocked) expect(l.chatWidth).toBeGreaterThanOrEqual(input.chatMinWidth);
            }
        }
    });

    it('leave a closed panel alone', () => {
        expect(shellLayout(960, { ...both, chatOpen: false })).toMatchObject({ sidebarDocked: true, sidebarWidth: 260 });
        expect(shellLayout(960, { ...both, sidebarOpen: false })).toMatchObject({ chatDocked: true, chatWidth: 430 });
    });
});
