// The documentation's pages. Each one is served at its own URL (/docs/<slug>; the first page is
// /docs itself) so it can be linked, bookmarked and indexed. `content` is the small Markdown
// subset that components/marketing/content/Prose.tsx renders.

import { ADDED_DOC_PAGES } from "./docPages";

export interface DocPage {
  slug: string;
  title: string;
  /** One or two sentences: the page's meta description and its line in listings. */
  description: string;
  readTime: string;
  content: string;
}

export interface DocGroup {
  title: string;
  icon: "start" | "build" | "data" | "ship" | "assist";
  items: DocPage[];
}

export const DOC_GROUPS: DocGroup[] = [
  {
    title: "Getting Started",
    icon: "start",
    items: [
      {
        slug: "introduction",
        title: "Introduction",
        description:
          "What DLWAY is: a machine learning workspace in your browser, with a code editor, a visual model builder, a data hub, dashboards and model export.",
        readTime: "3 min read",
        content: `## What is DLWAY?
DLWAY (short for "Deep Learning, Your Way") is a browser-based development environment for machine learning and data work. It combines a Monaco-powered code editor, a visual model builder, a data hub, a preparation and pipeline engine, dashboards, and deployment tooling in a single tab. There is nothing to install.

## Key features
- **Code Editor:** Monaco-powered editor with Python and JavaScript runtimes, multi-file workspaces, and an integrated terminal
- **Visual Model Builder:** drag-and-drop neural network design that exports real TensorFlow.js or Keras code
- **Data Hub:** ingest CSV, Parquet, images, or entire folders, connect live databases, and pull datasets from Kaggle and Hugging Face
- **PrepFlow:** a visual data-preparation graph with more than seventy transforms
- **Pipelines:** repeatable, schedulable runs that chain data, preparation, training and reporting steps
- **Dashboard:** Tableau-style chart building plus live training metrics
- **AI Copilot:** an assistant that can read, write and run code inside your project

## Browser-based execution
Python uses Pyodide (a full CPython build compiled to WebAssembly) by default, and local models train using TensorFlow.js with WebGL or WebGPU acceleration. You can explicitly attach a trusted Kaggle or Jupyter server for remote Python compute; remote runs send code, and, when enabled, changed project text files, to that server. JavaScript and TensorFlow.js remain in the browser, while Model Builder lets you choose browser TF.js or native TensorFlow/scikit-learn on the attached kernel.

## Private by default
Datasets, code and trained models are stored on your own device. Nothing is uploaded unless you choose to import from a hub, connect a database, attach a remote kernel, or call an AI provider. See [Privacy and storage](/docs/privacy-and-storage).

## Next steps
Continue to [Quick Start](/docs/quick-start) to create your first project, or check the [browser requirements](/docs/browser-requirements).

New to the Studio? The [Studio Tour](/docs/studio-tour) maps every module, and the [tutorials](/tutorials) walk through each one step by step.`,
      },
      {
        slug: "quick-start",
        title: "Quick Start",
        description: "Create a project in DLWAY Studio, write or design a model, train it in the browser and export the result.",
        readTime: "5 min read",
        content: `## Create a project
Open the Studio and choose **New Project**. Pick a starting template: TensorFlow.js + WebGPU, Python Data Science, React + TypeScript, or start from an empty project.

## Write or design
Use the Code Editor to write Python or JavaScript directly, or switch to the Model Builder to assemble a network visually by dragging layers onto the canvas and connecting them.

\`\`\`python
import torch
import torch.nn as nn

class NeuralNetwork(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.Sequential(
            nn.Linear(784, 512),
            nn.ReLU(),
            nn.Linear(512, 10),
        )

    def forward(self, x):
        return self.layers(x)
\`\`\`

## Train
Run training from the Code Editor or the Model Builder's Train button. Browser runs use a dedicated worker; when Jupyter · Python is selected, generated native Python executes on the shared remote kernel and streams its output back to the terminal.

## Ship
Open the Deployment panel to turn a trained model into a web page that runs in the visitor's browser, check it, and download it or publish it from your own Hugging Face or GitHub account.

## Where to go next
- **Bring in data:** see [Data Hub](/docs/data-hub)
- **Clean it:** see [PrepFlow](/docs/prepflow)
- **Follow a worked example:** see the [tutorials](/tutorials)
- **Find your way around:** see the [Studio Tour](/docs/studio-tour) and [Keyboard shortcuts](/docs/keyboard-shortcuts)`,
      },
      {
        slug: "browser-requirements",
        title: "Browser Requirements",
        description: "Which browsers DLWAY runs best in, what WebGPU adds, and what happens on machines without a dedicated GPU.",
        readTime: "2 min read",
        content: `## Recommended browsers
DLWAY works best on browsers with WebGPU support:
- Chrome 113+ (recommended)
- Edge 113+
- Firefox Nightly (WebGPU experimental)

## Without WebGPU
Training and inference automatically fall back to WebGL, which is supported everywhere. WebGPU is faster for larger models but not required.

## Hardware
No dedicated GPU is required. Training speed scales with whatever GPU your browser can access via WebGL/WebGPU; CPU-only devices work, just slower.`,
      },
    ],
  },
  {
    title: "Build",
    icon: "build",
    items: [
      {
        slug: "code-editor",
        title: "Code Editor",
        description: "The Explorer: a Monaco code editor in the browser that runs Python and JavaScript, with a terminal, live training metrics, search and built-in git.",
        readTime: "5 min read",
        content: `## The workbench
The Explorer is built on Monaco, the editor behind VS Code. Its header names the project and where it is kept (in a folder on your computer, or in this browser) and holds what a run needs: the dataset, the runtime and **Run**. Files are on the left, the editor in the middle (it splits in two from the end of the tab strip), and the dock underneath.

## Running code
**Run** (**Ctrl Shift R**, **⌘R** on a Mac) runs the open file:
- **JavaScript and TypeScript** that use TensorFlow.js run in a TF.js worker, on WebGPU when the browser offers it. Other scripts run in a sandboxed worker.
- **Python files and Jupyter notebooks** run in Pyodide, a CPython build compiled to WebAssembly, or on a Jupyter kernel you attach.

The runtime pill in the header says which runtime the open file goes to and whether it is ready, and for TF.js which GPU the browser gave it. The dataset pill picks the Data Hub dataset a run receives as \`hubData\` (one object per row), with \`dataHeaders\` and \`dataName\`. It follows the project's active dataset, as the Model Builder does, and is read when a run starts. With a dataset chosen, **hubData** in the editor's path bar inserts a snippet that reads it, in JavaScript or Python.

## The dock
Under the editor, one line says what the runner is doing: the epoch and loss while a model trains, how the last run ended, or what Run will do next. Its tabs hold:
- **Terminal**: a shell for the project. \`node\` and \`python\` run a file, \`python\` alone starts a REPL, \`pip install\` installs a package, and \`ls\`, \`cat\` and \`npm\` work as you'd expect. \`help\` lists everything.
- **Output**: the last run's output, with the figures it draws (matplotlib). When a Python run can't import a package, Output offers to install it.
- **Metrics**: loss and accuracy by epoch, from what the script prints (\`Epoch 3/20 … loss: 0.41\`) or reports with \`dlway.reportMetrics()\`.
- **Problems**: what the editor finds in the open files, plus the browser's Python syntax check. Click one to go to it.
- **Resources**: the page's memory, TF.js tensors and GPU memory, the GPU adapter, and what the open file's model needs.
- **Packages**: Python packages installed with pip, into Pyodide or the attached kernel. npm packages are recorded but not downloaded: the browser sandbox gives \`require()\` TensorFlow.js and the project's own files.

## Working with files
The Files panel shows the project's tree. A dot marks unsaved changes and a letter marks what git sees since the last commit. You can filter the tree, make files and folders, rename with **F2**, and delete (it asks first). Open a folder from your computer and saving writes back to it. A project kept in the browser can move to a folder with **Keep in a folder…**, and from then on saving writes there and trained models go to its \`models/\` folder. DLWAY mirrors the project to a \`.dlway/project.json\` manifest so its state survives a refresh.

The Explorer keeps up with the folder: a file another program adds, changes or deletes there shows up within a few seconds, and at once when you come back to the window. A file you have unsaved changes in is never replaced; DLWAY says the file changed on disk, and saving writes your version. The refresh button in the Files header reads the folder again now.

To bring files in, drop files or whole folders onto the Files panel (onto a folder to put them inside it), paste them while the Files panel has focus, or use **Add files** in the header or a folder's menu. With the project in a folder they are copied into it as they are, images and datasets included. A project kept in the browser holds text files; keep it in a folder to add images and other binary files, or bring datasets in through the Data Hub. A name already taken gets a number, such as \`data (1).csv\`, so nothing is overwritten.

## Search, source control and Copilot
While the Explorer is open, the sidebar shows its own tools: search across files, [source control](/docs/source-control), and the [AI Copilot](/docs/ai-copilot).

## Themes and file icons
The palette button in the Explorer's header opens **Appearance**, with two lists. A choice applies as you make it, and the arrow keys move through a list, so the Explorer itself is the preview.
- **Colour theme**: Dracula, One Dark, Tokyo Night, Nord, GitHub Dark and Light, Monokai, Catppuccin Mocha and Latte, Night Owl, Gruvbox Dark, Solarized Light, and DLWAY's own dark and light. A theme colours the code and everything around it in the Explorer: the panels, tabs, dock, menus and Copilot. The rest of the Studio keeps its own light or dark mode, and **Match Studio**, the default, makes the Explorer follow it.
- **File icons**: DLWAY's language badges, plain line icons, or one of three icon packs from VS Code: Material Icon Theme, Catppuccin Icons and Symbols. A pack gives files and named folders (\`src\`, \`data\`, \`tests\`…) their own icons in the tree, on tabs, and wherever else a file is named.

The same lists are in **Settings → Appearance**, and in the command palette as **Explorer: Color Theme…** and **Explorer: File Icon Theme…**. The choice is kept in this browser. The icon packs are their authors' work, used under the MIT licence.

## More
See [Keyboard shortcuts](/docs/keyboard-shortcuts) for every key binding, and [Remote compute](/docs/remote-compute) to run Python on a Jupyter or Kaggle kernel instead of in the browser.`,
      },
      {
        slug: "model-builder",
        title: "Visual Model Builder",
        description: "Design neural networks by dragging and connecting layers, with live shape inference and validation, train them in the browser, and export TensorFlow.js or Keras code.",
        readTime: "5 min read",
        content: `## Designing visually
Start from a template, or add layers one at a time (Dense, Conv2D, Embedding, Attention, and dozens more). Drag a layer from the layer rail onto the canvas, double-click it to attach it after the selected layer, or press **Ctrl K** (**⌘K** on a Mac) and type its name. The **+** on a connection puts a layer between two others. To connect layers yourself, drag from the port under one to the port above the next.

## The selected layer
Select a layer to open its inspector: every setting it has, and what follows from them, which is the shape coming in and going out, the parameter count and the memory those parameters take. An Output layer picks its target from the bound dataset's columns, and choosing one sets the task type and loss that column calls for.

## Selecting, copying and pasting
The canvas toolbar has two pointer tools. With **Select** (**V**), dragging on empty canvas draws a box and selects every layer it touches; hold **Space**, or use the middle mouse button, to move the canvas. With the **Hand** (**H**), dragging moves the canvas, and **Shift**-drag still draws a selection box. **Shift**-click adds a layer to the selection or takes it out, and **Ctrl A** selects everything. The tool you pick is remembered, and PrepFlow, Pipelines and the Data Hub's data model use the same one.

**Ctrl C** copies the selected layers, with the connections between them, as JSON, in the format **JSON** exports. **Ctrl V** pastes them where the pointer is, **Ctrl X** cuts, and **Ctrl D** duplicates in place. A copy is plain text, so it can be pasted into another project, kept in a file or sent to someone, and pasting an exported model onto an empty canvas builds that model.

## Live feedback
As you edit, DLWAY infers tensor shapes, counts parameters and checks the graph. The status line at the bottom of the canvas says how many problems there are. The **Problems** tab lists them (a layer with no input, a final layer that does not match the target column, an Input that does not match the dataset's feature columns) and offers a one-click fix where there is one. **Resources** shows every layer's output shape, its parameters and its share of the total, so architecture mistakes surface before you train.

## Memory
The builder estimates what a training run needs in memory: the parameters, held three times over while training (weights, gradients, optimizer state), and the activations every layer keeps for the backward pass, which grow with the batch size. It is an estimate from the layers' shapes, not a measurement. It is compared with a memory budget. A browser does not report how much memory the GPU has, so the budget starts as an assumption, half of the memory the browser reports for the device, and you can replace it with your GPU's real figure in **Resources**. For an attached kernel there is no budget until you enter one.

When a run needs more than the budget, **Train** first shows where the memory goes and what would lower it: a narrower hidden layer, a smaller batch, a pooling layer before a Flatten. Each suggestion shows the saving this model would get, worked out by trying the change. **Apply & train** makes the ticked changes as one edit you can undo and starts the run; **Train anyway** leaves the model as it is.

## Training
Choose a dataset and a runtime in the header and press **Train**. If the graph has a problem a run would trip over, the builder says so first and offers the repair. The run's output appears in the dock under the canvas, with loss and accuracy charted epoch by epoch, and **Stop** ends it. **Training** sets epochs, batch size, early stopping and checkpoints, and says in plain words what the generated code will do with them.

## What a run keeps
Every model a run trains is kept, in the project folder when one is open and in this browser when none is, and the run records the model graph and dataset it came from. When a run ends, the top of the **Run** tab says what was kept and where, with three ways on: **Fine-tune** opens Fine-Tune with the model chosen, **Deploy** opens Deployment with it chosen, and the pipeline button adds it to a pipeline. From Fine-Tune or Deployment, **Open its design** brings back the graph the model was trained from.

## Several models in one project
The model name beside the title lists every model in the project. Each keeps its own layers and settings. **New model** starts an empty one, the copy button beside a model makes a copy, and the bin deletes it (models and runs already made from it stay). What is on the canvas is saved to the model you leave, in the project it belongs to, before the next one opens, so switching never loses an edit. Models cannot be switched while one of them is training.

## Training on a version of a dataset
Beside the dataset is a version button. By default a model trains on the dataset's current version. Pick another and it trains on exactly that version's rows, without changing the dataset or what the rest of the Studio reads. A model trained on any version other than the current one is saved as \`name-v2\` (the version's number), so it cannot replace the model trained on the current version in a project folder, or be mistaken for it in a model list. Every run records the version it read, and a version a run was trained on is kept when old versions are cleaned up.

## Runs, and running several
The **Runs** tab lists every run the project has kept, after a reload and after a visit to another project: the model, the dataset and version it read, its loss and accuracy by epoch, and how long it took. From a run you can fine-tune or deploy the model it made, open the model it came from, or **Restore the design it used**, which starts a new model from the layers and settings that run used, useful when the original has since been edited or deleted.

A browser trains one model at a time. While a run is going, **Queue** adds another to the end: the model as drawn right now, on the dataset version chosen right now. Queued runs start one after another, and each is kept as an ordinary run. Three things to know:
- The queue is not kept if you reload the page. Finished runs are.
- A queued run starts only while its own project is open, and waits if you open another.
- A run that has started keeps going if you open another project, and is saved in the project it started in.

## Transfer learning
A layer that holds weights can be **frozen**: its **Trainable** setting is off, a lock shows on its card, and its weights stay exactly as they are while the model trains. In a layer's inspector, **Freeze everything above here** freezes it and every layer above it in one step. The parameter count then splits into trainable and frozen, and the memory estimate drops, because frozen weights have no gradient or optimizer state and nothing is learned through a frozen base.

In **Training**, **Start from** begins a run from the weights of a model you already trained. Weights are matched to layers by name: every weighted layer is named after its node in the generated code, so a model trained from a graph matches that graph again however it has been edited. A layer that is new, or whose shape changed, starts fresh. To replace a model's head, delete the old final layers and add new ones. The dialog and the **Resources** tab list which layers take the weights and which start fresh, and the run says the same when it starts. Starting weights work in the browser runtime; a model trained before layers were named has no matching names, so everything starts fresh. In Fine-Tune, **Tune it as a graph** opens a model's design with the model already set as the starting point.

## Hugging Face models
A pretrained transformer is not a stack of the layers above, so it has blocks of its own, in the **Hugging Face** group and in the **Hugging Face text classifier** template: a **Text input** (the column and the longest text), a **Pretrained model** (search the Hub from its settings), a **LoRA adapter** (rank, alpha, dropout, the layers adapted), a **Task head** (the task and the learning rate) and an **Output** that names the labels. The pretrained model is drawn as a frozen backbone; its cards show its size and what the adapter trains, worked out from the model's own configuration for the architectures where that is exact. The script prints the exact figure when it runs.

A graph of these blocks is one of two kinds. With a **LoRA adapter** and a **Task head** it is a script, not run in the browser: the browser runtime is shown as unavailable, and the **Code** tab has the script, its requirements, the rows and a notebook for Colab, to add to the project or download. Editing a block changes the script.

With layers of your own after the pretrained model instead, it is a **head on an encoder**: the **Head on a text encoder** template draws a Text input, a pretrained encoder, a Dense layer and an Output. The encoder is frozen; it reads each text once, in the browser, and the layers after it are trained on what it reads. The **Head on a picture encoder** template is the same with a **Picture input** in place of the Text input and a picture encoder such as Xenova/dinov2-small: the input names the column that holds each picture's file (a table made from a folder of pictures has one, media_ref), and the encoder has to read pictures, as a Text input's has to read text. There is no LoRA script for pictures, so a graph that starts at a Picture input is a head from its first block. It runs in the browser whatever runtime is chosen, the encoder's card says how many numbers it makes of a text or a picture, and **Train** reads the texts or pictures before it trains. The encoder is downloaded the first time. After the encoder, Dense, Dropout, normalization and activation layers can follow, and the last layer needs a unit for each class (a binary classifier is one sigmoid unit, as in any model). A graph is one kind or the other: an adapter or a Task head cannot be added once layers follow the encoder, and a Conv or recurrent layer cannot follow it, because it makes one vector for each text. A connection the rules refuse is not drawn, with the reason. The model it keeps is used in [Deployment](/docs/deployment) like one tuned in [Fine-Tune](/docs/fine-tuning). It reads up to 5,000 rows; Fine-Tune takes up to 20,000.

## Exporting code
The **Code** tab shows the training code as it is regenerated from the graph: TensorFlow.js for the browser runtime, Keras for an attached Jupyter kernel. Click **Generate Code** to record it as a project file you can open in the Code Editor. That file is rewritten whenever the graph changes, so save a copy before editing it by hand. **JSON** exports the graph itself, to keep, share or load back.

## Tutorial
[From Template to Trained Model](/tutorials/model-builder-from-template-to-trained-model) walks through the builder from a template to a trained, reusable model.`,
      },
      {
        slug: "source-control",
        title: "Source Control",
        description: "A git client that runs in the browser: stage, diff, commit and branch your DLWAY project without a server-side git process.",
        readTime: "2 min read",
        content: `## Git, client-side
Source Control is a real git client running in your browser. It reads and writes a repository in the project's own filesystem, so status, diffs, staging, commits and branches all work offline.

## Working with a remote
To push to or pull from GitHub, add your username, a personal access token and the remote URL under **Settings → Source control**. Browsers cannot speak the git protocol to another origin directly, so remote operations go through the CORS proxy configured there.

## Where it lives
Open the Explorer, then choose **Source Control** from the Explorer's tools in the sidebar. It takes the place of the file tree. Click a changed file to see its changes since the last commit in the editor area, side by side or inline. Discarding a change asks first, because a file that was never committed is deleted.`,
      },
    ],
  },
  {
    title: "Data",
    icon: "data",
    items: [
      {
        slug: "data-hub",
        title: "Data Hub",
        description: "Load files and folders, connect live databases, and import datasets from Kaggle and Hugging Face into one versioned library.",
        readTime: "4 min read",
        content: `## Connecting data
Open individual files, an entire folder, or connect a live database (Postgres, MySQL, MongoDB, Snowflake, BigQuery, and more). Dozens of formats are supported, including CSV, Parquet, Arrow, COCO/YOLO annotations, and DICOM.

## Dataset hubs
Search Kaggle and Hugging Face from inside the Data Hub and pull a dataset straight into your project, without downloading and re-uploading files by hand.

## Preview and filter
Datasets render in a responsive, virtualized grid. Parsing happens in a dedicated Web Worker so large files don't block the interface, and SQL runs locally on DuckDB compiled to WebAssembly.

## Profiles, versions and lineage
Each dataset keeps a profile of its columns, a history of versions, and a lineage graph showing what it was derived from, so a change can be traced or undone.

## Using data elsewhere
Once a dataset is loaded, it becomes available to [PrepFlow](/docs/prepflow), to the Model Builder for training, and to the [Dashboard](/docs/dashboard) for chart building, with no re-uploading.

## Go deeper
- [Importing data](/docs/importing-data): formats, parse options, duplicates and limits
- [Database connections](/docs/database-connections) and [Kaggle and Hugging Face](/docs/kaggle-and-huggingface)
- [Profiles, versions and lineage](/docs/profile-versions-lineage)
- [The Transform window](/docs/transform-window), [Folders and structure](/docs/folders-and-structure) and [The Data Model](/docs/data-model)
- Tutorial: [Explore and Profile a Dataset](/tutorials/explore-and-profile-a-dataset)`,
      },
      {
        slug: "prepflow",
        title: "PrepFlow",
        description: "PrepFlow is DLWAY's visual data-preparation engine: build a readable graph of cleaning, encoding, scaling and resampling steps without writing pandas.",
        readTime: "4 min read",
        content: `## What PrepFlow is
PrepFlow turns data cleaning into a graph you can read from left to right: a source, a chain of steps, and an output. It opens from the Data Hub's tools once a dataset is loaded.

On the canvas, the **Select** tool (**V**) draws a selection box when you drag on empty space, so several steps can be moved or deleted together. The **Hand** (**H**) moves the canvas instead, as does holding **Space**. **Ctrl C**, **Ctrl X** and **Ctrl V** copy, cut and paste the selected nodes, in this workflow or into another project's; a copied source is pasted as the same dataset when that project has it.

## What the steps cover
- **Cleaning:** dropping duplicates, imputing missing values, handling and winsorizing outliers
- **Encoding:** one-hot, ordinal, target, weight-of-evidence and hashing encoders
- **Scaling and reduction:** min-max and standard scaling, PCA
- **Class imbalance:** over- and under-sampling, SMOTE and its variants
- **Splitting:** train/test splits you can reproduce

## Seeing the effect of each step
Preview the data as it flows through the graph, so a mistake is caught while you are still preparing instead of after a wasted training run. A step's settings show the columns, statistics and a preview of what goes into it as soon as they open, also when its input is another step: the steps before it run first, without running the whole flow.

## Keeping the result
Save a flow's output in the [Data Hub](/docs/data-hub) as a new version of its dataset or as a new dataset, or reuse the whole flow as a step in a [pipeline](/docs/pipelines).

## Go deeper
See the [transform reference](/docs/prepflow-transforms) for every step by category, or follow [Prepare Training Data with PrepFlow](/tutorials/prepflow-prepare-training-data).`,
      },
      {
        slug: "pipelines",
        title: "Pipelines",
        description: "Chain reading data, preparation, training, code and reporting into a pipeline you can rerun, schedule, or trigger when a dataset changes.",
        readTime: "4 min read",
        content: `## Repeatable work
A pipeline is a set of steps that run in order: read a dataset, apply a PrepFlow graph, train or evaluate a model, run code, write a report. Build it on the canvas or in the outline view, then run all of it or just a part. On the canvas, drag on empty space to select several steps at once (**V**), or switch to the hand (**H**) to move around. **Ctrl C**, **Ctrl X** and **Ctrl V** copy, cut and paste the selected steps as pipeline-file text, so they can go into another pipeline or another project.

## Schedules and triggers
A pipeline can run on a schedule or whenever one of its input datasets changes. Runs happen in your browser, so a scheduled pipeline runs while the Studio is open in a tab.

## Run history
Each run is recorded with its inputs, outputs and status, and two runs can be compared side by side. How many runs are kept, and how often a step that could not start is retried, are set under **Settings → Data and pipelines**.

## Writing to a database
A pipeline can write its results to a connected database. Before it does, it shows what it is about to change and asks for approval.

## Sharing a pipeline
Export a pipeline as a definition file and import it into another project.

## Go deeper
- [Pipeline step reference](/docs/pipeline-steps)
- [Running pipelines](/docs/pipeline-runs-and-schedules): publishing, parameters, schedules, backfill and sweeps
- Tutorial: [Build Your First Pipeline](/tutorials/build-your-first-pipeline)`,
      },
      {
        slug: "dashboard",
        title: "Dashboard",
        description: "Build charts by dragging fields onto rows, columns and marks, add calculated fields and parameters, and follow training metrics live.",
        readTime: "3 min read",
        content: `## Charts from your data
The Dashboard is a drag-and-drop chart builder in the style of Tableau or Power BI. Drop fields onto the Rows, Columns and Marks shelves and pick a chart type: line, column, bar, donut, scatter, KPI, table and more.

## Calculated fields and parameters
Define a calculated field once and use it in any chart. Parameters let a reader change a threshold or a category without editing the chart.

## Stories
Arrange charts into story points to walk someone through a result.

## Training metrics
Loss, accuracy and resource usage from a training run appear on the Dashboard as the run progresses.

## Go deeper
See [Building charts and dashboards](/docs/dashboard-charts) and [Calculations, parameters and stories](/docs/dashboard-calculations), or follow [Build an Interactive Dashboard](/tutorials/build-an-interactive-dashboard).`,
      },
    ],
  },
  {
    title: "Train and Ship",
    icon: "ship",
    items: [
      {
        slug: "training-metrics",
        title: "Training & Metrics",
        description: "How training runs in DLWAY: in a Web Worker on your own GPU, with loss, accuracy and resource usage streaming to the Dashboard.",
        readTime: "3 min read",
        content: `## Live metrics
Training runs in a dedicated Web Worker. Loss, accuracy, and resource usage (CPU, memory, GPU context) stream live to the Dashboard as training progresses.

## Checkpoints
Save checkpoints during a run and resume later, or compare metrics across runs directly in the Dashboard.

## Where the compute comes from
In-browser training uses TensorFlow.js on your own GPU through WebGPU, falling back to WebGL. For native Python frameworks, attach a Jupyter kernel under **Settings → Compute**.

See [Remote compute](/docs/remote-compute) for what runs on the kernel and what the limits are.`,
      },
      {
        slug: "fine-tuning",
        title: "Fine-Tuning",
        description: "Continue training a model you built, tune a small head on a Hugging Face encoder in your browser, or write a LoRA script for a Hugging Face model, and see whether the result beats where you started.",
        readTime: "5 min read",
        content: `## Start from a model
Fine-Tune lists the models you have trained. Every model a run produces is kept in the project automatically, in the project folder when one is open and in the browser otherwise, so there is nothing to export first. You can also search the Hugging Face Hub; the search works without signing in.

## Three ways to tune
- **A model you trained:** it is tuned in the browser, on your own GPU, with a live view of every epoch. DLWAY holds out validation rows (an even share of every class, or the table's own train / val column), stops when the validation loss stops improving, and keeps the best epoch rather than the last. The result is a new model; the one you started from is never changed.
- **A head on a Hugging Face encoder:** for a model that can turn a text or a picture into a vector, DLWAY trains a small classifier on those vectors, here in your browser. See the next section.
- **A LoRA script for a Hugging Face model:** DLWAY writes a fine-tuning script, with its requirements and your dataset, as a script or a Jupyter notebook for Colab. It adapts the attention layers of the model's own architecture, pads each batch to its longest text, and reports accuracy and macro-F1 every epoch. You can run it yourself, or attach a Jupyter or Kaggle kernel and DLWAY runs it there (see **Run a LoRA script on a kernel**, below). **Open as a graph** draws the same fine-tune in the [Model Builder](/docs/model-builder) as blocks (a pretrained model, an adapter and a head), where editing a block changes the script.

## Tune a head on an encoder
Choose **Hugging Face Hub** and an encoder (the **Checked encoders** are ones DLWAY has run end to end; any model with ONNX files and a feature-extraction task can work). DLWAY looks at the model's files, not its tags, and says whether it can run in a browser and how big the download is. Then pick the dataset, the column that holds the text (or, for a picture encoder, the pictures' column) and the column of classes.

The run has three steps, each shown as it happens: the encoder is downloaded the first time and the browser keeps it; every row is read once by the encoder, a few at a time, with the speed measured on your device; and a small classifier is trained on what it read, with a live chart. By default it is a **linear probe**, one layer, which is usually all a good encoder needs; a hidden layer is an option. The encoder's own weights are never changed.

The result is compared with **always answering the most common class**, which is what a model that learned nothing scores. A head has no base model to be compared with, and the screen says so. The model it keeps names its encoder, so it runs in [Deployment](/docs/deployment) (the encoder reads the input first) and appears in the model list like any other. A pipeline's **Evaluate Model** and **Batch Predict** steps can score it on a table too: they read its text column (or the pictures named in \`media_ref\`) through the encoder first, so the data needs that column; the model remembers which one, and each step has an **Input column** setting for a model that does not. Explain is not offered for it, since what it reads is the numbers an encoder made and not columns. It cannot be tuned again from the model list; choose the encoder again instead. A text encoder can also be drawn as a graph, with **Open as a graph**. Up to 20,000 rows are read in the browser. To tune on pictures, give it a table of them: drop a folder of pictures (one sub-folder for each class) onto the Data Hub's library page, which reads every picture into one table with its class taken from its folder. A folder added through the Add data wizard is kept as a set of files for the Structure manager instead, has no rows, and is not offered here; Fine-Tune says so when it finds one. A quantized encoder gives a slightly different vector for a text depending on what else was read with it, so DLWAY reads one text at a time and the same way when the model is used; tuning and using it agree exactly. **Encoder precision** offers the smaller quantized weights or full precision where the encoder has both. For a picture encoder, full precision runs on the graphics card when the browser allows it (WebGPU), which was about five times quicker than the quantized one on the processor when measured, with the same vectors as full precision on the processor; the result says when the card was used. Full precision is a larger download (DINOv2-small: about 88 MB against about 23 MB). A text encoder gains nothing from the card and stays on the processor. A model tuned at full precision still runs without a graphics card, only more slowly.

## Run a LoRA script on a kernel
A real LoRA run needs a GPU, which the browser cannot give a model of this size. Attach a Jupyter or Kaggle server (the **Where Python runs** menu at the top, then **Kaggle** or **Jupyter server**: on Kaggle, start a notebook with a GPU and Internet on, and copy its Jupyter Server URL), and the **Run it on a kernel** card appears under the script settings. It looks at the kernel first (its GPU, whether PyTorch can use it, which packages it has, whether it can reach Hugging Face, how much disk is free) and warns about what would make the run slow or fail.

**Send the data and start** sends the script and your rows to the kernel and starts the run there as a process of its own, in a folder named \`dlway-runs/ft-…\`. Packages the kernel lacks are installed first. The run is then shown like any other: its stages, the loss at every step, the validation numbers each epoch, and what the kernel printed. It is compared with **always answering the most common class**, as a head is. Because the run is a process of its own, it does not depend on a request staying open (the kernel's own streams are cut off after a few minutes) or on this tab staying open: close the tab, come back, and the run is in the list as running; **Reconnect** reads what it wrote while nobody was watching and goes on. **Stop** asks the run to stop after its current step and keeps its best epoch; a run that is not training yet, or does not answer within a minute and a half, is ended.

When the run ends, its adapter comes back into the project as an export bundle (the weights LoRA trained, their settings, the tokenizer and a README), which **Download adapter (.zip)** gives you and the storage manager counts. An adapter holds only the weights LoRA changed, so it needs the base model to run, and DLWAY cannot run one in the browser or in Deployment: load it with PEFT, as the README shows. An adapter over 300 MB is left on the kernel, with its path; **Remove from the kernel** deletes the run's folder when you are done with it.

What to know before sending a run. Your rows leave the browser for the kernel (through DLWAY's server when the kernel is a public one, as for any Python run there) and stay in the run's folder until you remove it. A gated Hugging Face model needs its token set on the kernel itself. The kernel runs one request at a time, so something else you run in the editor while a run is going may find it busy for a moment. A run keeps going only as long as the provider keeps the kernel's session alive: if it ends the session, the run ends with it, and the screen says it lost contact instead of calling it failed.

## Did it help?
A finished run sets the tuned model against the base model on the same validation rows: loss, accuracy, and a confusion matrix of the classes. Use the tuned model in [Deployment](/docs/deployment) from the same screen, or tune it again with different settings.

## Bring your data
Fine-Tune uses the datasets already in your [Data Hub](/docs/data-hub). A table too large to keep in memory is read when you choose it, up to 200,000 rows; take a sample in PrepFlow or a pipeline for more. The same engine runs the Fine-tune step of a [pipeline](/docs/pipelines), so the same model and data give the same result from either.

## Tutorial
Follow [Fine-Tune a Model You Trained](/tutorials/fine-tune-a-trained-model) for a guided run, including the Hugging Face script path.`,
      },
      {
        slug: "deployment",
        title: "Deployment",
        description: "Turn a trained model into a web page that runs in the visitor's browser, check it, and download or publish it from your own account.",
        readTime: "4 min read",
        content: `## What it does
Deployment turns a model you trained into something other people can use: a web page, with a form built from what the model takes, that runs the model on the visitor's own device. Press **Deploy** beside a model and a working page appears in a preview on the right, with nothing to set up first. Then change what you like, check it, and download it or publish it.

## From a model to a page
Open **Deployment** and choose a model from the project. Each one says what it is (for example "Table → no / yes", "Picture → 3 classes", "2 outputs") and whether it is ready. DLWAY reads the model and the table it was trained on: the column names, their ranges and categories, the class labels. A model with one sigmoid output is shown as two labels, not as "class 0".

Anything it could not find out is listed under **Inputs and outputs** with one control to answer it, instead of being guessed. A blank required field is never read as 0: the page asks for a value.

## The five sections
- **Inputs and outputs:** what the model takes and gives, in a person's terms. Rename the classes, set a field's range, say which output is which.
- **App:** the page itself. Title, tagline, colours, which blocks appear (examples, a batch tab that scores a CSV, the model's details), the words on the page, and whether the page keeps itself in the browser to work offline. The preview redraws as you type and the model is not loaded again.
- **Targets:** what to build. A **web app** (a folder of files), a **single HTML file**, a **widget** for another page (\`<dlway-model src="…">\` and a self-sizing iframe), a **JavaScript module** with a typed \`predict()\`, the **model files** with a model card, or a Python app (on ONNX Runtime, with no TensorFlow, where the model can be exported, and on Keras otherwise): a **Streamlit app**, a **Gradio app**, a **REST API** or a **notebook**. A card at the top says what runs the model in the browser and in Python, and how its weights are stored.
- **Checks:** the bundle is loaded in the runtime that ships with it, every output is checked to be the right form, and sample inputs must reproduce the answers the Studio gave. It also measures the download size, the load time and the time per prediction, and warns about anything that looks like an email address, phone or card number in the examples or the model card.
- **Publish:** where it goes (below), the releases kept, and the link, QR code and embed code once it is live. A pipeline can do this on a schedule: see **Publish Deployment** in [Pipeline steps](/docs/pipeline-steps).

The **Deployment** commands in the command palette (Ctrl+Shift+P) open the section you want, bring in a model file, or open a deployment by name, and the AI Copilot can list, check and (when you ask) publish a deployment.

## Publishing
- **Download** gives the files of each target you ticked, ready to host anywhere.
- **Hugging Face:** a static Space (free) in your own account, or the model itself as a repository with its card. A Gradio or Docker Space runs a Python app, but Hugging Face needs a paid plan to create one. Sign in with Hugging Face in one popup, or paste a token.
- **GitHub Pages:** a repository in your account with Pages switched on, using the token in Settings. The Streamlit app can be pushed to a repository for Streamlit Community Cloud to deploy from.
- **Project folder:** the files written to \`deploy/<name>/\` in your project, for your own source control.

A release you publish is kept, so an earlier one can be sent again with **Roll back to this**. When you train the model again, a banner on the Publish section offers the newer model with its accuracy beside the current one. See [Deploying and publishing models](/docs/deployment-packages) for each step.

## DLWAY hosts nothing
Everything is made in your browser and sent from your browser to your own account. DLWAY keeps no copy of the page or the model and passes no token on. A site you publish stays up until you take it down: **Unpublish** deletes it, and if Hugging Face does not let a sign-in delete, the screen links to the page where you can. Anyone who can open the page can also download the model, so do not publish one that must stay private.

## Hugging Face models and pipeline packages
A model from the Hugging Face Hub needs no training: choose **A Hugging Face model** on the start screen, search for one that transformers.js can run (or start from a small one), read what the Hub says about it (does it run in a browser, its precisions and sizes, its licence, whether it is gated), and set up the page. Each task gets the form it needs: labels for zero-shot, a question and a passage, a microphone for speech, boxes drawn for detection, a conversation for chat. The model runs in a worker in the visitor's browser, the files can be copied into the page so it does not depend on the Hub, and the page is checked, previewed, published and rolled back like any other. Packages built by a pipeline's **Build package** step are listed on the left, each with a download.

## Go deeper
See [Deploying and publishing models](/docs/deployment-packages), or follow [Deploy and Publish a Model](/tutorials/deploy-and-export-a-model).`,
      },
    ],
  },
  {
    title: "Assist",
    icon: "assist",
    items: [
      {
        slug: "ai-copilot",
        title: "AI Copilot",
        description: "DLWAY's AI Copilot works inside your project: chat about code, or let agent mode read files, edit them, run Python and use git with your approval.",
        readTime: "4 min read",
        content: `## Two modes
- **Chat:** ask questions about your code and data and get answers in context
- **Agent:** give it a task and it works through it, reading and editing files, running Python, searching the project and using git

## You stay in control
The agent asks before it runs a tool that changes something. Permissions, the default model and spending limits are set under **Settings → AI Copilot**.

## Bring your own key
Copilot, Studio Agent and Research share the connection under **Settings → AI → Provider and model**. Keys stay in session memory unless you enable **Remember key on this device**.

## Local and remote model servers
Choose **Custom OpenAI-compatible** to connect Ollama, LM Studio, vLLM or another server that implements the chat-completions API. For Ollama on the same machine as the DLWAY backend, use base URL \`http://localhost:11434/v1\`, the ID of a model you have pulled, and \`ollama\` as the API key (local Ollama ignores it). Refresh models and test the connection before use.

Model requests pass through the DLWAY backend. Its \`localhost\` is the backend machine; a hosted DLWAY instance cannot reach Ollama on your laptop through that address. See [provider setup](/docs/copilot-agent) for network configuration and feature requirements.

## Personal and company accounts
Personal accounts see personal AI settings. Company accounts are assigned organization membership by an installation operator or organization administrator; only company accounts and company installations show **Industry policy**. Organization owners and admins manage policies and membership. Members can connect their approved company gateway, while installation restrictions remain enforced on the server.

## Project memory, hooks and MCP
A \`DLWAY.md\` file at the project root tells the agent about your conventions. Hooks run automatically around tool calls, and MCP servers add tools of your own.

## Go deeper
The [AI Copilot reference](/docs/copilot-agent) covers tools, permission modes, slash commands, hooks and MCP, and [Work with the AI Copilot Agent](/tutorials/work-with-the-copilot-agent) is a guided tour.`,
      },
      {
        slug: "research",
        title: "Research",
        description: "Turn a research paper into a runnable project: DLWAY reads the PDF, lets you review what it found, and generates code, runs and figures.",
        readTime: "4 min read",
        content: `## From paper to project
Research takes one or more papers (PDFs, or an arXiv identifier) and works towards a project that reproduces the experiment they describe.

## The stages
- **Sources:** add the paper and any supplements
- **Review:** check what was extracted, and settle places where the sources disagree
- **Configuration:** every setting is listed with where its value came from, and can be overridden
- **Generate & run:** concrete project files are written, and a quick smoke run checks they work
- **Results:** metrics, training history and figures for each run

## What you need
Analysis uses the AI provider configured in Settings. Importing a finished Research export needs no AI connection.

## What it produces
Editable PyTorch, TensorFlow.js or scikit-learn code, the configuration behind it, and a record of each run that can be exported as a single archive.

## Go deeper
The [Research Guide](/docs/research-guide) covers every stage, supported models, limits and recovery. To try it without a paper or an AI key, follow [Turn a Paper into a Running Experiment](/tutorials/research-paper-to-experiment).`,
      },
      {
        slug: "privacy-and-storage",
        title: "Privacy and Storage",
        description: "Where DLWAY keeps your projects and data, what stays on your device, and the specific actions that send anything elsewhere.",
        readTime: "3 min read",
        content: `## Where projects live
A project is stored either in your browser's own storage or in a folder you open from disk, where DLWAY keeps a \`.dlway/project.json\` manifest alongside your files.

## What stays on your device
Parsing, SQL, data preparation, in-browser training and charting all run locally, in Web Workers and WebAssembly. Datasets you load are not uploaded.

## What leaves, and only when you ask
- **Hub imports:** searching or downloading from Kaggle or Hugging Face
- **Encoders:** tuning or using a head on a Hugging Face encoder downloads the encoder's files the first time (from Hugging Face, with the runtime from a CDN); your texts and pictures are read by it in the browser and are not sent anywhere
- **Database connections:** queries to a database you connect; saved credentials are encrypted
- **Remote compute:** code sent to a Jupyter or Kaggle kernel you attach. A LoRA run from Fine-Tune also sends it your rows and the script, which stay in the run's folder on the kernel until you remove them, and brings the adapter back; a public server is reached through DLWAY's relay
- **AI features:** the text sent to the AI provider you configure

## Your account
Signing in stores your profile. It does not store your datasets.

See [Settings and account](/docs/settings-and-account) for every preference, and [Troubleshooting](/docs/troubleshooting) if something does not behave as described.`,
      },
    ],
  },
];

// Pages written in docPages.ts are listed right after the page they extend, in the same group, so the sidebar
// keeps related pages together. A page added there can itself be the anchor for the next one.
for (const { after, page } of ADDED_DOC_PAGES) {
  const group = DOC_GROUPS.find((candidate) => candidate.items.some((item) => item.slug === after));
  if (!group) throw new Error(`docPages.ts: no documentation page "${after}" to list "${page.slug}" after`);
  group.items.splice(group.items.findIndex((item) => item.slug === after) + 1, 0, page);
}

export const DOC_PAGES: DocPage[] = DOC_GROUPS.flatMap((group) => group.items);

/** The first page is the documentation's front page and lives at /docs. */
export const DOCS_HOME_SLUG = DOC_PAGES[0].slug;

export function docPath(slug: string): string {
  return slug === DOCS_HOME_SLUG ? "/docs" : `/docs/${slug}`;
}

export function findDoc(slug: string): { page: DocPage; group: DocGroup; previous: DocPage | null; next: DocPage | null } | null {
  const index = DOC_PAGES.findIndex((page) => page.slug === slug);
  if (index < 0) return null;
  const page = DOC_PAGES[index];
  return {
    page,
    group: DOC_GROUPS.find((group) => group.items.includes(page))!,
    previous: DOC_PAGES[index - 1] ?? null,
    next: DOC_PAGES[index + 1] ?? null,
  };
}
