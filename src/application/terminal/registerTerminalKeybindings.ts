import type { TerminalManager } from '../../terminal';
import { useStore } from '../../store';
import { scrollToPreviousCommand, scrollToNextCommand, rerunLastCommand } from './navigateCommandBlocks';
import { splitTerminalInGroup } from './splitTerminal';
import { spawnTerminalGroup } from './spawnTerminal';

/**
 * VSCode/Warp/cmder-inspired keybindings for the integrated terminal.
 * Pure shell UX — no AI shortcuts here.
 */
export function registerTerminalKeybindings(manager: TerminalManager): void {
    window.addEventListener('keydown', (e: KeyboardEvent) => {
        // Every shortcut here belongs to the focused terminal. (New terminal,
        // Ctrl+Shift+`, is a workbench shortcut in application/keybindings.)
        const inTerminal = document.activeElement?.closest(
            '.terminal-view-host, .terminal-instance-wrapper, .terminal-container, .xterm',
        );
        if (!inTerminal) return;
        const group = manager.getActiveGroup();
        if (!group?.activeInstanceId) return;

        const instance = manager.getTerminal(group.activeInstanceId);
        if (!instance) return;

        // Compare the physical key: with Shift held, e.key is "%" / "T", not "5" / "t".
        const code = e.code;
        const ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
        const ctrlShift = ctrl && e.shiftKey;
        const ctrlOnly = ctrl && !e.shiftKey;

        // Ctrl+Shift+5 — split horizontal
        if (ctrlShift && code === 'Digit5') {
            e.preventDefault();
            const gid = useStore.getState().activeTerminalGroupId;
            if (gid) void splitTerminalInGroup(gid, instance.id, 'horizontal');
            return;
        }

        // Ctrl+Alt+Shift+5 — split vertical (cmder/ConEmu pattern)
        if (e.ctrlKey && e.altKey && e.shiftKey && code === 'Digit5') {
            e.preventDefault();
            const gid = useStore.getState().activeTerminalGroupId;
            if (gid) void splitTerminalInGroup(gid, instance.id, 'vertical');
            return;
        }

        // Ctrl+Shift+R — command palette (history + workflows)
        if (ctrlShift && code === 'KeyR') {
            e.preventDefault();
            window.dispatchEvent(new CustomEvent('vscr:open-terminal-palette'));
            return;
        }

        // Ctrl+Shift+T — new terminal
        if (ctrlShift && code === 'KeyT') {
            e.preventDefault();
            void spawnTerminalGroup();
            return;
        }

        // Ctrl+Shift+W — close terminal
        if (ctrlShift && code === 'KeyW') {
            e.preventDefault();
            void manager.closeTerminal(instance.id);
            return;
        }

        // Alt+Up/Down — Warp-style block navigation
        if (e.altKey && e.key === 'ArrowUp') {
            e.preventDefault();
            void scrollToPreviousCommand(instance.id);
            return;
        }
        if (e.altKey && e.key === 'ArrowDown') {
            e.preventDefault();
            void scrollToNextCommand(instance.id);
            return;
        }

        // Ctrl+Enter — re-run last command block
        if (ctrlOnly && e.key === 'Enter') {
            e.preventDefault();
            void rerunLastCommand(instance.id);
            return;
        }

        // Ctrl+C — copy when selection exists (activity feed + PTY terminals)
        if (ctrlOnly && code === 'KeyC' && instance.term.hasSelection()) {
            e.preventDefault();
            manager.copySelection(instance);
            return;
        }

        // Ctrl+Shift+C — copy entire scrollback (handy for exporting the agent activity feed)
        if (ctrlShift && code === 'KeyC') {
            e.preventDefault();
            manager.copyAll(instance);
            return;
        }

        // Ctrl+V / Ctrl+Shift+V — paste
        if (ctrl && code === 'KeyV') {
            e.preventDefault();
            void manager.paste(instance);
            return;
        }

        // Ctrl+A — select all (only reached when the shell does not take Ctrl+A)
        if (ctrlOnly && code === 'KeyA') {
            e.preventDefault();
            manager.selectAll(instance);
            return;
        }

        // Shift+PageUp/Down — scrollback
        if (e.key === 'PageUp' && e.shiftKey) {
            e.preventDefault();
            instance.term.scrollPages(-1);
            return;
        }
        if (e.key === 'PageDown' && e.shiftKey) {
            e.preventDefault();
            instance.term.scrollPages(1);
            return;
        }
    });
}
