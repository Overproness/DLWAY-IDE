/**
 * How DLWAY, the desktop app, describes itself, in the website's voice (dlway.org; DLWAY/brand/dlway-copy.md):
 * plain words, short sentences, and only what the IDE does today. No superlatives, no feature counts,
 * no comparisons with other products. The name is written DLWAY.
 */

/** One or two sentences: what it is and what you do in it. The welcome page's lede. */
export const AI_ENGINEER_TAGLINE =
    'A desktop IDE for machine learning. Write code, train PyTorch models on your own GPU, and work with an AI agent, all on your own machine.';

/** A shorter line for tight spaces, such as the PyTorch ML Studio's header. */
export const AI_ENGINEER_LEAD =
    'Train on your own GPU, and keep your code, datasets and checkpoints on your machine.';

export const AI_ENGINEER_PILLARS = [
    {
        title: 'Local-first',
        desc: 'Your code, data and checkpoints stay on your machine. Use local models through Ollama, or your own API key.',
    },
    {
        title: 'PyTorch ML Studio',
        desc: 'Train on your own GPU and watch the metrics live. Datasets, hyperparameter search and export are built in.',
    },
    {
        title: 'AI agent',
        desc: 'Reads your project, edits files and runs commands, then checks its work. You choose how much it does on its own.',
    },
] as const;
