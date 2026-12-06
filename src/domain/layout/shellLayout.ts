// How wide the side bar and the chat are drawn, and whether they sit beside the editor or over it, from the width of the window.
// Pure, so the rule is tested without a window.
//
// The editor area keeps at least EDITOR_MIN_WIDTH: a page laid out for the editor (the Welcome page, a Studio module, a file) is never
// squeezed into a strip. When the side bar and the chat do not both fit beside it at the widths the person chose, they give way in order:
//   1. the side bar narrows, down to SIDEBAR_MIN_WIDTH (a tree reads well narrow; the chat's header and composer do not);
//   2. the chat narrows, down to its minimum;
//   3. the side bar opens over the editor from the activity bar instead of beside it, and the chat gets its width back;
//   4. the chat opens over the editor too (only below the desktop window's minimum size, in a browser).
// The widths the person chose are kept as they are; only what is drawn changes, and it comes back when the window widens.

export const EDITOR_MIN_WIDTH = 480;
export const ACTIVITY_BAR_WIDTH = 48;
export const SIDEBAR_MIN_WIDTH = 200;
/** What an overlay leaves of the editor beside it, so the page under it stays in view. */
export const OVERLAY_MARGIN = 40;
/** The two 1 px resizers between the panels. */
const RESIZERS = 2;

export interface ShellInput {
    sidebarOpen: boolean;
    sidebarWidth: number;
    chatOpen: boolean;
    chatWidth: number;
    chatMinWidth: number;
}

export interface ShellLayout {
    /** Drawn width of the side bar (beside the editor, or over it). */
    sidebarWidth: number;
    sidebarDocked: boolean;
    /** Drawn width of the chat. */
    chatWidth: number;
    chatDocked: boolean;
}

export function shellLayout(windowWidth: number, input: ShellInput): ShellLayout {
    const chosen: ShellLayout = { sidebarWidth: input.sidebarWidth, sidebarDocked: true, chatWidth: input.chatWidth, chatDocked: true };
    // Not measured yet (the first paint, tests without layout): as chosen.
    if (windowWidth <= 0) return chosen;
    const room = windowWidth - ACTIVITY_BAR_WIDTH - RESIZERS - EDITOR_MIN_WIDTH;
    const sidebar = input.sidebarOpen ? input.sidebarWidth : 0;
    const chat = input.chatOpen ? input.chatWidth : 0;
    if (sidebar + chat <= room) return chosen;

    // 1. the side bar narrows
    const sidebarNarrow = input.sidebarOpen ? Math.max(Math.min(SIDEBAR_MIN_WIDTH, input.sidebarWidth), room - chat) : 0;
    if (sidebarNarrow + chat <= room) return { ...chosen, sidebarWidth: input.sidebarOpen ? sidebarNarrow : input.sidebarWidth };

    // 2. the chat narrows
    const chatNarrow = input.chatOpen ? Math.max(Math.min(input.chatMinWidth, input.chatWidth), room - sidebarNarrow) : 0;
    if (sidebarNarrow + chatNarrow <= room) {
        return { sidebarWidth: input.sidebarOpen ? sidebarNarrow : input.sidebarWidth, sidebarDocked: true, chatWidth: input.chatOpen ? chatNarrow : input.chatWidth, chatDocked: true };
    }

    // 3. the side bar goes over the editor; the chat takes back what it can of its width
    const overlayMax = Math.max(SIDEBAR_MIN_WIDTH, windowWidth - ACTIVITY_BAR_WIDTH - OVERLAY_MARGIN);
    const overSidebar = Math.min(input.sidebarWidth, overlayMax);
    const chatBack = input.chatOpen ? Math.max(Math.min(input.chatMinWidth, input.chatWidth), Math.min(input.chatWidth, room)) : input.chatWidth;
    if (!input.chatOpen || chatBack <= room) {
        return { sidebarWidth: overSidebar, sidebarDocked: !input.sidebarOpen, chatWidth: chatBack, chatDocked: true };
    }

    // 4. the chat goes over the editor too
    return { sidebarWidth: overSidebar, sidebarDocked: !input.sidebarOpen, chatWidth: Math.min(input.chatWidth, overlayMax), chatDocked: false };
}
