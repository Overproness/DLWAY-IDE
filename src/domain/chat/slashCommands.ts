/**
 * Slash commands typed into the chat composer.
 *
 * Two kinds:
 *  - `prompt` commands rewrite the message into a fuller instruction before
 *    it is sent to the agent (e.g. `/test foo.ts` → "Generate unit tests…").
 *  - `panel` commands act on the chat panel itself and never reach the model.
 */

export interface SlashCommandInfo {
    name: string;
    description: string;
    /** Codicon name (without the `codicon-` prefix). */
    icon: string;
    kind: 'prompt' | 'panel';
}

export const SLASH_COMMANDS: SlashCommandInfo[] = [
    { name: '/fix', description: 'Fix errors or lint issues', icon: 'tools', kind: 'prompt' },
    { name: '/explain', description: 'Explain code in plain English', icon: 'book', kind: 'prompt' },
    { name: '/refactor', description: 'Improve readability and performance', icon: 'wrench', kind: 'prompt' },
    { name: '/test', description: 'Generate unit tests', icon: 'beaker', kind: 'prompt' },
    { name: '/debug', description: 'Find the bug and propose a fix', icon: 'bug', kind: 'prompt' },
    { name: '/document', description: 'Write documentation for code', icon: 'list-selection', kind: 'prompt' },
    { name: '/generate', description: 'Generate new code', icon: 'code', kind: 'prompt' },
    { name: '/commit', description: 'Write a commit message for current changes', icon: 'git-commit', kind: 'prompt' },
    { name: '/bg', description: 'Run the rest of the message as a background agent', icon: 'server-process', kind: 'panel' },
    { name: '/new', description: 'Start a new conversation', icon: 'add', kind: 'panel' },
    { name: '/clear', description: 'Clear this conversation', icon: 'eraser', kind: 'panel' },
    { name: '/help', description: 'Show commands and shortcuts', icon: 'question', kind: 'panel' },
];

export type SlashResult =
    | { kind: 'prompt'; prompt: string }
    | { kind: 'panel'; command: 'new' | 'clear' | 'help' }
    | { kind: 'background'; prompt: string };

/**
 * Expand a composer message. Messages that don't start with a known command
 * are returned unchanged as a `prompt`.
 */
export function expandSlashCommand(input: string, activeLanguage?: string): SlashResult {
    const value = input.trim();
    const first = value.split(/\s+/)[0] || '';
    if (!first.startsWith('/')) return { kind: 'prompt', prompt: value };

    const cmd = first.toLowerCase();
    const rest = value.slice(first.length).trim();
    const block = (fallback: string) => '```\n' + (rest || fallback) + '\n```';

    switch (cmd) {
        case '/generate':
            return { kind: 'prompt', prompt: `Generate ${rest || 'code that does the following'} in ${activeLanguage || 'typescript'}. Use file_write or apply_from_chat to save the result.` };
        case '/explain':
            return { kind: 'prompt', prompt: `Explain this code in plain English:\n${block('// Explain the selected code')}` };
        case '/refactor':
            return { kind: 'prompt', prompt: `Refactor this code to improve readability and performance:\n${block('// Refactor the selected code')}` };
        case '/debug':
            return { kind: 'prompt', prompt: `Debug this code and provide fixes:\n${block('// Debug the selected code')}` };
        case '/document':
            return { kind: 'prompt', prompt: `Generate documentation for this code:\n${block('// Document the selected code')}` };
        case '/test':
            return { kind: 'prompt', prompt: `Generate unit tests for:\n${block('// Generate tests for the selected code')}` };
        case '/commit':
            return { kind: 'prompt', prompt: 'Generate a git commit message for the current changes. First run git diff to see what changed.' };
        case '/fix':
            return { kind: 'prompt', prompt: `Fix the following linting errors or issues:\n${rest || '// Fix all linting issues in the file'}` };
        case '/bg':
        case '/background':
            return rest ? { kind: 'background', prompt: rest } : { kind: 'prompt', prompt: value };
        case '/new':
            return { kind: 'panel', command: 'new' };
        case '/clear':
            return { kind: 'panel', command: 'clear' };
        case '/help':
            return { kind: 'panel', command: 'help' };
        default:
            return { kind: 'prompt', prompt: value };
    }
}
