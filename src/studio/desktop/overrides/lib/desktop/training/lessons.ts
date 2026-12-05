// PyTorch for beginners, from the Model Builder's Train menu (docs/native-port/02 N-6: the old PyTorch ML Studio's
// "Learn" tab, kept when that Studio was removed). The lessons are written into the project as a notebook,
// learn/pytorch-basics.ipynb, and opened in the IDE: each lesson is a short text and a code cell that runs in the
// project's Python, so a beginner reads, runs and changes the code in one place.

export interface Lesson {
    title: string;
    minutes: number;
    text: string;
    code: string;
}

export const LESSONS: Lesson[] = [
    {
        title: 'What PyTorch is',
        minutes: 5,
        text: 'PyTorch is a library for building and training neural networks. Two ideas carry most of it: **tensors** (arrays of numbers that can live on the GPU) and **autograd** (it works out the gradients for you). Run the cell to see which PyTorch this environment has and whether it sees a GPU. On an AMD GPU, PyTorch\'s ROCm build also answers `torch.cuda.is_available()` with True.',
        code: [
            'import torch',
            'print("PyTorch", torch.__version__)',
            'print("GPU:", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "none, the CPU is used")',
        ].join('\n'),
    },
    {
        title: 'Tensors',
        minutes: 10,
        text: 'A tensor is an n-dimensional array, like a NumPy array, that can be moved to the GPU. Make one from a list, do some arithmetic, change its shape, and move it to the GPU when there is one.',
        code: [
            'import torch',
            'x = torch.tensor([[1.0, 2.0], [3.0, 4.0]])',
            'print(x @ x.T)            # matrix product',
            'print(x.reshape(4))       # same numbers, another shape',
            'device = "cuda" if torch.cuda.is_available() else "cpu"',
            'print(x.to(device).device)',
        ].join('\n'),
    },
    {
        title: 'Autograd',
        minutes: 15,
        text: 'Mark a tensor with `requires_grad=True` and PyTorch records what is computed from it. `backward()` then fills in the gradient: here the derivative of w² at w = 2, which is 4. Training is this, repeated: compute a loss, take its gradient, move the weights a little against it.',
        code: [
            'import torch',
            'w = torch.tensor([2.0], requires_grad=True)',
            'loss = (w ** 2).sum()',
            'loss.backward()',
            'print("d/dw of w² at w = 2:", w.grad.item())',
        ].join('\n'),
    },
    {
        title: 'A training loop',
        minutes: 20,
        text: 'Fit a line y ≈ 3x + 1 by gradient descent. Every model the Model Builder trains follows these four steps: forward (predict), loss (how wrong), backward (gradients), step (update the weights). The loss should fall as it runs.',
        code: [
            'import torch',
            'torch.manual_seed(0)',
            'x = torch.linspace(0, 1, 100).unsqueeze(1)',
            'y = 3 * x + 1 + 0.05 * torch.randn_like(x)',
            'w = torch.randn(1, requires_grad=True)',
            'b = torch.zeros(1, requires_grad=True)',
            'optimizer = torch.optim.SGD([w, b], lr=0.1)',
            'for step in range(300):',
            '    loss = ((x * w + b - y) ** 2).mean()',
            '    optimizer.zero_grad()',
            '    loss.backward()',
            '    optimizer.step()',
            '    if step % 100 == 0:',
            '        print(f"step {step}: loss {loss.item():.4f}")',
            'print(f"w ≈ {w.item():.2f}, b ≈ {b.item():.2f}")',
        ].join('\n'),
    },
    {
        title: 'Layers, as the Model Builder draws them',
        minutes: 15,
        text: 'The Builder\'s canvas is a stack of layers; in code it is an `nn.Sequential`. This one is the shape of the Builder\'s tabular classifier: Dense layers with ReLU between them, trained with cross-entropy. Change the layer sizes or the learning rate and run it again.',
        code: [
            'import torch',
            'from torch import nn',
            'torch.manual_seed(0)',
            'x = torch.randn(512, 4)',
            'y = (x[:, 0] + x[:, 1] > 0).long()          # two classes',
            'model = nn.Sequential(nn.Linear(4, 16), nn.ReLU(), nn.Linear(16, 2))',
            'optimizer = torch.optim.Adam(model.parameters(), lr=0.01)',
            'loss_fn = nn.CrossEntropyLoss()',
            'for epoch in range(50):',
            '    loss = loss_fn(model(x), y)',
            '    optimizer.zero_grad()',
            '    loss.backward()',
            '    optimizer.step()',
            'accuracy = (model(x).argmax(1) == y).float().mean().item()',
            'print(f"loss {loss.item():.3f}, accuracy {accuracy:.0%}")',
        ].join('\n'),
    },
    {
        title: 'Next steps',
        minutes: 10,
        text: 'Open a run the Model Builder trained with PyTorch: its folder under `dlway/runs/` holds the `train.py` that ran, which is ordinary PyTorch you can read and run here. Then the official tutorials (pytorch.org/tutorials, "Learn the Basics"), and `torchvision.models` for pretrained vision models.',
        code: [
            '# A pretrained model (needs torchvision; downloads about 45 MB the first time)',
            'from torchvision.models import resnet18, ResNet18_Weights',
            'model = resnet18(weights=ResNet18_Weights.DEFAULT).eval()',
            'print(type(model).__name__, sum(p.numel() for p in model.parameters()), "weights")',
        ].join('\n'),
    },
];

export const LESSONS_PATH = 'learn/pytorch-basics.ipynb';

const lines = (text: string) => text.split('\n').map((line, i, all) => (i < all.length - 1 ? `${line}\n` : line));

/** The lessons as a Jupyter notebook (nbformat 4). */
export function lessonsNotebook(lessons: Lesson[] = LESSONS): string {
    const cells: unknown[] = [
        {
            cell_type: 'markdown',
            metadata: {},
            source: lines(
                `# PyTorch basics\n\n${lessons.length} short lessons, about ${lessons.reduce((sum, l) => sum + l.minutes, 0)} minutes in all. Run each code cell in order (Shift+Enter); they use this project's Python.`,
            ),
        },
    ];
    lessons.forEach((lesson, i) => {
        cells.push({ cell_type: 'markdown', metadata: {}, source: lines(`## ${i + 1}. ${lesson.title} (${lesson.minutes} min)\n\n${lesson.text}`) });
        cells.push({ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: lines(lesson.code) });
    });
    return `${JSON.stringify(
        {
            cells,
            metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } },
            nbformat: 4,
            nbformat_minor: 5,
        },
        null,
        1,
    )}\n`;
}

/** Writes the lessons notebook into the project unless it is there already (the person's copy, perhaps changed, is kept), and opens it in the IDE. */
export async function openLessons(): Promise<boolean> {
    const [{ hostIde }, { invoke }] = await Promise.all([import('../../../../bridge'), import('@tauri-apps/api/core')]);
    const ide = hostIde();
    const root = ide?.getWorkspaceRoot();
    if (!ide || !root) return false;
    const path = `${root.replace(/[\\/]+$/, '')}/${LESSONS_PATH}`;
    const there = await invoke<boolean>('path_exists', { path }).catch(() => false);
    if (!there) await ide.writeFiles({ [LESSONS_PATH]: lessonsNotebook() }, []);
    ide.openFile(LESSONS_PATH);
    return true;
}
