/**
 * Starter tasks offered on an empty conversation.
 * `prompt` starters send a message; `studio` starters open an Agent Studio view.
 */
import type { AgentStudioSubView } from '../agentStudio/AgentStudioSubView';

export type Starter =
    | { id: string; label: string; hint: string; icon: string; kind: 'prompt'; prompt: string }
    | { id: string; label: string; hint: string; icon: string; kind: 'studio'; view: AgentStudioSubView };

export const STARTERS: Starter[] = [
    {
        id: 'audit', kind: 'prompt', icon: 'search-large', label: 'Audit the codebase', hint: 'Map the architecture, rank risks',
        prompt: 'Audit this codebase. Map the architecture, then list the most important bugs, risks and quick wins with file references. Do not change any files.',
    },
    {
        id: 'fix', kind: 'prompt', icon: 'tools', label: 'Fix every error', hint: 'Run the checks, fix, repeat',
        prompt: "Run the project's build, type and lint checks, fix every error they report, and re-run them until they pass. Summarize what you changed.",
    },
    {
        id: 'verify', kind: 'prompt', icon: 'check-all', label: 'Build and verify', hint: 'Build and run the tests until they pass',
        prompt: 'Build the project and run its test suite. If anything fails, fix it and repeat until the build and tests pass. Summarize what you changed.',
    },
    {
        id: 'tests', kind: 'prompt', icon: 'beaker', label: 'Write missing tests', hint: 'Cover the riskiest untested code',
        prompt: 'Find the most important untested code in this workspace, write focused tests for it, and run them.',
    },
    {
        id: 'refactor', kind: 'prompt', icon: 'wrench', label: 'Refactor for clarity', hint: 'Same behavior, cleaner code',
        prompt: 'Find the hardest-to-read module near the files I have open and refactor it for clarity without changing behavior. Verify with the existing tests.',
    },
    {
        id: 'commit', kind: 'prompt', icon: 'git-commit', label: 'Commit my changes', hint: 'Review the diff, write the message',
        prompt: 'Review the current git diff, write a clear conventional commit message, and commit the changes.',
    },
    {
        id: 'research', kind: 'studio', icon: 'globe', label: 'Research on the web', hint: 'Opens the web agent in Studio',
        view: 'research',
    },
];

export function explainFileStarter(path: string, name: string): Starter {
    return {
        id: 'explain-file', kind: 'prompt', icon: 'file-code', label: `Explain ${name}`, hint: 'The file in your editor',
        prompt: `Explain how ${path} works: its purpose, main flow, and anything surprising. Do not change any files.`,
    };
}
