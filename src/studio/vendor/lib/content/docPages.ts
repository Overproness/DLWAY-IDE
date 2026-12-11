// Documentation pages added alongside the originals in docs.ts. `after` names the page each is listed after (a page added here can
// anchor another), so the sidebar keeps a sensible order. `content` is the Markdown subset components/marketing/content/Prose.tsx renders.

import type { DocPage } from "./docs";

export const ADDED_DOC_PAGES: { after: string; page: DocPage }[] = [
  {
    after: "model-builder",
    page: {
      slug: "how-the-canvas-checks-shapes",
      title: "How the Canvas Checks Shapes",
      description: "Every connection in the Model Builder carries a tensor shape. A connection that cannot work turns red with a reason, and one click mends it. How it is worked out, and how it is checked against TensorFlow.js.",
      readTime: "6 min read",
      content: `## What you see
Hover a connection and it shows what flows through it, such as \`13×13×32\` (a 13 × 13 grid with 32 channels). The ruler button in the canvas toolbar writes the shape on every connection. Each layer's card shows the shape it makes and how many weights it holds. A layer whose input has a problem shows \`?\` instead of a made-up shape: one mistake gets one mark, not twenty.

## A connection that cannot work
A connection turns **red and dashed** when the model cannot be built or cannot train (an error) and **amber** when it will build but probably does something other than what you drew (a warning). The ⚠ on it says why in plain words, and offers the fixes. A fix is only offered if it was tried on a copy of your graph and made the problem go. Applying one is a single undoable step.

| Code | What is wrong | Example |
|---|---|---|
| E1 | A layer needs a different number of axes | Conv2D gets 784 numbers in a row: it offers a Reshape to 28 × 28 × 1 |
| E2 | A Dense layer gets a grid | Dense gets 7 × 7 × 64 and works on each of its 49 positions: Flatten, or GlobalAvgPool2D |
| E3 | A window with nothing left to move over | MaxPool2D gets a 1 × 1 grid: remove it, or use same padding before it |
| E4 | A merge whose inputs do not fit | Add joins 32 and 64 channels: widen the branch, or put a 1 × 1 Conv2D on the shortcut |
| E5 | A Reshape that does not hold what it gets | Reshape asks for 16 × 16 but gets 784: 28 × 28 would hold them |
| E6 | The end of the model does not fit the target | The model ends in 7 × 7 × 10 numbers but the target needs 10 |
| E7 | A size field disagrees with its input | BatchNorm is set to 64 features but its input has 32: let it follow the input |
| E8 | The browser cannot build the layer | TransformerEncoder is left out of the trained model |
| E9 | A size is not known | Flatten after a Reshape with -1, which TF.js leaves open until data arrives |

The same list is in the Problems tab, under **Shapes**, and a layer with an error cannot be trained until it is mended or removed.

## Layers the browser does not build
Seventeen layers on the palette have no TensorFlow.js counterpart: Lambda, Permute, RepeatVector, Conv1DTranspose, Bidirectional (as a layer of its own; set **Bidirectional** on an LSTM or GRU instead), TimeDistributed, CrossAttention, PositionalEncoding, TransformerEncoder, TransformerDecoder, FeedForward, GroupNorm, InstanceNorm, RMSNorm, AdaptiveAvgPool2D, Mish and Subtract, as well as Split. The canvas marks them **not built** and counts the model without them; it does not let you train as if they were there.

MultiHeadAttention and SelfAttention read a sequence (steps × features) and are built as attention from TensorFlow.js's own layers: per head a query, key and value projection, scaled dot-product scores, and the heads joined and projected to the embedding size (which has to divide between the heads). SpatialDropout1D and 2D drop whole channels, and AlphaDropout is TensorFlow.js's own. A Dense or Conv layer's LeakyReLU is added as a layer after it (slope 0.01), and SiLU is Swish.

A table can also feed an Input of several axes (8, 8, 1 from 64 columns, or 12, 4 from 48): when the sizes multiply to the number of feature columns, the model reshapes each row itself, so evaluation and deployment keep sending flat rows.

## What the browser builds from your settings
- **Pooling:** a window moves by its **Stride**; 0 means its own size.
- **Concatenate:** joins on its **Axis** (-1 is channels or features, the last axis).
- **LSTM, GRU, SimpleRNN:** **Num Layers** stacks them (each but the last hands on every step), **Bidirectional** reads each both ways and joins the two, and **Return sequences** says whether the last layer gives every step or only the last.
- **BatchNorm:** **Momentum** is PyTorch's (0.1 means a batch counts for 10%), and the browser and the Python export agree on it.
- **A Reshape's -1** stays an open size when the model is built, as TF.js has it.

## Checked against TensorFlow.js
Each rule is tested against the real TensorFlow.js: for thousands of settings and input shapes, the shape, the weight count and whether the layer refuses must be the library's own. On the **Problems** tab, **Check with TensorFlow.js** builds your model in the TF.js worker (it does not train it) and compares every layer. A match shows **Shapes checked by TF.js** in the header until your next edit. A layer TF.js built differently shows TF.js's shape, marked **TF.js says**; the difference is written to a log in this browser only, and nothing is sent anywhere. If TF.js refuses a model the checker passed, you see TF.js's message and a note that the checker has a gap.

The check also runs when the question before training opens, since the worker is about to be used anyway.

## Try it
1. Load **Simple CNN (MNIST)** and delete the Flatten layer.
2. Reconnect MaxPool2D 2 to Dense 1. That connection turns amber; the last one turns red and says the model ends in 7 × 7 × 10 numbers.
3. Press **Insert Flatten** on the amber connection's ⚠. Both marks go and Dense 1 shows 3,136 numbers in.

See [Visual Model Builder](/docs/model-builder) and [Portable Projects and Scale to GPU](/docs/portable-projects).`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "portable-projects",
      title: "Portable Projects and Scale to GPU",
      description: "Write a model, its data and a Python runner into the project folder so the same design trains with PyTorch outside the browser, then bring the finished run back. What the Portable badge allows, and what it does not.",
      readTime: "7 min read",
      content: `## What it is
A **portable project** is a folder the Studio and a plain Python install both understand. The Model Builder writes the model you drew (as readable PyTorch code), the dataset it trains on (as Parquet files), a small runner (\`train.py\`, \`evaluate.py\`, \`predict.py\`) and a **run** waiting to be started. Training it with PyTorch can use a GPU the browser cannot, and the result comes back to the Studio as an ordinary run with its model.

It needs a project folder on disk, so it works best in Chrome, Edge and other Chromium browsers. In Firefox and Safari the same project downloads as a \`.dlway-project.zip\`.

## The Portable badge
The header of the Model Builder shows **Portable** or **Browser only · N**. It is worked out again on every edit, and the popover names each layer or setting that is in the way, with a **Select** button for the layer.

A design is portable when it uses only these layers: Input, Output, Dense, Flatten, Reshape (of a vector or sequence), Conv2D, MaxPool2D, AvgPool2D, GlobalAvgPool2D, LSTM, GRU, SimpleRNN (stacked and bidirectional), BatchNorm, LayerNorm, Dropout, ReLU, LeakyReLU, GELU, SiLU, Softmax, Sigmoid, Tanh, Add and Concatenate, with the loss and optimizer nodes (CrossEntropy, MSE, BCE; Adam, AdamW, SGD, RMSprop). A design is browser only when it has:
- the Bidirectional or TimeDistributed wrapper node, or an attention or transformer block;
- another kind of convolution or pooling than the ones above, Permute or RepeatVector, an embedding, a Lambda layer, spatial or alpha dropout, or a layer the browser does not build;
- a frozen layer, or an activation the portable format has no name for;
- a Hugging Face block, or a classical algorithm (scikit-learn): those have their own scripts.

The **Layers** rail can show only the portable layers. **Worth knowing** in the popover lists places where the browser does something other than what the canvas shows; those never make a design browser only.

## Scale to GPU
1. Choose **Scale to GPU** in the header (or **Train on this computer's GPU** in the Training settings, or **Open in Desktop (Scale to GPU)** in the command palette). If the design is browser only, the dialog lists what is in the way and stops.
2. The Studio asks for the project folder if it does not have it, and writes \`dlway.json\`, the design folder, the dataset version, the environment file and a pending run. Every file is read back before it counts as written, and a file you edited since is never overwritten without asking (**Keep mine**, **Replace** or **Keep both**).
3. It then opens \`dlway://open?project=<id>&run=<id>\` for DLWAY Desktop, which finds the folder by the project's id.
4. If nothing answers within a couple of seconds the dialog says **DLWAY Desktop didn't open** and shows the commands to run yourself:

\`\`\`
python -m pip install -r dlway/designs/<design>/pytorch/requirements.txt
python dlway/designs/<design>/pytorch/runner/self_check.py --design dlway/designs/<design>
python dlway/designs/<design>/pytorch/runner/train.py --run dlway/runs/<run> --device cuda
\`\`\`

Run them from the folder that holds \`dlway.json\`. \`self_check.py\` checks the generated model against the saved shapes before you spend time training.

## Coming back
Open the **Runs** tab and press **Check for new runs** (it also checks when the tab opens, and when you return to the browser). A finished run is imported only after the Studio checks it against the project: the design was not exported again, the model file is the one the run hashed, and its weights fit the layers exactly. A run that fails a check is listed with the reason and no model. A run still in progress, interrupted or never started shows in an **In the project folder** list; an interrupted run can be resumed with \`train.py --resume\`.

An imported run is a normal run: it can be evaluated, compared, explained and deployed. Its row says where it ran ("Browser", "RTX 3050 Laptop GPU · Desktop", "CPU · Python runner").

## Seeds
**Training → Seed** picks which rows are held out for validation when the data does not already say, and is the seed of an exported project's first run. It is recorded with every run. The browser does not seed its weight initialisation or shuffling, so a browser run records the seed but does not promise to reproduce from it.

## Two programs, one folder
- \`dlway.json\` carries a **revision**. If another program (the Desktop, say) wrote the project since the Studio read it, the Studio refuses to write and asks you to open it again, so nothing the other program wrote is lost.
- A project written by a **newer** format than the Studio understands is read-only: the Studio says so and leaves it alone. Older formats are migrated when they are read.
- The Desktop writes only inside \`dlway/runs/<its run>/\`.
- \`model.py\` is generated. Edits are kept, but they detach the design from the canvas: the next export asks whether to keep your file or replace it.

## What is left out
Neural networks only, and a table feeds the model flat vectors (a **Reshape** layer turns them into a sequence of steps for a recurrent layer). The PyTorch recurrent layers are written out to compute as TensorFlow.js does, step by step, so they are slower than PyTorch's own. No multi-GPU. The folder format is specified in \`docs/project-format.md\` in the repository. See also [Visual Model Builder](/docs/model-builder).`,
    },
  },
  {
    after: "quick-start",
    page: {
      slug: "studio-tour",
      title: "Studio Tour",
      description: "A map of the DLWAY Studio: the sidebar modules, how they hand work to one another, and the shared tools (command palettes, Job Centre, status bar) that appear everywhere.",
      readTime: "5 min read",
      content: `## One workspace, many modules
The Studio is a single page with an icon sidebar on the left. Each icon opens a module, and every module you have opened stays loaded in the background, so switching away and back does not lose open files, loaded datasets or a half-built chart.

## The sidebar, top to bottom
- **Projects:** create, open, rename and delete projects. See [Projects](/docs/projects).
- **Explorer:** the [Code Editor](/docs/code-editor). While it is open the sidebar adds three tools of its own: **Search** across files, [Source Control](/docs/source-control) and the [AI Copilot](/docs/ai-copilot).
- **Model Builder:** design a network on a canvas and train it. See [Visual Model Builder](/docs/model-builder).
- **Data Hub:** your dataset library. While it is open the sidebar adds **Database connections** and **PrepFlow**. See [Data Hub](/docs/data-hub) and [PrepFlow](/docs/prepflow).
- **Pipelines:** repeatable, schedulable runs. See [Pipelines](/docs/pipelines).
- **Research:** turn a paper into a runnable project. See [Research](/docs/research).
- **Dashboard:** charts, parameters and stories. See [Dashboard](/docs/dashboard).
- **Deployment:** try a model and export it. See [Deployment](/docs/deployment).
- **Fine-Tune:** continue training a model or write a LoRA script. See [Fine-Tuning](/docs/fine-tuning).
- **Settings and account:** appearance, compute, AI provider, spending limits and your account. See [Settings and account](/docs/settings-and-account).

An Extensions marketplace exists in the code base but is switched off in the sidebar.

## How the modules hand work to each other
Most of the Studio is about passing an artifact from one module to the next without exporting and re-importing it:
- A dataset loaded in the **Data Hub** is the active dataset for **PrepFlow**, the **Model Builder**, the **Dashboard** and the **Code Editor**.
- A PrepFlow graph can be materialized back into the Data Hub as a new dataset version, or reused as a step in a **Pipeline**.
- A model trained in the **Model Builder** is kept in the project and can be opened in **Fine-Tune**, **Deployment** or a **Pipeline** from the training run's summary.
- A pipeline can refresh the **Dashboard**, build a deployment package and open it in **Deployment**.
- **Research** generates ordinary project files, a Model Builder graph and Dashboard figures, so everything it makes is editable in the module that normally owns it.

The Project page can draw these relationships for you: its **Connections** card lists, for each item, what it was built from and what was built from it.

## Tools available everywhere
- **Command palettes:** the Code Editor has one (Ctrl+Shift+P, or ⌘⇧P on a Mac) and the Data Hub has its own (Ctrl+K). The Model Builder opens a layer search with Ctrl+K. See [Keyboard shortcuts](/docs/keyboard-shortcuts).
- **Job Centre:** imports, profiling, conversions, pipeline runs and Research figures run as background jobs. See [Jobs and notifications](/docs/jobs-and-notifications).
- **Status bar:** cursor position, language, indentation, the current git branch and the editor's error and warning counts.
- **Resource monitor:** live CPU, memory and GPU usage while a model trains, and the Model Builder's memory estimate.
- **Source control:** a git client that works offline, on the same files as the editor.

## Where your work is saved
A project is saved in your browser's own storage, or, in Chrome, Edge and other Chromium browsers, in a real folder on your disk. Either way the project's asset list is mirrored to a manifest, so a refresh does not lose anything. See [Projects](/docs/projects) and [Privacy and storage](/docs/privacy-and-storage).

## Where to go next
Follow the [Quick Start](/docs/quick-start) or work through the [tutorials](/tutorials), starting with [Train a Classifier in Your Browser](/tutorials/train-a-classifier-in-your-browser).`,
    },
  },
  {
    after: "studio-tour",
    page: {
      slug: "projects",
      title: "Projects",
      description: "How projects work in DLWAY: starting one from a template or a paper, where it is stored, the one-tab rule, and the Connections view that shows what was built from what.",
      readTime: "4 min read",
      content: `## What a project holds
A project keeps your files, datasets and their versions, PrepFlow workflows, model graphs and trained models, pipelines and their run history, Dashboard layouts and Research sessions together. The **Projects** view lists every project with its last-opened time and a summary of how many datasets, models and generated code files it contains.

## Starting a project
Choose **New Project** and pick one of:
- **TensorFlow.js + WebGPU:** a starter for in-browser training.
- **Python Data Science:** a \`main.py\`, a \`requirements.txt\` and a README.
- **React + TypeScript:** a small front-end starter.
- **From research papers:** opens the [Research](/docs/research) module and creates the project from the paper's experiment.
- **An empty project.**

## Where a project is stored
- **In your browser:** every browser can do this. The project is saved in the browser's own storage and comes back when you reopen the Studio in the same browser. It is not a folder you can see in a file manager.
- **In a folder on your disk:** Chrome, Edge, Brave and other Chromium browsers can save a project to a real folder you choose. DLWAY keeps a \`.dlway/project.json\` manifest next to your files so the asset list survives a refresh. Firefox and Safari do not support this, and the Studio says so when you try.

If a folder-backed project's folder is deleted from your computer, opening the project uses the copy kept in the browser.

## One tab at a time
Only one browser tab may have a project open for editing. If you open the same project in a second tab, that tab shows a blocking dialog instead of the Studio, because two tabs holding stale copies of the same project would overwrite each other's edits. Use **Work here instead** in the blocked tab to ask the other tab to let go, or simply close the first tab. The lock is released automatically when a tab closes or crashes.

## Seeing how things connect
Open a project card's **Connections** to see every item in the project and what it is wired to: for each dataset, model or generated file, the items it was built from and the items built from it. Use it to answer questions like "which dashboard depends on this cleaned dataset?" before you change or delete something.

## Renaming and deleting
Rename a project from its card. Deleting asks for confirmation, and removes the project's files and its records.

## Storage
The **Storage** tab beside **Projects** shows where the space goes. At the top, how much of the browser's allowance is used (with a warning at 80%) and a button to ask the browser to keep this data. Below, one bar for each module, largest first, so the module taking the most is the first one you see; each file is counted once, in the first module that uses it, so the bars add up to the project's total. Choose a module to list exactly what is in it, largest first.

Every item shows two sizes: what it **holds**, and what deleting it **frees**. They differ when a file is shared: a copy of a dataset uses the same file, so deleting one of the two gives nothing back until the other goes too, and the row says which it shares with. Delete asks the module that owns the item to do it, names what refers to it first ("used by the pipeline Weekly refresh"), and shows what it will give back. A pipeline's run history can be trimmed to its newest runs, and a dataset's older versions removed (the current, pinned, recent and used ones always stay, and the confirm step names each one that stays and why). A package a pipeline built is listed under Deployment with its targets and the model it came from; deleting it says that files you already downloaded from it, and anything you published, keep working. **Unused files**, which nothing in the project names, are listed as one item you can delete. Sizes of files are exact; records such as a pipeline's runs are measured as saved text, so those are about.

Under the bars for this browser, a list says what the total is made of: this project, the **downloaded models**, **downloads kept in pieces**, **training checkpoints**, the files of **other projects**, and what is left, which is the app's own files and databases. A file you download (a Kaggle or Hugging Face dataset, a link) is saved in the browser first, so a dropped connection carries on, and the dataset is built from it. It is removed once the dataset is in your library, but one whose import was cancelled or failed is kept, for a day (a stopped download for a week), so trying again does not download it again. It belongs to no project, so it never appears among a project's items; the **Downloads kept in pieces** card lists each with its size and a Delete.

Encoder models the browser downloaded for a head are listed apart, since they belong to the whole browser and not to one project: delete one and it is downloaded again the next time it is needed. You can look at another project's storage here, and delete only from the project that is open. Your own files and the Studio's small bookkeeping records are shown with a lock and are not deleted from here.

## Switching projects safely
If a pipeline is running when you switch projects, the Studio asks before leaving, because pipeline runs belong to the project that started them. See [Running pipelines](/docs/pipeline-runs-and-schedules).

## Related
- [Privacy and storage](/docs/privacy-and-storage) explains what leaves your machine and when.
- [Source Control](/docs/source-control) tracks the project's files with git.`,
    },
  },
  {
    after: "projects",
    page: {
      slug: "jobs-and-notifications",
      title: "Jobs and Notifications",
      description: "Imports, profiling, conversions, pipeline runs and Research figures run as background jobs. Learn to read the Job Centre, retry or cancel work, and get alerts when something finishes.",
      readTime: "3 min read",
      content: `## What runs as a job
Long work does not block the interface. These run as jobs: dataset **imports**, archive **extraction**, format **conversion**, **profiling**, **transforms**, **exports**, storage **clean-up** and **sync**, pipeline **steps** and Research **figure** generation.

Jobs are durable: they are saved, so a reload does not forget a queue. They still only run while the Studio is open in a tab. Closing the browser pauses everything; nothing runs on a server.

## Reading the Job Centre
The Job Centre has a summary rail and the queue as a ledger. A job is in one of five states: **running**, **queued**, **failed**, **cancelled** or **done**. Running jobs are listed first, then queued, failed, cancelled and done. The rail shows counts, how many workers are busy, bytes processed and the current throughput. Pipeline steps are grouped under the run they belong to, so a ten-step run is one row.

## Controlling the queue
- **Cancel** stops a running or queued job. Cancelling a pipeline row cancels the whole run.
- **Retry** runs a failed job again. The attempt counter advances, and the failure's diagnostic stays visible so you can see what changed.
- **Pause queue** stops new jobs from starting; **Resume** lets them continue. Use it before a heavy training run or while you reorganise a dataset.
- Queued imports can be **prioritised** or **removed** without touching anything that is already running.

## Notifications
While the Studio is on screen, results appear as in-app toasts. Because jobs only run while a tab is open, the useful extra signal is an alert while that tab is in the background. Under **Settings → Notifications** you choose:
- **Desktop alerts**, with an option to send them only when the Studio is in the background.
- **Which outcomes to announce:** finished jobs and pipeline runs, and failed ones (a run held at a quality gate, or finished with a warning, counts with the failures).
- **A webhook**, which your browser calls itself when a job finishes or fails. Nothing goes through the DLWAY server.
- **A minimum duration:** jobs and runs shorter than this are skipped, so quick work does not interrupt you.

Housekeeping jobs (clean-up and sync) never notify, and a pipeline raises one alert when the whole run ends instead of one per step. After a reload, jobs that were already finished are not announced again.

## When a job fails
Open the failed row for its diagnostic. A damaged archive, an unreachable URL and an unsupported format all say so in plain words. Fix the cause and press **Retry**. If the failure is a storage problem, see **Storage** in [Profiles, versions and lineage](/docs/profile-versions-lineage).`,
    },
  },
  {
    after: "browser-requirements",
    page: {
      slug: "keyboard-shortcuts",
      title: "Keyboard Shortcuts",
      description: "Every default shortcut in the Studio: the editor and workspace keys you can rebind, plus the canvas keys shared by the Model Builder, PrepFlow and Pipelines.",
      readTime: "3 min read",
      content: `## Reading this page
Shortcuts are written for Windows and Linux. On a Mac, use ⌘ in place of Ctrl and ⌥ in place of Alt. The Studio shows the right key for your system next to each command.

## Workspace shortcuts
These are the defaults you can rebind under **Settings → Keyboard shortcuts**:
- **Ctrl+S:** save the current file
- **Ctrl+W:** close the current tab
- **Ctrl+Shift+R:** run the current file (⌘R on a Mac)
- **Ctrl+Backtick:** show or hide the terminal
- **Ctrl+Shift+P:** open the command palette
- **Ctrl+Shift+E:** open the Explorer
- **Ctrl+Shift+F:** search across files
- **Ctrl+Shift+G:** open Source Control
- **Ctrl+Shift+A:** open or close the AI Copilot
- **Ctrl+,:** open Settings

## Editor shortcuts
- **Ctrl+Backslash:** split the editor
- **Ctrl+F:** find in the file
- **Ctrl+G:** go to a line
- **Ctrl+/:** comment or uncomment
- **Shift+Alt+F:** format the document
- **Alt+Z:** toggle word wrap
- **Ctrl+Shift+M:** toggle the minimap
- **Ctrl+Shift+L:** toggle line numbers

## Rebinding
Open **Settings → Keyboard shortcuts**, choose a command and press the keys you want. Use the reset control to put the defaults back.

## Canvas shortcuts
The Model Builder, PrepFlow, Pipelines and the Data Hub's data model share the same pointer tools and clipboard keys:
- **V:** Select tool. Dragging on empty canvas draws a box around what it touches.
- **H:** Hand tool. Dragging moves the canvas, and Shift-drag still draws a selection box.
- **Space** (held) or the **middle mouse button:** move the canvas with the Select tool active.
- **Shift-click:** add a layer, step or node to the selection or remove it.
- **Ctrl+A:** select everything.
- **Ctrl+C, Ctrl+X, Ctrl+V:** copy, cut and paste the selection. A copy is plain text, so it can be pasted into another project or kept in a file.
- **Ctrl+D:** duplicate in place (Model Builder).
- **Ctrl+K:** open the layer search in the Model Builder; add a layer by typing its name.
- **Ctrl+Z and Ctrl+Shift+Z:** undo and redo in the pipeline editor.

The tool you pick is remembered.

## Data Hub
- **Ctrl+K** opens the Data Hub's own search to find a dataset by name, tag or column name.

## AI Copilot
Type **/** in the Copilot's message box to open the slash-command list. See [AI Copilot reference](/docs/copilot-agent).`,
    },
  },
  {
    after: "source-control",
    page: {
      slug: "remote-compute",
      title: "Remote Compute",
      description: "Attach a Kaggle notebook or a Jupyter server to run Python and native model training on bigger hardware, and understand exactly what is sent, what is shared and what the limits are.",
      readTime: "6 min read",
      content: `## Why attach a kernel
By default Python runs on **your own compute**: this device, in the browser tab (Pyodide). That covers NumPy, pandas and scikit-learn work, but native PyTorch or TensorFlow, large installs and heavy training need a real Python environment. You can attach a **Jupyter** server, including a **Kaggle** notebook, and the Studio routes its Python through it. Nothing is attached unless you choose to, and with no kernel attached everything keeps running in the browser.

## Connecting
1. Sign in to DLWAY.
2. Open the **Where Python runs** menu at the top of the Studio (it says **Your own compute**) and pick Kaggle, Colab or Jupyter server, or open **Settings → Compute**. Paste the server URL.
3. The Studio reuses the first running kernel, or starts the server's \`python3\` kernel if none is running. There is no kernel picker yet.

### Kaggle
Start a Kaggle notebook session and keep it running, open **Run → Kaggle Jupyter Server**, and copy the **VS Code Compatible URL** (not the Colab-compatible one). Treat the URL as a credential: it expires when Kaggle ends the session, and detaching DLWAY does not stop the Kaggle session or its quota use. Kaggle marks this feature experimental, so its behaviour can change independently of DLWAY.

### Any Jupyter server
A compatible server needs token or query authentication, the Kernels REST API, the Contents API and the kernel WebSocket endpoint. Project sync additionally needs a writable Contents API. A Jupyter server configured as a Colab local runtime is still a standard Jupyter connection and can work if it permits the DLWAY origin.

## What runs on the kernel
All routed Python surfaces share one kernel, one namespace, one set of installed packages and one working directory:
- Editor \`.py\` files, the terminal's Python and REPL, and pip
- Editor \`.ipynb\` Run: code cells execute in order and stream to the terminal
- Copilot's \`run_python\` tool
- **PrepFlow:** the graph is generated as native pandas and scikit-learn Python, executed remotely, and returned to the usual previews and materialize flow
- Pipeline **Run code** steps written in Python
- **Model Builder Train:** you choose browser TensorFlow.js or native TensorFlow and scikit-learn on the kernel

JavaScript, TypeScript and TensorFlow.js always stay in the browser.

### Generated files
Model Builder and PrepFlow do not translate JavaScript into Python. Their saved graphs are the shared description: the browser target lowers a graph to TF.js, and the Jupyter target lowers the same graph to Python. The generated files appear in the editor as \`generated_model.py\` or \`generated/prepflow.py\` next to \`requirements-remote.txt\`. A generated script checks its imports and installs only the packages that are missing from the kernel.

Generated files never contain your dataset or a token. The Studio injects the current rows only into the transient execution request. If you run a generated Model Builder script elsewhere, it can read \`DLWAY_DATASET_PATH\` (CSV, JSON, JSONL or Parquet); a generated PrepFlow script reads \`DLWAY_PREPFLOW_INPUT\`.

## What is sent, and who can see it
- A **public HTTPS** server is reached through DLWAY's authenticated relay, because browser CORS and WebSocket origin checks usually reject third-party web editors. In this mode your credential, your code, synced files and pulled content pass through DLWAY's backend while a request is processed. The relay refuses private, loopback, link-local and cloud-metadata addresses.
- A **local or private** server is reached directly from your browser and must explicitly allow the DLWAY origin.
- Connection details are kept only in the current tab's session storage. **Switch to your own compute** removes them.
- A remote kernel can execute arbitrary code and reach whatever its account can reach. Connect only servers you trust.

## Syncing project files
With **Sync project files** on, a Python run first uploads changed editor text (and known deletions) to \`.dlway/<project-name>\` on the server and switches the kernel's working directory there. Uploads happen when code runs, not when you save. \`.git\` and \`node_modules\` are skipped. A run fails before it starts if more than 300 files or 4 MB of changed text would have to be transferred.

Remote edits are kept while the matching local file has not changed. Connecting, restarting, switching projects or reloading the tab clears the Studio's change cache, so the next run republishes current text. Distinct project names avoid collisions, because names are sanitised for the path.

**Save to project** pulls one text file back: enter its exact path from the Jupyter Contents root (usually starting with \`.dlway/<project-name>/\`). It is limited to 4 MB and overwrites the project file at that path without asking. Binary files and folders cannot be pulled yet.

## Stopping, restarting and disconnecting
- **Stop** interrupts the shared kernel. This can also interrupt work you started from the provider's own page.
- **Restart kernel** clears Python memory and the sync cache. It does not delete remote files, uninstall packages, end the provider session or release quota.
- **Switch to your own compute** detaches DLWAY without shutting the kernel down.
- The kernel runs **one request at a time**. If the editor, Model Builder, PrepFlow, Copilot or a pipeline asks while it is busy, the new request is rejected with a busy message instead of replacing the running one.
- A dropped connection reports the run as disconnected and tries to find a usable kernel for the next run. Code is never retried automatically, because it may already have had side effects. Reconnecting does not guarantee the same in-memory state.
- Reloading the same tab restores the connection; a new tab or a later browser session does not.

## Limits
- A normal execution streams for up to 120 seconds, and relayed requests are capped at 290 seconds. Provider code may keep running after the stream is lost, so long training should use the provider's own jobs and checkpoints.
- \`input()\` is disabled.
- Streams, plain-text results and PNG images are shown. Widgets, HTML and other rich output are not.
- \`.ipynb\` Run executes code cells as a batch and does not write results back into the notebook.
- There is no remote shell, file browser, GPU provisioning or scheduler.
- PrepFlow image transforms that read browser-only media cannot run on a hosted kernel, and the run refuses with a list of the affected steps. Model Builder refuses media-reference image manifests remotely too; materialize the images to numeric features first, or train in the browser.

## Related
[Visual Model Builder](/docs/model-builder), [PrepFlow](/docs/prepflow), [Training and metrics](/docs/training-metrics) and [Privacy and storage](/docs/privacy-and-storage).`,
    },
  },
  {
    after: "data-hub",
    page: {
      slug: "importing-data",
      title: "Importing Data",
      description: "Every way to bring data into the Data Hub: files, folders, URLs and pasted text, the supported formats, parse options, duplicate handling and the size limits to know.",
      readTime: "6 min read",
      content: `## The Add data wizard
Choose **Add data** in the Data Hub to open a full-screen wizard with four steps: **Source** (where the data lives), **Files & parse** (pick what to attach and review parse options), **Structure** (only when a folder with a complex layout is detected) and **Confirm** (name, collection and visibility). The wizard can also open straight on a source's file step from the library's Kaggle and From URL buttons.

You can also drop files or a folder onto the library, use **Add files**, **Add folder**, **Import from URL**, or **Connect database** from the toolbar.

## Sources
- **Files:** one or many files from disk.
- **A folder:** loaded as one structured dataset. DLWAY looks at the paths and suggests a layout. See [Folders and structure](/docs/folders-and-structure).
- **A URL:** a public address to a file. Invalid URLs, unsupported protocols and HTTP errors such as 404 show a visible error and keep the confirm button disabled.
- **Kaggle** and **Hugging Face:** see [Kaggle and Hugging Face](/docs/kaggle-and-huggingface).
- **Cloud buckets:** Amazon S3 and S3-compatible stores, Google Cloud Storage and Azure Blob Storage, read straight from your browser. See [Cloud buckets](/docs/cloud-buckets).
- **A live database:** see [Database connections](/docs/database-connections).

## Supported formats
The format is detected from the file's extension and its content.
- **Tables:** CSV, TSV, pipe-separated (PSV), fixed-width text, JSON, JSON Lines, Excel (.xlsx, .xls, .xlsm, .xlsb), Parquet, Arrow and Feather, Avro, Apache ORC, SQLite, Stata, SAS (.sas7bdat) and MATLAB files up to v7.2
- **Scientific and array data:** HDF5, NetCDF, NumPy (.npy, .npz), SafeTensors, ONNX models, TFRecord, NIfTI and DICOM
- **Geospatial:** GeoJSON, TopoJSON, KML, KMZ and GeoTIFF
- **Documents:** PDF, Word (.docx), Rich Text, Markdown, HTML, EPUB, XML, plain text, and subtitle files (SubRip and WebVTT)
- **Images, audio and video:** common image formats including HEIC, TIFF and SVG; WAV, MP3, FLAC, OGG, Opus, M4A and AAC; MP4, WebM, MKV, MOV and AVI
- **3D:** PLY, OBJ, STL, glTF and GLB
- **Annotations:** COCO, YOLO, Pascal VOC and LabelMe
- **Archives:** ZIP, TAR and gzip, whose contents become datasets of their own

Documents, media, images and meshes are imported as a table of metadata, one row per file. For example, an MP3 and an MP4 each become a one-row table with duration, sample rate and channel information, and a PDF becomes one row per page with its text and an OCR flag. Video support reads container metadata; there is no playback or frame extraction.

**Read scans and pictures.** When pages of a PDF are scans without usable text (including archive scans that carry someone else's invisible OCR layer), the dataset's preview offers **Read them with OCR**: they are read on this device into a new version, with an **ocr_confidence** column; the PDF itself is kept as it was. A picture, or a folder of pictures, offers **Read with OCR**, which writes a new text dataset with one row per picture. The languages are the ones chosen in Settings → Research. Check numbers read this way against the original.

## Parse options
For delimited and similar text files you can adjust how the file is read before confirming: the **delimiter**, whether the first row is a **header**, the **text encoding** (including UTF-16) and whether to read every column as **text** instead of guessing types. Your choices are saved with the dataset and carried into profiles, bundles and re-imports.

Large delimited files (over about 2 MB) are read with a streaming parser. It requires UTF-8, a header in the first row and double quotes, and it infers column types; the delimiter remains editable, and the import screen tells you when these rules apply.

## Duplicates
Each file is hashed before it is stored and compared with what the project already holds. If it is a duplicate, you choose:
- **Keep copy:** import it as a new dataset.
- **Link it:** create the dataset over the existing stored bytes, copying nothing.

## Previews come first
Importing opens the dataset's preview. Full profiling is optional: choose **Profile dataset** when you want statistics. Small CSV, TSV and PSV tables use a bounded in-memory path; larger and native formats are read by DuckDB. The bundled Iris sample is available for trying things out.

## Stored but not read
Python pickle files (.pkl, .pickle, .pt, .pth, .joblib) are stored but never opened, because loading a pickle can run arbitrary code. Convert the contents to SafeTensors or NumPy first. ONNX models are previewed (their structure is shown) but not loaded as a table.

## Limits to know
- Formats DuckDB cannot read natively are parsed in memory with a bounded path: **16 MB or 200,000 rows**. For larger data, convert to Parquet first.
- Some Transform steps work only on the bounded preview. SQL and native formats support much larger tables.
- A random split of a folder dataset treats each file as a sample. Use grouping or folder rules to keep an image with its label.
- Cloud object-store imports (S3, GCS, Azure) and shared dataset visibility are not available.

## After you import
Open the dataset to see its [profile, versions and lineage](/docs/profile-versions-lineage), clean it in the [Transform window](/docs/transform-window), or send it to [PrepFlow](/docs/prepflow).`,
    },
  },
  {
    after: "importing-data",
    page: {
      slug: "database-connections",
      title: "Database Connections",
      description: "Connect PostgreSQL, MySQL, MongoDB, Snowflake, BigQuery, SQL Server, Redshift, REST APIs and vector stores, browse tables, import live or as a snapshot, and control whether pipelines may write.",
      readTime: "6 min read",
      content: `## Open the Connections screen
In the sidebar, open the **Data Hub** and then **Database connections**. The screen shows a connector catalogue and your saved connections. You can also choose **Connect database** from the Data Hub toolbar.

## Supported engines
- **PostgreSQL**, **MySQL** and **SQL Server**: relational SQL
- **Amazon Redshift**: a Postgres-compatible warehouse
- **Snowflake** and **Google BigQuery**: cloud warehouses
- **MongoDB**: a document store; collections appear alongside tables
- **REST / GraphQL API**: an HTTP endpoint that returns JSON records
- **Vector databases**: Pinecone, Qdrant and Chroma

A few connection options are not supported yet and the form says so: SSH tunnels, and IAM authentication for connectors that offer it.

## Creating a connection
Choose an engine, fill in its fields, and use **Test** before saving. The fields depend on the engine:
- **PostgreSQL, MySQL, SQL Server, Redshift, MongoDB:** host, port (defaulted for you), database, schema, user and password, or a connection string, plus an SSL switch.
- **Snowflake:** account, warehouse and role, with a user and password or key.
- **BigQuery:** project, dataset, location and a service-account JSON key.
- **REST / GraphQL API:** a base URL, the path to the records in the JSON response, a pagination style (none, offset or page) and an authentication mode (none, bearer token, custom header or basic).
- **Vector databases:** the provider (Qdrant, Chroma or Pinecone), a collection and a namespace. Tables, views and collections are then discovered and listed; **Re-discover tables** refreshes the list.

## How credentials are protected
Connection secrets are encrypted at rest with AES-256-GCM on the server and are redacted from error messages. Rows travel to the browser as Apache Arrow. Connecting is something you ask for: nothing is queried until you browse or import. The server refuses private, loopback and cloud-metadata hosts by default; an operator can opt in to private-network hosts with the \`DB_CONNECT_ALLOW_PRIVATE_HOSTS\` setting.

## Browse, then import
Select a connection to browse its tables and preview rows. When you import a table you choose how the data is held:
- **Live:** the dataset stays bound to the table and reads from it. The preview is limited (the first rows) and is clearly marked as a preview. Transform needs a snapshot, because it refuses to treat a 200-row preview as the whole table.
- **Snapshot:** a complete copy of the table is stored as a dataset version. Snapshots are read in batches by key and are capped at **25,000 rows**; a truncated copy is labelled as partial.

A table can be imported both ways. A saved connection remembers which tables you have imported and how, and reconnects the live binding after a reload. Imports made before complete table references were saved may need re-importing to reconnect.

Key-based batch reading is not a repeatable-read transaction. Sources that fall back to offsets carry a weaker consistency warning.

## Letting pipelines write
Reading a table into a pipeline is always allowed. **Writing is off until you turn it on**, per connection, under that connection's **Writes** settings, and the server enforces whatever is saved. Choose one of five modes:
- **Off:** pipelines can read but never write.
- **Ask each time:** a run that writes stops and shows what it is about to do. You approve with a click; replacing a whole table makes you type the table's name.
- **Type to confirm:** every write needs the table's name typed out.
- **Dry run first:** the write is tried inside a transaction and rolled back, and you see exactly what would be added, changed and removed. Only those rows can then be applied.
- **Auto:** writes without asking, only to the tables you list and only up to the row limit. For scheduled runs nobody is watching.

The same screen lists a **write log** of what pipelines have done on this connection: table, kind of write, status, whether it was a dry run, how many rows, how it was approved and when. See the Write to Database step in [Pipeline steps](/docs/pipeline-steps).

## Tips
- Use a read-only database user for connections you only browse.
- Combine a database refresh step with an upsert step in a [pipeline](/docs/pipeline-runs-and-schedules) to load only rows that changed.
- Live SQL Server, Snowflake, BigQuery and vector connections have adapter-level tests, but have not all been exercised against real accounts. Report anything unexpected.`,
    },
  },
  {
    after: "database-connections",
    page: {
      slug: "kaggle-and-huggingface",
      title: "Kaggle and Hugging Face",
      description: "Search, preview and import datasets from Kaggle and Hugging Face, understand how credentials are stored, and choose between importing Parquet splits and linking them live.",
      readTime: "4 min read",
      content: `## Kaggle
### Connect your account
Open **Import from Kaggle** (from the Data Hub toolbar or the Add data wizard). The first time, choose **Connect your Kaggle account** and paste a Kaggle API token. Older username-and-key credentials still work: enter the username and key in the two fields. DLWAY tests the credential, shows **Connected as** and keeps the result of the last check. The credential is encrypted on the server and is never sent back to the browser; you must be signed in to DLWAY to use it.

### Search, preview, attach
Search for datasets by keyword, or paste a kaggle.com/datasets URL or an \`owner/slug\`. Pick a result to see its files, licence and size before attaching. Choose **Attach from Kaggle** to download the files into your project.

If the download is a ZIP, its contents are extracted. Every file inside becomes its own dataset, and each one keeps its Kaggle provenance. The confirmation step names the children it will create.

### Keeping up to date
Datasets remember where they came from. A [pipeline](/docs/pipeline-steps) can follow a Kaggle dataset with **Refresh from Kaggle**, which downloads only when Kaggle has a newer version.

## Hugging Face
### Find a dataset
Choose **Add from Hugging Face**, search for a dataset (press Enter), or paste a huggingface.co/datasets URL or \`owner/name\`. Pick a dataset to see its splits before adding it. Public repositories need no token. For private or gated datasets, enter a token that starts with \`hf_\`.

Where the token lives: it is sent only to huggingface.co as an authorisation header, never to the DLWAY server, and never stored in job records, bundles or logs. **Remember on this device** (the default) keeps it in the browser's storage so it survives a reload; untick it to keep the token in memory for the session only.

### Import or link
You can add a Parquet split two ways:
- **Import:** stream the file into the project's browser storage. It is never fully buffered in memory, so large splits are fine.
- **Link (remote):** attach the split as a live reference. Queries read only the byte ranges they need over HTTP, so nothing large is downloaded up front.

If the Hub has converted only part of a dataset to Parquet, DLWAY says the rows available are a subset. For gated datasets you must first accept the terms on huggingface.co.

Imported and linked datasets show their Hugging Face provenance, and an **up-to-date** check compares them with the upstream commit.

## Models
Hugging Face also supplies pretrained models for [Deployment](/docs/deployment) (run in the browser through transformers.js) and for [Fine-Tuning](/docs/fine-tuning). Searching models works without signing in.

## Privacy
Searching and downloading contacts Kaggle or Hugging Face; that is the only time these imports touch the network. See [Privacy and storage](/docs/privacy-and-storage).`,
    },
  },
  {
    after: "kaggle-and-huggingface",
    page: {
      slug: "cloud-buckets",
      title: "Cloud Buckets",
      description: "Read files from Amazon S3, Cloudflare R2 and other S3-compatible stores, Google Cloud Storage and Azure Blob Storage straight from your browser: connect, browse, download or query Parquet in place, check for updates, and export back.",
      readTime: "6 min read",
      content: `## How it works
Your browser talks to the bucket directly. Nothing passes through DLWAY's server: the key you give is used on your device to sign or authorise each request, and is sent to the store and nowhere else. Open **Add data → Cloud bucket** (or paste an \`s3://\`, \`gs://\` or \`az://\` link into **From URL**, which hands it over).

## Connecting
- **Amazon S3, Cloudflare R2, MinIO, Backblaze B2, Wasabi, DigitalOcean Spaces:** the bucket, an access key id and its secret (plus a session token for temporary keys). Leave the store address empty for Amazon S3. You do not need to know the region: when Amazon refuses the one in the form, DLWAY finds the right one. For any other store, give its address.
- **Google Cloud Storage:** three ways in. **Public bucket** needs no key. **Access token** takes the output of \`gcloud auth print-access-token\`; it lasts about an hour, and DLWAY asks for a new one when it runs out. **HMAC key** uses Google's S3-compatible interface.
- **Azure Blob Storage:** the storage account, the container and a SAS (paste the whole SAS link and the form fills in). Make the SAS for the container with **Read** and **List** only, HTTPS only, and an expiry. A public container needs no SAS. DLWAY never asks for the account key.

Use a key that may only read what you want to bring in. **Remember on this device** (the default) keeps it in this browser's storage; untick it to keep it for this session only. An S3 secret is kept as a key that can sign but cannot be read back out.

## When the bucket says no: CORS
A web page may only read another site's answer when that site allows it. A bucket has to name DLWAY's address in its CORS rule (Azure: on the storage account's Blob service). When it does not, DLWAY shows the exact rule to paste, filled in with this site's address, and the command that applies it. Reading needs \`GET\` and \`HEAD\`; writing also needs \`PUT\`. Google's JSON interface (public buckets and access tokens) needs no rule at all.

If you cannot change the bucket, DLWAY also shows the command to download the folder with the provider's own tool (\`aws s3 sync\`, \`gcloud storage cp\`, \`az storage blob download-batch\`); then drop the folder into the Data Hub.

## Picking and bringing in
Browse by folder, tick files, or tick a folder to take everything under it (up to 100,000 files). A folder keeps its layout, so a COCO, YOLO or image-folder dataset is recognised as when you drop it from disk.
- **Download** copies the files into this browser in 8 MB parts, so a dropped connection resumes. One CSV, TSV or PSV file up to 64 MB first shows its parse options (delimiter, header row, a preview).
- **Query in place** (Parquet only) copies nothing: each query reads only the parts of the files it needs. A folder of Hive partitions (\`year=2025/month=1/\`) is read as one table with its partition columns. Private S3 files are read by the data engine itself, which needs the secret: tick **Allow query in place** when you connect. One private S3 connection is read at a time.

## Keeping up to date
A dataset from a bucket shows where it came from in its top bar. **Check for updates** lists the bucket again and says what changed, was added (in a folder you took whole) or was removed. **Pull** makes the next version and downloads only what changed. A pipeline can follow one file with **Refresh from bucket**, which downloads it only when its tag (ETag) changes.

## Writing back
Writing is off until you turn it on for a connection (**Connections → Cloud storage → Allow writing…**), optionally limited to one folder. Then:
- **To a bucket…** in the library writes the selected datasets as their original files, as Parquet, or as one .dlway bundle.
- The pipeline step **Save to bucket** saves what a pipeline made.

Nothing is ever deleted, and nothing is written over unless you choose **Replace**. By default an export stops, having written nothing, when a name is taken, and each file is sent so that the store itself refuses to write over one that appeared in the meantime.

A write is never sent twice. Each file carries a note of who wrote it: the run and the step (or "export"), and a fingerprint of its content, as the object's metadata (\`dlway-write\`, \`dlway-step\`, \`dlway-run\`, \`dlway-sha256\`). The project also keeps a list of what it sent. When a run stops part-way and you run it again, or a scheduled run's output has not changed, a file that this same step already put there with the same content is left as it is, and the step says *Nothing new to save* or *already there from this step, not sent again*. That file is not numbered and is not a reason to stop. A file someone else wrote under that name, or different content, still follows the rule you chose. If the browser was closed during a save, the run's history names the files that step had sent.

On S3, the browser can read that note only if the bucket's CORS rule exposes it. The rule DLWAY suggests for writing does this. Without it, the project's own list is used instead.

## Not supported
Requester-pays buckets, objects encrypted with a key their owner keeps (SSE-C), S3 directory buckets, and archived objects (Glacier, Azure's Archive tier) until they are restored. Each is named when it is met. Downloading costs the bucket's owner transfer fees; sizes are shown before anything starts.`,
    },
  },
  {
    after: "cloud-buckets",
    page: {
      slug: "profile-versions-lineage",
      title: "Profiles, Versions and Lineage",
      description: "What the Data Hub knows about a dataset: its column profile and quality checks, schema roles and constraints, version history with diff and rollback, a lineage graph, storage usage and portable bundles.",
      readTime: "7 min read",
      content: `## The library
The Data Hub opens on a **dataset library**. Search by dataset or column name (Ctrl+K), switch between grid and list, sort, tag datasets, group them into collections, and archive or delete in bulk. Archive hides a dataset and keeps its history; deleted datasets go to a trash from which they can be restored. **Select all**, then Delete, moves every dataset in view to the trash in one step, and **Delete forever** from the trash removes them together and shows how far it has got ("Deleting 120 of 240…"). Smart collections filter on properties such as format or tags.

Opening a dataset shows tabs: **Preview**, **Columns**, **Files** (for folder datasets), **Versions** and **Lineage**, with the schema editor one click away.

## Profile
Profiling is optional and starts when you choose **Profile dataset**. It reports for every column the type, the number of missing values, the exact number of distinct values and the distribution, plus data-quality findings and the strongest **correlated columns**. Results are saved per dataset version and reused until the data changes.

How much is shown automatically when you open a dataset is a setting: **Settings → Data and pipelines → Data Analysis** can be Off, Quick (compact charts and key statistics) or Complete (full statistics and larger charts).

If a snapshot holds only the first rows of a bigger source, the profile says so ("a partial copy").

## Schema, roles and constraints
The **schema editor** records what each column means, separately from its storage type.
- **ML roles:** target, feature, ignore, id, group, timestamp or unresolved. DLWAY suggests roles from column names and statistics (for example, an \`_id\` column becomes id, a column called \`label\` becomes the target). Apply every suggestion with one click or override each one. Roles belong to the dataset, not a version, because they describe intent.
- **Type changes:** preview a conversion before applying it. The preview reports values that would be out of range.
- **Constraints:** a range (min and/or max), a uniqueness rule or a not-null rule per column. Each is re-checked against every new version, and the editor shows the violation count.
- **Leakage check:** once a target is set, features that predict it suspiciously well are flagged. For a categorical target it measures how often the majority class within each feature value is right; for a numeric target it uses correlation.
- **Hashing a column** replaces values with their one-way SHA-256 hash, useful for removing identifiers.

Constraints saved here are also what the [Validate data](/docs/pipeline-steps) pipeline step checks.

## Versions
Every dataset has a version history. A new import starts at v1, and each transform, re-import or pipeline output adds a version. The **Versions** tab lists them with who made them and how, lets you compare any two with a **diff**, and offers three actions:
- **Go back** to an earlier version, or switch to a later one. The dataset simply moves there: nothing is copied or deleted, and your next change starts from it.
- **Delete** a version, or every version after the one you went back to. This is permanent, and you are told first what still uses them.
- **Pin for training** to record the version training should read. A new version never replaces a pin silently.

## Lineage
The **Lineage** tab draws what a dataset came from and what was built from it. **Dataset level** shows datasets, recipes, models, dashboards and pipelines; **Column level** traces individual columns through recipes. Stale dependents, items built from a version that has since been replaced, are highlighted so you know what to refresh.

## Storage
**Local Storage** shows how much of your browser's quota the project uses and lists every stored file. You can delete a file, remove files that no dataset references any more, view the background job history, and reconcile the newer per-project transform storage. Cleanup shows what it will remove and keeps the content that current and historical versions still need.

## Bundles: moving datasets between projects
**Export bundle** packages datasets and their versions into one archive, including parsing choices, so an imported copy keeps its version numbers and profile settings. Choose which versions to include (a bundle holds at most 4 GB) and where to save: **Downloads** (built in memory, so very large bundles may fail) or a **project folder** (streams to disk). Importing a bundle restores the datasets in another project.

For folder datasets you can also export a **manifest** (one row per file) as CSV, JSONL or Parquet. See [Folders and structure](/docs/folders-and-structure).`,
    },
  },
  {
    after: "kaggle-and-huggingface",
    page: {
      slug: "working-with-slow-internet",
      title: "Working with Slow Internet",
      description: "Big downloads that carry on after a dropped connection, a Data saver mode for connections you pay for by the megabyte, a meter of what a tab has downloaded, and pausing long work on a low battery.",
      readTime: "5 min read",
      content: `## Downloads that carry on
A Hugging Face import and a Kaggle import are fetched in **parts** of 8 MB, each written to this browser's file storage as it arrives, with a record of how far it got. If the connection drops, the import **waits and carries on by itself** when it is back (it retries after 1, 2, 4 … up to 60 seconds, or as soon as the browser says it is online). If the tab is closed, the browser is killed or the power goes, importing the same dataset again **carries on from the last whole part** instead of starting the file again. A Hugging Face download that was running is **held** when the page comes back, rather than failed or started again by itself: press **Resume** on its notice (bottom right) or in Data Hub → **Jobs**, and it carries on from the last whole part. Other background jobs that were running come back as failed, "Interrupted by reload", with **Retry**; a job started from files you dropped is not kept across a reload, since the files are not.

What it checks: a file's size against what the server said it would be. A file that changed on the server in the meantime is noticed (its version tag no longer matches) and fetched again from the start, with a note; a server that does not support parts is fetched in one go, and the download says it cannot resume. The parts are removed when the import has read the file, and a download nobody asks for again is cleared after a week (a finished one after a day).

- **Hugging Face** files come straight from the Hub to your browser, as before, and a rejected token or a dataset that needs its terms accepted says so in the same words.
- **Kaggle** archives come through DLWAY's server in parts (one request per part), so the dataset is no longer limited to what one request can carry; the old 150 MB limit applies only when this browser cannot keep parts or Kaggle will not serve the archive in parts, in which case the import is one request as before.
- Where the browser has no private file storage or IndexedDB, the plain download is used.

## Stopping an import, and slowing it down
Any import can be **stopped**. In **Add data**, a file, a zip, a folder, a Hugging Face or cloud-bucket import shows a **Cancel** button while it works, with where it has got to ("Reading files… 1,240 of 25,000 files"); a Kaggle download and a link fetch show their bytes and a Cancel too. Cancelling a download throws away the parts fetched so far, and cancelling an unpacking or a read adds **nothing** to the library (the archive that was downloaded stays for a day, so that trying again does not download it again; it is listed under **Storage** as a kept download, with a Delete) (the Jobs screen can also cancel any import). A Cancel never touches datasets that were already there.

Two settings slow an import down, for a laptop that struggles or a connection you share. They are under **Settings → Compute → Data saver and data used → Import speed**, and under any import in Add data. **Gentle import** takes effect at once, even on an import that is already running; the **download speed limit** is read when a download starts, so set it before you press Attach or Fetch:
- **Limit download speed to** 2 MB/s, 1 MB/s, 500 KB/s or 250 KB/s (no limit by default). It applies to Kaggle, Hugging Face and links. A capped download is fetched in small parts (about two seconds each), so the bar keeps moving and Cancel is answered at once.
- **Gentle import** unpacks and reads one file at a time and rests between files, so the page keeps answering while thousands of files are read. It is slower on purpose.

A zip, or a dropped or picked folder, of **pictures, sound or scans is one dataset**, one row for each file (its name, folder, size, and for pictures the width and height; the folder name is the label). It is not one dataset for each picture. Other files in the same zip (a labels table, a readme) are imported as datasets of their own, and a message names them when the import ends: DLWAY deletes none of them, so you decide what to keep. The same message names any picture that could not be read (it is not in the table), and counts the files a zip tool adds for itself (\`__MACOSX\`, \`.DS_Store\`, \`Thumbs.db\`), which are the only files not imported.

## Data saver
**Settings → Compute → Data saver and data used.** Data saver follows your browser by default (on when it asks sites for less data, or the connection is 2G); choose **On** or **Off** to decide yourself. While it is on, the Hugging Face import opens **sample-first**: only the first split is ticked and it is read in place (nothing is copied) until you tick more or choose Download.

## Data used this session
Under it, a table of what this tab has downloaded since it opened: datasets, libraries and runtimes, models, AI requests, everything else. It is an **estimate** from the size each response says it has (a response that does not say is not counted, and the table says how many); it does not include the Studio page itself or anything the browser downloads outside the page. An optional **price per GB** turns it into a rough cost. **Reset** starts it again. Nothing in it is sent anywhere.

## A low battery
**Settings → Compute → Pause long work on a low battery** (shown only in browsers that report a battery, which today means Chromium). On a laptop that is not plugged in, a tuning search in the job centre pauses itself below the charge you choose (20% by default) and goes on by itself when the charger is back; a pause you asked for yourself is never undone by the charger. A training run is not paused this way: it saves its weights after each checkpoint, so a dead battery costs one epoch. See [Saving Training Progress in the Browser](/docs/saving-training-progress-in-the-browser).

## Share one download with a whole lab: packs
When thirty computers need the same Python packages or the same encoder model, one downloads them once and the others import a **pack**. Open **Settings → Compute → Packs**.
- **Python:** the Pyodide runtime and the packages a Python step has used (after you chose *Keep for offline use* in a Code step and ran it once online).
- **Models:** the encoder models and the WebAssembly files that run them, as Hugging Face imports and Fine-Tune have downloaded them.
- **Studio libraries:** TensorFlow.js with its WebGPU and WebAssembly parts, the TypeScript compiler and the code editor. Press **Keep on this computer** first. The code editor's files are kept as you use it, so open a code file once before exporting. These make the libraries load without the internet; the Studio's own pages still need its server.

**Export** writes a zip. Copy it to the other computers on a USB stick or a shared folder, or put it on any static file server the lab already has. On each of them, **Import a pack or .dlway file**, or paste its address under **or from an address** (the server has to allow the Studio to read it, which is a CORS setting on the server). The next Python step on that computer starts with no download.

Every file in a pack has a SHA-256, and every file is checked when it is imported. A pack with one file changed, cut short, missing, listed twice, or aimed at an address it may not hold (a Python pack may only hold Pyodide's files, PyPI's pages and PyPI's file host) is refused whole and changes nothing. A pack is read into memory, so one is kept to 1.5 GB. A Python step that is **locked** still checks its files at run time: a lock made from the first computer is satisfied by an imported copy, because the bytes are the same.

Datasets do not need a pack: they travel as the **.dlway** bundle from the Data Hub.

## A lab, step by step
Before the class, on one computer with the internet (the teacher's):
1. **Python.** In a pipeline's Code step (Python), press **Keep Python for offline use**, with the packages the exercises import in the step; press it again after adding more. Then **Settings → Compute → Packs → Python → Export**.
2. **Models.** Run once what downloads the models the class needs (a Hugging Face import, a Fine-Tune head on the encoder they will use). Then export the **Models** pack.
3. **Libraries.** Under **Studio libraries** press **Keep on this computer**, open a code file once (for the editor's files), then export.
4. **Data.** Export the datasets as **.dlway** bundles from the Data Hub.
5. **Native runs** (a design run in Python on the lab's computers rather than in the browser): every exported design carries \`make_wheelhouse.py\`. Run it once, for the lab's platform and Python, to download the wheels into a \`wheelhouse\` folder; the design's README gives the install line that reads only from it.

Put the zips and the bundles on a USB stick, a shared folder, or a static file server on the lab's network (for an address, the server must send a CORS header that allows the Studio). On each computer: **Settings → Compute → Packs → Import a pack or .dlway file** for each pack and each bundle (a bundle goes into the open project; the Data Hub imports it too). The same card exports the project's datasets as a bundle. To check it, turn the network off and run a Python step: it starts with no download.

What packs do not cover: the Studio's own pages still come from its server, so each computer needs to reach the Studio (over the lab's network is enough when the Studio runs there). Everything a pack holds is checked by its SHA-256 on import, so a stick passed from hand to hand cannot slip a changed file in.
`,
    },
  },
  {
    after: "profile-versions-lineage",
    page: {
      slug: "transform-window",
      title: "The Transform Window",
      description: "Clean and reshape a dataset in the Data Hub with a ribbon of steps, a live preview, SQL and pandas code views, parameters and reusable templates, then save the result as a new version.",
      readTime: "6 min read",
      content: `## What it is for
The Transform window is the Data Hub's own wrangling tool, in the spirit of Power Query. It handles plain table work: renaming, retyping, filtering, sorting, deduplicating, grouping, joining, reshaping and checking data. Machine-learning-specific work (encoders, scalers, imbalance handling, PCA, embeddings, imputation and custom code) lives in [PrepFlow](/docs/prepflow).

Open it from a dataset with the **Transform** button. It is available for formats DuckDB can read, so a live database preview must first be imported as a snapshot.

## The layout
- A **ribbon** of commands across the top.
- **Applied steps** on the side: your recipe, in order. Click a step to see the data as of that step, edit its settings in the inspector, switch it on or off, or remove it. A small marker shows when a step runs as SQL in the engine.
- A **preview grid** showing the current result.
- A **code drawer** with the generated Python (pandas) and SQL.

## The ribbon
Commands are grouped on four tabs:
- **Home:** Choose columns, Reorder columns, Rename, Data type; Filter rows, Remove duplicates, Remove missing, Remove empty; Sort rows, Group by; Join and Append.
- **Transform:** Trim, Change case, Format, Split column, Merge columns; Replace values, Extract (regex), Data type; Pivot, Unpivot, First row as header; Clean names.
- **Add column:** Custom column from a formula; or build a column from existing ones with Merge columns, Split column, Extract (regex) or Hash.
- **Data quality:** assertions that a column has no nulls, stays within a range or is unique; Drop constant columns, Remove empty, Remove duplicates.

Some commands appear on more than one tab. Pick a command, set its options in the inspector, and the preview updates.

## Joining and appending
**Join** combines the current table with another dataset in your library on one or more key pairs. **Append** stacks another dataset under it, mapping columns by name; a mapping can also be supplied as JSON. Steps that bring in another dataset are marked in the applied list.

## Code views
- **SQL tab:** shows steps folded into one SQL query, and tells you how far the fold went ("folded through step N · the rest runs locally"). You can edit and **run** a query as a scratchpad, which never changes your steps. A plain SELECT (projection, WHERE, ORDER BY, CAST, simple aggregates and a single-condition JOIN) can be converted back into steps with **→ steps** or used to replace the whole recipe. Anything outside that grammar is rejected and your steps stay as they were.
- **Python tab:** the equivalent pandas code, for reading or copying. It is display-only.

## Parameters and templates
A recipe can declare **parameters** (text, number, true/false, choice or column) and use them in step settings as \`{{name}}\`. The values used for a particular run are stored with the resulting version, and a recipe is hashed with its references intact, so the same template stays the same however it is applied. Choose **Save as template** to keep a recipe in the project; **Templates in this project** lists them for reuse on other datasets.

## Saving
**Save** writes the result as a **new dataset version**; the original version is kept and the new one records which recipe produced it. Open [Versions](/docs/profile-versions-lineage) to compare, go back, delete or pin. Recipes appear in the lineage graph, and a [pipeline](/docs/pipeline-steps) can apply a saved recipe with **Apply Recipe**.

## Limits
- Some steps work only on the bounded preview; SQL-folded steps and native formats handle far larger tables.
- Datasets parsed outside DuckDB (non-native formats) are bounded to 16 MB or 200,000 rows. Convert large inputs to Parquet.
- A step that cannot fold to SQL runs locally on the loaded rows and says so in the code drawer.`,
    },
  },
  {
    after: "transform-window",
    page: {
      slug: "folders-and-structure",
      title: "Folders and Structure",
      description: "Load an image or annotation folder as one structured dataset: layout detection (ImageFolder, COCO, YOLO, Pascal VOC, Hugging Face, Hive), roles, links, splits, manifests and loader code.",
      readTime: "5 min read",
      content: `## One folder, one dataset
Drop a folder onto the Data Hub, or use **Add folder**. Instead of a pile of files you get a single dataset whose **Files** tab shows the tree. The wizard looks at the paths and offers a layout it recognises; the **Structure Manager** is where you refine it.

## Detected layouts
The detector reports "Detected COCO" and the like with a confidence figure. It covers:
- **ImageFolder:** one folder per class
- **COCO:** a JSON annotation file beside images
- **YOLO:** \`images/x.jpg\` paired with \`labels/x.txt\`
- **Pascal VOC:** \`JPEGImages/x.jpg\` paired with \`Annotations/x.xml\`
- **Hugging Face style:** files named by split
- **Hive partitions:** \`key=value\` folders

For YOLO and VOC, confidence is the genuine fraction of files that have a partner. For COCO the path heuristic is deliberately cautious; use **Verify** on the Roles tab to read the annotation file and confirm. If nothing matches you get "No known layout recognized in these paths" and can map roles by hand.

## The Structure Manager tabs
- **Roles:** tag files by glob rule, such as \`images/**/*.jpg\` as image or \`train/**\` as train. Rules show unmapped files so nothing is silently ignored.
- **Links:** pairs images with their labels or annotations (COCO, YOLO and VOC), and shows how many pairs matched. Image dimensions are read so they are available as columns.
- **Manifest:** a table with one row per file. Add columns by extracting values from paths with a regular expression, for example \`scene_(\\d+)/\` into a scene column. Export the manifest as CSV, JSONL or Parquet. For an ImageFolder (or a COCO file with categories), **Make a table for training** saves a table of the pictures as a new dataset: a row for each picture with its stored file in media_ref and its class in label (from the folder it is in, or its category), and its split when the Splits tab has assigned one. Fine-Tune and the Model Builder train on it. It points at the pictures in this folder, so the folder dataset has to stay.
- **Splits:** assign each file to train, validation or test by **folder rule**, **random** percentages with a seed (optionally grouped by a regex so related files stay together), or **stratified** on class labels.

You can also create empty folders inline and drag files between folders; each change is a new version in the dataset's history.

## Keep samples together
A random split treats every file as a sample. For an image and its label file, use folder rules or a grouping regex so they land in the same split. Folder rules preserve image and label pairs.

## Loader code
From the dataset you can preview loader code for your framework: **pandas**, **PyTorch**, **tf.data** or **Hugging Face**. The code is generated from your roles and splits; it is meant to be copied into a script, and the Studio does not run it for you.

## Related
[Importing data](/docs/importing-data), [Profiles, versions and lineage](/docs/profile-versions-lineage), [Visual Model Builder](/docs/model-builder).`,
    },
  },
  {
    after: "folders-and-structure",
    page: {
      slug: "data-model",
      title: "The Data Model",
      description: "Draw relationships between datasets on a canvas, validate them for orphan rows, define reusable measures such as SUM(orders.amount), and export the model as JSON, SQL DDL, Pandera or Pydantic.",
      readTime: "4 min read",
      content: `## Model relationships across datasets
Choose **Model relationships across your datasets** in the Data Hub to open the data model. Each dataset is drawn as a table node listing its columns. Select the datasets you want on the canvas, then connect them:
- **Drag between two fields** to draw a relationship, or click an existing line to inspect it.
- Set the **cardinality** of the relationship: one-to-one, one-to-many or many-to-many.
- The canvas uses the same pointer tools and clipboard shortcuts as the other canvases. See [Keyboard shortcuts](/docs/keyboard-shortcuts).

The Studio also **suggests** relationships by comparing column names and values. Suggestions are drawn dashed and labelled suggested until you accept them.

## Validate a relationship
A relationship can be **validated** against the data. The check measures referential integrity in both directions: how many rows on each side have no partner (orphans) and whether the key is really unique where it should be. For example, linking two Iris tables by \`Id\` reports a one-to-one relationship with zero orphans both ways.

## Measures
A **measure** is a named formula such as \`SUM(orders.amount)\` that you define once. Use **New measure**, give it a name and a formula over fields of the modelled datasets. Formulas are checked as you type, and table names that need quoting are quoted for you. A measure can be previewed: it is computed against the live tables, so you see a real number before you rely on it. Measures are saved with the model and persist after reload.

## Export the model
**Export model** writes the relationships and column information in the form you need:
- **JSON:** the model itself
- **SQL DDL:** tables, keys and foreign keys
- **Pandera:** a Python schema for validating DataFrames
- **Pydantic:** typed models for records

## Where it fits
The model documents how your datasets join, and gives the exports a single source of truth for the shapes of your data. The joins you actually run are still done in the [Transform window](/docs/transform-window) or a [pipeline](/docs/pipeline-steps). Roles and constraints on individual columns are set in the schema editor; see [Profiles, versions and lineage](/docs/profile-versions-lineage).`,
    },
  },
  {
    after: "prepflow",
    page: {
      slug: "prepflow-transforms",
      title: "PrepFlow Transform Reference",
      description: "How to build, run and save a PrepFlow graph, and a category-by-category reference of its 70-plus transforms: cleaning, encoding, scaling, imbalance, text, time series, imaging, audio and validation.",
      readTime: "8 min read",
      content: `## Building a graph
PrepFlow opens from the Data Hub's tools in the sidebar. The canvas has three kinds of node: **Source** nodes (a dataset from the Data Hub), **Step** nodes (one transform each) and an **Output** node.
1. Attach one or more datasets. The **Datasets** panel lists what the Data Hub has loaded and can bring in more.
2. Drag a transform from the **palette** (search it by name) onto the canvas, or add it from the **outline** view, and connect it to what it should read.
3. Fill in the step's settings in the configuration panel. Column pickers read the real columns of the upstream node, and steps with problems list them (for example, a missing column).
4. Click a node to see a **live preview** of the data at that point, so each step's effect is visible before you move on.

Undo and redo are available from the toolbar, and the canvas shares the selection and clipboard shortcuts described in [Keyboard shortcuts](/docs/keyboard-shortcuts). Nodes can be copied between projects.

## Marking the target
Mark the **prediction target** column or columns. The mark feeds the steps that need a label (stratified splitting, SMOTE, target encoding and others) and becomes the Output node(s) in the [Model Builder](/docs/model-builder).

## Running, saving and reusing
- **Save result** runs the whole graph, then saves the result in the [Data Hub](/docs/data-hub) as a new version of the dataset it was made from (the first choice when the flow reads one dataset; the earlier versions stay and you can go back to any of them) or as a new dataset. The log panel records what ran. With a Jupyter or Kaggle kernel attached, the same button runs on the kernel instead ("Run on Jupyter"); see [Remote compute](/docs/remote-compute).
- **Python** generates inspectable pandas and scikit-learn code and a requirements file from the graph, so you can read, run or ship what the graph does.
- **Save** flattens the active chain into a preprocessing artifact the Model Builder can use, so the same steps run on new data at prediction time.
- **Add to pipeline** puts the workflow into a [pipeline](/docs/pipeline-steps) as a step, so it can run on a schedule.

Steps that learn from data (scalers, encoders, imputers) must be fitted on training rows only and then replayed unchanged on validation, test and new data, or information from the test set leaks into training. Inside a [pipeline](/docs/pipeline-steps), the **Fit preprocessing** step fits a PrepFlow workflow on the training rows only and **Apply preprocessing** replays it.

## Cleaning
- **Record Deduplication**, **Constant Column Removal**, **Row-Wise Missing Value Removal**, **Entirely Empty Record Pruning**
- **Missing Value Imputation** (constant or statistic), **Forward and Backward Fill**, **Interpolation** (linear or quadratic), **Datetime Forward/Backward Fill**
- **Outlier Detection** (flag), **Outlier Treatment**, **Outlier Clipping / Winsorizing**, **Percentile Classification Flag**
- **Equi-Width and Equi-Depth Binning**
- **Standardize Values**, **Fuzzy String Clustering**, **String Phonetic Fingerprinting**, **Normalize Values Within a Delimited Cell**
- **Label Noise Diagnostics**

## Structure and shape
Keep or remove columns, rename, reorder, cast types, format and hash columns, split and merge columns, sanitise column names, promote a row to the header, **Pivot**, **Unpivot**, **Explode Delimited Column to Rows**, **Automated Schema Discovery**, **Derive Column (Formula)**, **Aggregate / Group By**, **Filter rows**, **Sort rows**.

## Combining
**Join**, **Union / Append** and the **As-Of Temporal Join** (match each row to the nearest earlier row of another table).

## Encoding
**One-Hot**, **Ordinal / Label**, **Target / Mean**, **Weight of Evidence**, **Frequency / Count**, **Hashing**, and **Rare Label Grouping**.

## Scaling and reduction
**Min-Max Scaling**, **Z-Score Standardization** and **PCA / SVD** dimensionality reduction.

## Class imbalance
**Random Over-Sampling**, **Random Under-Sampling**, **SMOTE**, **SMOTE-ENN**, **SMOTE-Tomek** and **NearMiss**. Apply them to training rows only.

## Feature engineering
**Polynomial and Interaction Features**, **Cluster Distance Features (K-Means)**, **Relational Aggregation Features**, **Lag / Lead** offsets, **Rolling Window** aggregations and **Date/Time Component Extraction**.

## Text
**Whitespace Trimming**, **Case Normalization**, **Regex Parsing and Extraction**, **Tokenization**, **Stopword Removal**, **Stemming / Lemmatization**, **TF-IDF Vectorization** and **Sentence Embedding** (a Hugging Face transformer running in your browser).

## Images and audio
- **Images:** Resize, Channel Normalization, Spatial Augmentation and a Quality / Blur check. These read images imported through the Data Hub.
- **Audio:** Waveform Resampling and Mel Spectrogram Extraction.

On a remote kernel, steps that read browser-only media cannot run. See the limits in [Remote compute](/docs/remote-compute).

## Splitting and data checks
- **Dataset Split (Train / Val / Test)**, reproducible with a seed, and stratified by the target when you ask.
- **Data Valuation (KNN Shapley)** estimates how much each training row contributes.
- **Assert Not Null**, **Assert Value Range**, **Assert Unique Values** and **Feature Drift Detection** check data against an expectation.
- **IP Address Conversion** and **URL Parameter Parsing** for specialised string fields.

## Custom code
**Custom Code** runs your own Python on the data inside the graph when no built-in step fits. For something you will use more than once, write a step of your own.

## Your own steps
In the palette, choose **Your steps: write your own, or manage them**. A step you write has a name, the settings it asks for, and code in **Python** or **JavaScript**. Saved, it sits in the palette under **Your steps** and works like any other step: you add it to a flow, fill in its form, see its result, save the flow, and run the flow in a pipeline. Steps belong to the project; **Download** one as a file and **Import a step file** in another project to share it.

Write two functions, or one:
- **transform(df, params, state)** is always there. df is the rows, each a dict (Python) or an object (JavaScript) of column name to value. Return the rows, a pandas DataFrame in Python, or a dict or object with rows, notes and passed. A step may return any table: rows added or taken away, columns added, changed or dropped.
- **fit(df, params)** is there only when you turn on **Learns from the data**. It looks at the rows and returns what to remember: a mean, a vocabulary, the numbers of a small model, anything that is plain data. It is kept with the step and given to transform as state, on these rows and on new rows later. When the table has been split, fit sees the training rows only, and transform is then applied to every row, as with the built-in scalers and encoders.

List only the arguments you use: transform(df) and transform(df, params) work. The settings you declare (a number, text, yes or no, a choice, a column, several columns) become the step's form, with the rules you give them, and reach your code in params; a one-column setting arrives as the column's name.

What else a step can be:
- **A check.** Return rows, notes and passed set to false and the step fails the run, with your notes as the reason.
- **Two tables.** Turn on **Takes two tables**; the second arrives as other: transform(df, other, params).
- **Training only.** The step runs on the training rows of a split table and does nothing when the model is used, for resampling.
- **Packages.** In Python, what you import (numpy, pandas, scipy, scikit-learn) is loaded for you.

**Try it on a sample** runs the code as written on the first rows of a table open in PrepFlow, before you save. A step starts from an example (a new column, keeping some rows, a scaler that learns, resampling, a check, a lookup in a second table), in either language.

Limits. A step runs in a worker on up to 500,000 rows; for more, sample first. Python steps are written into the exported Python script and run there as they do here; a JavaScript step is named as unsupported in the export. A model deployed to a web page cannot include a step written in code, and the deployment says which step stopped it.

## How PrepFlow differs from the Transform window
The Data Hub's [Transform window](/docs/transform-window) covers plain wrangling and compiles to SQL for larger tables. PrepFlow is for machine-learning preparation and fitted transforms, and it adds the target, splits and a graph you can reuse.`,
    },
  },
  {
    after: "pipelines",
    page: {
      slug: "pipeline-steps",
      title: "Pipeline Step Reference",
      description: "Every step you can put in a pipeline, grouped by job: reading data, preparing it, training and evaluating models, checking quality, refreshing and writing to outside sources, control flow and delivery.",
      readTime: "9 min read",
      content: `## How steps connect
A pipeline is a graph of **steps** joined by wires. Each step has typed ports, so the editor only lets you connect an output to an input that accepts it; a step with several inputs labels them (data, model, baseline and so on) so two wires cannot be confused. You can add steps from the **Steps** tab, drag a project asset (a dataset, a saved model, a PrepFlow workflow) from the **Assets** tab, or build from a template. See [Running pipelines](/docs/pipeline-runs-and-schedules) for how a pipeline is saved, published and run.

Steps that are deterministic can reuse their result when neither their settings nor their inputs have changed. Steps that run your code, train a model or talk to the outside world are never reused from a cache.

## Reading data
- **Read Dataset:** brings a dataset from the Data Hub into the pipeline. Choose which version to read: the latest ready version, or a pinned one.
- **Apply Recipe:** applies a saved Data Hub recipe (from the [Transform window](/docs/transform-window)) to a dataset.
- **Run PrepFlow:** runs a whole [PrepFlow](/docs/prepflow) workflow.
- **Use Model:** brings a trained model into the pipeline.
- **Use Fitted Preprocessing:** brings in preprocessing that an earlier step fitted.

## Getting data from outside
- **Fetch from URL:** downloads a file from a public address and only publishes a new version when its content changed.
- **Refresh from Kaggle:** follows a Kaggle dataset and downloads only when it has a newer version.
- **Refresh from Hugging Face:** follows a public Hugging Face dataset and downloads only when it has a newer commit.
- **Refresh from Database:** reads a table of a saved connection, only when its rows changed. It can read only the rows past a growing column, such as an id or timestamp, since the last successful run.

## Keeping a table current
- **New Rows:** passes on only the rows that arrived since the last successful run. With nothing new the step finishes without output and what depends on it is skipped, not failed. Deletions are not passed on.
- **Upsert Rows:** merges rows into a table by key. A row whose key exists replaces it, a new key is added, everything else stays. Merging the same rows twice gives the same table, so a retry cannot duplicate anything, and a change that adds nothing creates no new version. Large merges run inside the database engine and are written as Parquet, so a table can grow past what a tab holds as rows.
- **Replace Partitions:** replaces whole partitions. Rows of a partition that arrives again replace its old rows, and partitions that do not arrive stay. Unlike Upsert, a row that vanished from the source also vanishes from its partition, so re-running a time window gives the same table.
- **Run SQL:** queries the connected datasets and publishes the result as a new version. The upstream data is the table named \`data\`.

## Preparing data for ML
- **Split Dataset:** assigns every row to train, validation or test with a seed, adding a \`split\` column.
- **Fit Preprocessing:** fits a PrepFlow workflow on the training rows only, then applies it to validation and test rows. Held-out rows never influence the statistics.
- **Apply Preprocessing:** replays fitted preprocessing on another dataset without refitting.

## Training and evaluating
- **Train Model:** trains a neural network drawn in the [Model Builder](/docs/model-builder), in the browser, on the partitions a split produced. The model is stored in the browser and registered with a training record. It supports tabular and image data, classification and regression, and one or several outputs.
- **Train Classical Model:** trains one of the Model Builder's classical algorithms (linear and logistic regression, decision tree, random forest, AdaBoost, k-nearest neighbours, naive Bayes, SVM) and reports held-out metrics. These produce metrics only, not a model that can be deployed.
- **Evaluate Model:** scores a model on the test or validation partition and records classification or regression metrics. A head on a Hugging Face encoder is scored on its text or \`media_ref\` column, read through the encoder first (the step's **Input column** setting names it when the model did not record it).
- **Batch Predict:** adds a model's predictions to every row of a dataset. Every input row keeps its place and a \`row_id\`; rows with missing or non-numeric features are kept, left without a prediction and marked, unless you choose to fail the run.
- **Fine-tune Model:** continues training a trained model on new train rows. See [Fine-Tuning](/docs/fine-tuning).
- **Export Fine-tune Script:** writes a Hugging Face LoRA script and its data as an export bundle. DLWAY does not run it.

## Checking quality
- **Validate Data:** checks a dataset against the rules saved on it in the schema editor (range, unique, not-null), plus required columns, a minimum row count and extra rules. A broken rule fails the step, so nothing downstream runs on bad data, or, when set to warn, the run finishes "with warnings". The dataset passes through unchanged.
- **Quality Gate:** compares an evaluation's metrics with conditions you set, optionally against a baseline evaluation, and records approve or reject. A missing metric fails its condition. A rejection is not a failure: the step succeeds, and whatever depends on its decision, such as a package, is withheld while the run ends "gated". A baseline comparison is only made between comparable evaluations.

## Delivering results
- **Refresh Dashboard:** gives the [Dashboard](/docs/dashboard) new data after checking that its fields still match.
- **Build Package:** packages an approved model as a browser demo page and/or a model file with a hashed manifest, after a one-input smoke check. See [Packaging and export](/docs/deployment-packages).
- **Publish Deployment:** sends a deployment's newest build to where it is live: a Hugging Face static Space, a model repository or a Python Space, GitHub Pages, a GitHub repository for Streamlit, or the project folder. You choose the deployment (made in Deployment, which keeps the page, the settings and where it is live) and the place. With a model connected it publishes that model and, once it has, the deployment follows it; with none, it builds the deployment's own again. It builds and checks as Deployment does, a quality gate in front of it must approve this very model, and a failing check sends nothing and leaves what is live as it was. It changes something outside the project, so like **Write to Database** it is never retried by itself and never reused from an earlier run. See "Keeping a live page up to date" in [Deploying and publishing models](/docs/deployment-packages).
- **Save Files:** writes a dataset (as stored or as CSV), export files, a model or metrics into a folder inside the connected project folder. It needs the folder connected and permitted, never writes outside the chosen folder, never overwrites unless told to, and reports a file saved only after reading its size back.
- **Write to Database:** puts rows into a table of a saved connection. Writing must be allowed on that connection, and the connection's mode decides whether it asks, types, dry-runs or writes automatically. See [Database connections](/docs/database-connections).

## Your own code
**Run Code** runs JavaScript or Python over one or more datasets and publishes the rows it returns as new dataset versions. The step keeps its own copy of the script and only runs code whose exact content you have trusted. It runs in a worker created for the step, which separates it from the page but is not a security boundary. Code steps are never cached and never retried; cancelling terminates the worker. Python runs in the browser, or on an [attached kernel](/docs/remote-compute).

## Control flow
- **Branch:** sends a result down one of two paths by a condition, looking at the artifact itself or at another one wired to its test port (typically an evaluation). The path not taken produces nothing, and steps that depend only on it are skipped as "branch not taken".
- **Merge:** brings the paths back together. It runs when at least one input was produced.
- **Stop:** ends the run there, either successfully ("nothing new to process") or as a failure with your message. Put it on a branch so it only fires when that path is taken.
- **Run Pipeline:** runs another pipeline in the same project (its published version) and waits for it. Its parameters take the values given here, and one of its steps can be handed on as the result. A pipeline cannot run itself directly or through others, and nesting stops at three levels.

## Typical recipes
- **Incremental load:** Refresh from Database → Upsert Rows → Validate Data → Refresh Dashboard.
- **Retrain with a gate:** Read Dataset → Split → Train Model → Evaluate → Quality Gate → Build Package.
- **Retrain and keep a live page up to date:** Read Dataset → Split → Train Model → Evaluate → Quality Gate → Publish Deployment.
- **Keep a table current from a file:** Fetch from URL → Upsert Rows → Validate Data.

The Templates dialog builds these shapes for you from the assets you pick.`,
    },
  },
  {
    after: "pipeline-steps",
    page: {
      slug: "pipeline-runs-and-schedules",
      title: "Running Pipelines",
      description: "Drafts and published revisions, parameters, partial runs, schedules and dataset triggers, backfills, parameter sweeps, run history and comparison, retries, and the settings that govern them.",
      readTime: "8 min read",
      content: `## The pipeline library
**Pipelines** opens on a library of the project's pipelines, searchable and filterable by tag. From it you can create a pipeline, start from a **template**, **import** a pipeline file, put pipelines away in the **Archived** view (archived pipelines stop running on a schedule and nothing is deleted), and manage the tables that pipelines keep up to date.

Templates build a ready-made draft from the assets you pick: clean data then refresh a dashboard, retrain and evaluate a model, score new data with a saved model, train-gate-and-package, keep a table up to date from a source, load only what changed from a database, check a dataset before anything uses it, summarise with SQL then refresh a dashboard, train a challenger and compare it with the current model, and export a cleaned dataset to the project folder. A template never invents an asset and never embeds a credential.

## The editor
The editor shows the graph as a canvas or as an **outline**, with undo and redo. A palette offers **Steps**, and your project's **Assets** can be dragged straight on to the canvas. A node's configuration opens beside it, and each step summarises its settings on the card. Problems are listed rather than hidden: a **missing asset** (a dataset or model that has been deleted) offers replacement choices, and a banner tells you when a step is pinned to something that has since changed.

The pipeline is also available as plain text in the **Definition** editor, so it can be diffed, reviewed and shared.

## Draft, publish, run
- **Draft:** your working copy, saved as you go with the canvas positions.
- **Publish:** turns the draft into a numbered, immutable **revision**. Publishing when nothing executable changed does not create a new one.
- **Publish & Run:** publishes and starts a run. Runs always use a published revision, so what ran is always recoverable.

**Revision history** lists revisions and shows a graph diff between any two. A nested **Run Pipeline** step uses another pipeline's published version.

## Parameters
Parameters are named values you can change per run without editing the pipeline: a threshold, a dataset to read, a date window. Give each a name (letters, digits and underscores, starting with a letter), a type and a default. Bind a parameter to a step setting; a binding can only replace a setting that already exists with a value of the same kind, so a typo fails loudly instead of being ignored. A parameter is a value, never spliced into SQL, a shell command or code, and the settings that decide what code runs cannot be bound.

## Running
Before a run, an **estimate** panel states what can be measured: which datasets are read (version, rows, size), which steps use TensorFlow.js or run your own code, and a warning when a source has more rows than a later step accepts. It does not guess times.

- **Start from step** runs just part of a pipeline, reusing earlier results.
- The **run timeline** shows each step as it starts, succeeds, fails, is skipped (for example "branch not taken") or is withheld by a quality gate.
- **Run details** list each step's inputs, outputs and messages, including the datasets and models it produced, which are opened in their own modules.
- A step that failed in a way that can pass on its own (training, evaluation and similar) is **retried** with a growing wait. A step that runs your code is never retried.
- A run that writes to a database stops and shows what it is about to change, according to that connection's write mode. See [Database connections](/docs/database-connections).
- If you try to switch or close the project while a pipeline is running, the Studio asks whether to stop the run first.

Runs execute in your browser tab. They continue while the Studio is open and stop if the tab closes. A late result from a tab that lost its claim on the project cannot commit.

## Schedules and triggers
Open a pipeline's **Schedule** section to run it automatically:
- **Timed:** every minute, 5, 15 or 30 minutes, hour, 6 hours or day; **daily** at a time you choose; or a **cron** expression (the editor previews the next time it will fire).
- **When a dataset gets a new version:** pick the dataset to watch. Nothing runs for data that was already there when you turned it on.
- Give automatic runs their own parameter values; blank means the default.
- **Missed runs:** if the project was closed when a run came due, a new schedule either runs once to catch up or skips. The default for new schedules is set in Settings.

Because runs happen in the browser, a scheduled pipeline runs only while the Studio is open in a tab.

## Backfill
**Backfill** runs a pipeline once per window of a past period, oldest first: a number of days, weeks or months between a first date and a date to stop before (up to 60 windows). Each window is a normal run whose "from" and "to" parameters are its two ends, so a step's filter decides what a window means. Windows are half-open, so consecutive windows meet without overlapping, and dates are whole calendar dates counted in UTC. Pair it with **Replace Partitions** so re-running a window gives the same table.

## Parameter sweeps
A **sweep** runs the same published revision once per combination of values you list for one or more parameters (up to 12 runs), one after another. Each is a normal recorded run, steps that do not depend on the swept values are reused, and the results can be compared like any other runs. A pipeline with a **New Rows** step finds nothing new on the second run of a sweep, because the first run moved its position forward.

## History and comparison
Every run is recorded with its inputs, outputs, status and parameter values. **Compare** two or more runs side by side: parameters, evaluation metrics, a model's final training numbers and a quality gate's verdict, with the better value of a metric such as accuracy or loss marked. How many runs are kept is a setting, and **Clean up history** shows what it would remove before you confirm.

## Sharing and keeping files
- **Export** a pipeline as a definition file and **import** it in another project. Steps copied with Ctrl+C are plain pipeline-file text and paste into another pipeline.
- **Project folder** copies your pipelines into the connected project folder and can restore them from it.
- **Tables kept up to date by pipelines** lists the datasets that Upsert and Replace Partitions maintain. A table with many versions can be compacted, keeping only the newest ones you choose.

## Settings
Under **Settings → Data and pipelines**:
- **Runs kept per pipeline:** default 50 (5 to 200). Older finished runs are removed when a new one starts; runs in progress, and the run an incremental step needs, are always kept.
- **"Clean up history" keeps:** default 10 runs (1 to 100).
- **Tries for a step that could not start:** default 3 (1 to 5).
- **First wait before a retry:** default 2 seconds (1 to 60); each wait doubles, up to half a minute.
- **Missed runs for new schedules:** run once, or skip.

## Related
[Pipeline step reference](/docs/pipeline-steps), [Jobs and notifications](/docs/jobs-and-notifications), [Database connections](/docs/database-connections).`,
    },
  },
  {
    after: "dashboard",
    page: {
      slug: "dashboard-charts",
      title: "Building Charts and Dashboards",
      description: "How the Dashboard works in practice: pages, the field list and shelves, the 40-plus chart types, marks and formatting, filters, slicers, cross-filtering, drill-through, dataset versions and exports.",
      readTime: "8 min read",
      content: `## The workspace
The Dashboard has a **field list** (the dataset's columns, split into dimensions and measures), a **chart type palette**, **shelves** where you drop fields, and a canvas of chart widgets. A dashboard can have several **pages**: use **Add dashboard** to create one, and double-click a tab to rename it, or use the tab's controls to duplicate or delete it. Duplicated pages contain independent widgets.

Choose the dataset a chart reads from the dataset selector. A calculated field belongs to the dataset it was written for.

## Building a chart
1. Drag a **chart type** from the palette onto the canvas, or drop a field and let the Dashboard pick one.
2. Drag fields onto the shelves described below.
3. Click a measure to choose its aggregation: **sum**, **average**, **count**, **min**, **max** or **median**.
4. Move and resize the widget on the canvas. Each widget has edit and delete buttons.

### The shelves
- **Columns** and **Rows:** the axes (category on one, measure on the other)
- **Color:** a dimension that splits each category into its own series, with a legend
- **Size:** a measure that drives bubble or point size (scatter, packed bubble)
- **Shape:** a dimension that drives marker shape (scatter)
- **Detail:** dimensions that add granularity or labels without visual encoding
- **Tooltip:** extra fields that appear only in the tooltip
- **Play axis (scatter):** a dimension, such as year, whose values become animation frames with a Play button and scrubber

## Chart types
- **Tables:** Table, Matrix, Highlight Table
- **Comparison:** Column, Bar, Line, Clustered Column, Clustered Bar, Dual Line (two measures on independent axes), Combo (a line over columns), Bullet
- **Distribution and relationship:** Scatter (with optional bubble size), Histogram, Box Plot, Violin Plot, Packed Bubble, Word Cloud, Heatmap
- **Composition:** Donut, Stacked Column, 100% Stacked Bar and Column, Area, Treemap, Funnel, Waterfall, Decomposition Tree, Ribbon
- **Flow and time:** Network Diagram, Gantt
- **Maps:** Symbol Map, Choropleth (World countries or US states), Density Map, Azure Map
- **Single values:** Card, Multi-row Card, KPI, Gauge, Smart Narrative (a written summary of the data)
- **Controls:** Slicer and Button

Charts are drawn as sandboxed D3 visualisations, so a chart cannot reach the rest of the page.

## Marks and formatting
Each chart has a settings area with sections including General, Color and Style, Axis and Legend, Tooltip, Labels, Actions and Filters, and Analytics.
- **Sorting:** by value (high to low, low to high), by the axis itself (A to Z, 1 to 9, and reversed), or in data order.
- **Labels and totals:** show values, show the second measure in the label, show totals, show or hide the legend.
- **Number format:** a plain number or currency, with a display unit of auto (K, M, B), none, thousands, millions or billions.
- **Axes:** titles, minimum and maximum, logarithmic scale, and label colours.
- **Colour:** a palette, a gradient scale, or fixed thresholds, plus **Conditional formatting**. A **Color Vision Preview** shows the chart as people with deuteranomaly, protanomaly, tritanomaly or no colour vision would see it, so you can check it stays readable.
- **Backgrounds:** a colour or an image, and a title colour.

## Filters, slicers and interactions
- **Filters** have three scopes: this visual, this page and all pages. Drop a field in the zone you want, then click its chip to choose the operator and values. To change scope, remove the chip and drop it in another zone.
- **Slicers** are controls (shown as a list or as tiles) that filter the other charts on the page.
- **Cross-filtering:** click a bar, slice or point to filter the other charts on the page; click the same one again to clear the filter.
- **Drill-down:** with more than one dimension on Columns, clicking a mark descends to the next level of the hierarchy; the widget remembers the path so you can step back up.
- **Drill-through:** right-click a page tab to make it a drill-through target and list the field names it accepts (for example \`region, product\`). Then right-click a mark on another page and choose the target: the target page opens filtered to that value, with a **Back** pill to return.
- **URL actions** open a link built from a field, such as \`https://example.com/{field}\`.
- **Bookmarks** save the current filter, cross-filter and slicer state. Stories replay them; see [Calculations, parameters and stories](/docs/dashboard-calculations).

## Data versions and refreshing
A line under the toolbar says which **version** of each dataset the dashboard draws from. By default it follows the newest. **Pin** a version to hold the charts steady, or follow again to catch up. A [pipeline](/docs/pipeline-steps) can refresh the dashboard with new data using **Refresh Dashboard**, which checks that the dashboard's fields still exist first. If you edited the layout since the last refresh, a banner says so.

## Exporting
**Export data and chart settings** downloads the chart's data and its settings as JSON, so a figure can be reproduced or inspected. **Export PNG** captures the whole dashboard as \`dashboard.png\`, using the current light or dark theme. Wait for the charts to finish rendering first, or the export reports that a chart did not respond. Research figures include the provenance of the run that produced them.

## Training metrics and the Research module
Loss, accuracy and resource usage from a training run appear on the Dashboard while it runs. The [Research](/docs/research) module also publishes measured figures here as ordinary editable widgets, with frozen provenance for the run behind each one.

## Tips
- Keep one dataset per page where you can; it makes filters predictable.
- Put the dimension on Columns and measures on Rows for most comparison charts.
- Use **Detail** instead of Color when you want more points but a single colour.`,
    },
  },
  {
    after: "dashboard-charts",
    page: {
      slug: "dashboard-calculations",
      title: "Calculations, Parameters and Stories",
      description: "Write calculated fields with IF logic and scalar functions, add parameters that readers can change, build reference lines, trend lines and forecasts, and tell a story with bookmarks.",
      readTime: "6 min read",
      content: `## Calculated fields
Choose **New calculated field** in the field list. Give the field a name and an expression. The expression is evaluated for each row of the dataset, and the result is saved as a new dimension or measure (the Dashboard infers which, and you can override it). A calculated field belongs to the dataset it was written against.

### Syntax
- **Fields** are written in square brackets: \`[Unit Price]\`. A name without spaces or keywords can be written bare.
- **Literals:** numbers (\`10\`, \`.5\`), strings in single or double quotes, \`true\` and \`false\`.
- **Arithmetic:** \`+ - * / %\` and parentheses.
- **Comparison and logic:** \`=\` or \`==\`, \`!=\` or \`<>\`, \`<\`, \`<=\`, \`>\`, \`>=\`, and \`and\`, \`or\`, \`not\` (or \`&&\` and \`||\`).
- **Conditions:** \`IF ... THEN ... ELSEIF ... THEN ... ELSE ... END\`.

### Functions
\`ABS(x)\`, \`ROUND(x, digits)\`, \`SQRT(x)\`, \`LEN(text)\`, \`UPPER(text)\`, \`LOWER(text)\`, \`CONTAINS(text, part)\` (not case-sensitive), \`ISNULL(x)\`, \`IFNULL(x, fallback)\`, \`MIN(a, b, ...)\` and \`MAX(a, b, ...)\`.

### Examples
\`\`\`
[Revenue] - [Cost]
\`\`\`

\`\`\`
IF [Score] >= 90 THEN "High" ELSEIF [Score] >= 60 THEN "Medium" ELSE "Low" END
\`\`\`

\`\`\`
ROUND([Profit] / [Revenue] * 100, 1)
\`\`\`

The editor reports problems such as a missing bracket as you type. Because the expression runs per row, aggregate afterwards: put the calculated measure on a shelf and pick sum, average or another aggregation.

## Parameters
A **parameter** is a named value a reader can change without editing the chart. Create one from the Parameters pane as either:
- **Number range:** a minimum, maximum and step, with a slider.
- **List:** a fixed set of values, chosen from a dropdown.

Use a parameter in two ways:
- **In text:** write \`{name}\` in a chart title or axis title, such as \`Sales above {threshold}\`; it is replaced with the current value.
- **To swap a field:** bind a list parameter to a shelf slot so the reader chooses which column drives the chart. A parameter called Measure that lists Sales, Profit and Quantity lets one chart show any of the three.

## Reference lines and bands
Add a line at a **fixed value**, or at the **average**, **median**, **minimum** or **maximum** of a measure, with a label template where \`{value}\` is replaced by the resolved number. A **band** shades the region between two such values, for example between the average and a target. Reference marks are available on cartesian charts.

## Trend lines and forecasts
Under **Trend / Forecast** a chart can show:
- A **trend line**: linear, polynomial (degree 2 or 3), exponential or logarithmic
- A **moving average**
- A **forecast**: linear, exponential smoothing or moving average, drawn with a confidence band

These are simple fits computed from the aggregated data on the chart. Treat a forecast as an illustration, not a prediction you can rely on. Histograms can overlay a normal (Gaussian) curve, and scatter charts can show cluster centroids.

## Annotations
An **annotation** pins a marker and a short callout to one data point, such as "highest sales month". It points at a category value and a measure, and can take a colour.

## Bookmarks and stories
A **bookmark** saves the dashboard's current filters, cross-filter and slicer state under a name. A **story** is an ordered list of bookmarks, each with a caption. Add steps from your bookmarks, reorder them, write a caption for each, and press **Play story** to walk a viewer through the result one step at a time. Stories are replays of bookmarks, not separate copies, so editing the dashboard later does not leave the story behind.

## Putting it together
1. Build charts and add the filters and slicers a reader will need.
2. Save a bookmark for each view worth showing.
3. Make a story from those bookmarks and caption each step.
4. Pin the dataset version, or let a [pipeline](/docs/pipeline-steps) refresh the data on a schedule.

See [Building charts and dashboards](/docs/dashboard-charts) for the chart types and filters.`,
    },
  },
  {
    after: "deployment",
    page: {
      slug: "deployment-packages",
      title: "Deploying and Publishing Models",
      description: "Deploy a model you trained, or a Hugging Face model with a page for its task, shape the page and check it, download it or publish it to a Hugging Face Space, a model repository, GitHub Pages or your project folder, roll back, and use packages built by pipelines.",
      readTime: "9 min read",
      content: `## Where a deployment starts
Open **Deployment** and press **+ New**, or press **Deploy** on a model in the Model Builder, on a Fine-Tune result or on a model a pipeline run made. The start screen has two tabs:
- **Models you trained:** the models kept in the open project. A model that lives in the project folder is copied into this browser when you deploy it. If the list is empty, train one in the [Model Builder](/docs/model-builder) or save one from code with \`dlway.saveModel(...)\`.
- **A model file:** bring in a model made somewhere else: an **ONNX** file, a TensorFlow.js model (its \`model.json\` with the \`.bin\` files beside it), or the zip a **Teachable Machine** project downloads, with its labels. The files are read in this browser and go nowhere else. What a file says becomes the model's signature; what it cannot say (what the columns and the classes are called, how pictures were scaled, whether scores are probabilities) is asked for in **Inputs and outputs**. See "How the model runs" below.
- **A Hugging Face model:** put a public model in front of people without training anything. Search the Hub for a model that transformers.js can run, paste a model's ID or address, or start from a small one for each task. Before you choose, the card says whether it runs in a browser, the precisions it comes in and their sizes, its licence and whether it is gated. See "A Hugging Face model as a page" below.

Classical models (regression, trees, forests, boosting, nearest neighbours, naive Bayes, support vector machines) are listed under **Models you trained** with a **Deploy** button, and can also be saved as PMML, or as ONNX for the ones that can be written in it. See "A classical model as a page" below.

Each deployment is listed on the left with its state (draft, ready, published or failing), what it builds and when. Packages built by a pipeline are listed below it. The line at the foot says what this project's deployments hold in the browser and links to **Manage storage**.

## A classical model as a page
The page carries the saved model and scores it with **the same code the Studio scores it with**, so its answers are the Studio's to the last digit, including which class a threshold or a forest's vote chooses. It loads no library: the whole site is a few tens of kilobytes plus the model. A column the model read as text becomes a list of the categories it learned; a numeric column gets the range the data had. A model trained on data that a pipeline's fitted preprocessing made (scaled, one-hot, dates split into parts) asks for the **values as they are in your data**, and the preparation travels with it, as for a network: **What visitors enter** on the Inputs tab switches between those and the model's own numbers. The Python apps take classical models too, with the same answers. A nearest-neighbours model keeps its training rows inside it, and the screen warns before you publish them. SVM and AdaBoost percentages rank the classes; they are not calibrated probabilities, and the page's findings say so.

## The model and the page
DLWAY reads the model and the table it was trained on and writes down what goes in and what comes out: the fields with their types, ranges and categories, an image's size, the class labels, each output of a model with several. That is the model's **signature**, and everything below is made from it, so the page, the module and the checks cannot disagree about what the model takes. A field's range, starting value and typical value come from the data the model was trained on: if you never profiled that dataset in the Data Hub, Deployment works them out when you open the deployment.

Under **Inputs and outputs** you can correct it. (A Hugging Face model has **Model** here instead.) A fact that could not be found (the labels of a model saved from code, a field's range) is listed as a finding with one control to answer it. A blank required field is an error on the page, never a 0.

## A model trained outside the browser
A run made by the Python runner on your GPU and brought back (see [Portable Projects](/docs/portable-projects)) deploys like any other model. If the run recorded its sample answers (runs made from now on do), the checks include **Answers as the run that trained it**: the converted copy in the page is asked the same rows and has to give the same numbers, or publishing is blocked (with weights stored at lower precision it is reported instead). The model card says where it was trained.

## Visitors enter their own values
A model trained on prepared data reads numbers a visitor does not have: a standardised income, a column of 0 and 1 for each plan. When the project knows how the data was prepared, Deployment can ask for the values as they are in your data (the income in money, the plan from a list, a date from a date control) and do the preparation itself, with the numbers it learned.

It finds the preparation in two places: a pipeline's **Fit preprocessing** step (it is found by following what the model was made from: the training run, the prepared data, the preparation fitted on the data before it), or the preparation a model was saved with. If it finds one, the **Inputs and outputs** section has **What visitors enter**, with the values in your data as the choice when they can be used, and the numbers the model reads as the other. The page, the Python apps and the CSV scorer all follow it.

- **What goes with the model:** filling missing values (mean, median, mode, a constant), standardising, min-max scaling, clipping and capping outliers, one-hot, ordinal and frequency encoding, grouping rare categories, case and spaces, the parts of a date, TF-IDF over a fitted vocabulary, and renaming. Steps that choose rows (filters, sorting, resampling) and training-only steps are left out, since there is one row to answer.
- **A blank** is allowed where the preparation fills it, and the model is given what it was trained with: the same answer as typing the average.
- **A scaled target** is given back in the units of your data.
- **A step that cannot go** (casting a type, binning, target encoding, a formula column, PCA, and others) is named, and visitors then enter the numbers the model reads.
- **Checked:** the Checks section runs the preparation beside the real fitted pipeline on made-up rows (each category, both ends of every range, a blank where one is allowed) and the numbers must match. Dates are read year first (2021-03-05) or month first (3/5/2021).
- **Scored on rows the model did not learn from:** when the model was evaluated (an **Evaluate** step, or a run in Model Builder) on the test rows of data that has a \`split\` column, the Checks section gives the page up to a thousand of those rows, as your data has them, and compares the score with the one the Evaluate step recorded. Two points apart is fine (more when only a sample of a large set is scored); further apart is a warning, because it usually means the page prepares its input differently from how the model was trained. It never stops a build. It is skipped, with the reason, when nothing recorded an evaluation, the data has no split, or the preparation changed the target for good (a log, an encoding). A page that takes the prepared numbers is scored on the prepared test rows. If the page runs from weights stored at 16 or 8 bits, the score is the smaller model's.

A text model whose text was tokenised in the preparation reads typed text the same way: the scheme and the vocabulary come from the preparation, not from DLWAY's own hashing.

## Make the page yours
**App** edits the page beside a live preview. The preview is the bundle itself, running in a sandboxed frame that cannot reach the Studio, so what you see is what ships.
- **Page:** the title, a tagline, the accent colour, the shape of the corners, light, dark or the visitor's own setting.
- **Blocks:** which parts appear and in what order: a header and a description, the form and the answer (always shown), examples, a batch tab that scores a CSV and offers the results as a download, the model's details and a disclaimer.
- **Inputs:** a number box or a slider, a drop-down, a switch, a text box, or a picture that can be dropped, chosen or taken with the camera. The Studio takes the photo and hands it to the page, because the sandbox has no camera of its own.
- **Examples:** type values in the preview and press **Add the current values** to make an example a visitor can click.
- **Words:** every visible string can be changed.
- **Works offline and can be installed:** the page keeps itself in the visitor's browser after the first visit.

## Targets
Each target is made from the same bundle.

| Target | What it is |
| --- | --- |
| Web app | A folder: \`index.html\`, \`app.json\`, the model as standard TensorFlow.js files, the runtime, sample inputs, a README. Host it anywhere. |
| Single HTML file | The same page as one file that opens from disk or an email. Best for small models. |
| Widget | \`<dlway-model src="…">\`, a web component that keeps its styles to itself, and an iframe that sizes itself. An example page is included. |
| JavaScript module | \`predict()\` with types written from the model, and snippets for plain JavaScript, React, Vue and Svelte. |
| Model files | The TensorFlow.js files and a model card, and the model as an ONNX file where it can be written as one. \`tf.loadLayersModel("model/model.json")\` loads the first with no DLWAY code. |

### Python targets
The same bundle as an app that runs in Python. The model runs on **ONNX Runtime** wherever it can be written as an ONNX file and that file has been held to TensorFlow.js's numbers (see "How the model runs"): a small install, with no TensorFlow. Otherwise it runs on Keras (tf-keras with TensorFlow), rebuilt from the layers and weights TensorFlow.js saved. Either way it gives the same numbers: each family of layers the Model Builder draws was compared with TensorFlow.js, on both.

| Target | What it is |
| --- | --- |
| Streamlit app | \`streamlit_app.py\`: a form with a control for each field as on the web page, examples, the answer with bars, a tab that scores a CSV, and a Dockerfile. |
| Gradio app | \`app.py\`: an interface with the same inputs and examples, and a CSV tab. |
| REST API | FastAPI: \`POST /predict\`, \`POST /predict/batch\`, \`GET /signature\`, \`GET /healthz\`, request types written from what the model takes, an optional \`X-API-Key\` (set \`DLWAY_API_KEY\`), and a Dockerfile. The documentation is at \`/docs\`. |
| Notebook | \`model.ipynb\`: loads the model, predicts, self-tests. It unzips the download itself on Colab or Kaggle. |

Each folder holds the model, \`dlway.json\`, \`tests.json\`, the page's description (\`app.json\`, which the apps read, so editing it changes the app), \`dlway_runtime.py\`, \`selftest.py\`, a pinned \`requirements.txt\` and a README. When an app starts it runs the bundle's test cases and shows a failure in place of the form, and the model's own files are checked against their hashes, so a damaged download is said, not answered with. A model that reads through a Hugging Face encoder, or takes audio, cannot be made into a Python app yet, and the card says why. An app on Keras needs TensorFlow, a large install (a few hundred megabytes), so a free host can take a minute to start one; an app on ONNX Runtime does not.

Keras 3 cannot read the layers TensorFlow.js writes, which is why an app on Keras pins tf-keras.

## How the model runs
The **Targets** section starts with a card, **How the model runs**:

- **In the browser** the page runs the model on TensorFlow.js, or, once the ONNX file is offered, on **ONNX Runtime Web**. ONNX Runtime Web is a 50 KB script and a 13 MB engine from jsDelivr (pinned, the script under an integrity hash, kept by the browser); TensorFlow.js is 1.5 MB. The answers are the same.
- **WebGPU** is off unless you turn it on ("Where the visitor's browser has it"). Turned on, a page opened in a browser that has WebGPU also loads its library's WebGPU build (TensorFlow.js's WebGPU back end, 318 KB; or ONNX Runtime's WebGPU build, a 22.6 MB engine in place of the 12.4 MB one), runs the model's sample inputs on it, and uses it only if every answer matches. Anywhere else, or if an answer differs, the page runs as it does without the option (TensorFlow.js on WebGL, ONNX Runtime on WebAssembly), and its details say why. On one laptop, one answer at a time, TensorFlow.js was faster on WebGPU (4 to 8 ms against 10 to 16 on WebGL) and ONNX Runtime slower (5 to 16 ms against under 2 on WebAssembly for small models); larger models, phones, Firefox and Safari were not measured. The preview always runs the usual engine; turn on "Speed on this device" and open the published page to time WebGPU. A page that works offline keeps the WebGPU files once a visit has fetched them with its worker running (from the second visit).
- **In Python** the apps run on ONNX Runtime wherever they can, and on Keras otherwise or when you ask for it.
- **Weights** can be stored as 32-bit numbers (as trained), 16-bit floats (half the size) or 8-bit integers (a quarter), in the standard TensorFlow.js way, which TensorFlow.js and the Python runtime both read. The card shows the size each saves and how far the answers move before you choose, measured on inputs made from the shape of what the model reads (not on your data's held-out rows, which a deployment does not keep: score a smaller model on your own data before relying on it). The ONNX file is written from the same numbers as 32-bit values, so it stays the same size.

An ONNX file is offered only after a check. DLWAY writes the model as ONNX (every layer the Model Builder draws is covered: dense, merge, normalisation, convolution and pooling in one to three dimensions, separable and transposed, embeddings, simple, LSTM and GRU layers, bidirectional wrappers), TensorFlow.js answers some inputs made from the shape of the model's input, and ONNX Runtime Web, running in a sandboxed frame like the preview, answers them again from the ONNX file, together with the bundle's own sample inputs. Every number has to agree. A layer the exporter does not know is named, and the model carries on as TensorFlow.js and Keras. Nothing under a page you published changes until you publish again.

### Size and speed
Under the weights card, **Size & speed** lists every way the model can run side by side: each engine (TensorFlow.js, ONNX Runtime Web on WebAssembly) at each weight precision, with the **download** a visitor fetches the first time (the browser keeps it after that), the **memory** the model needs, its **held-out score** at the precision you chose, the **first** and **typical** prediction time, and how far its answers move from the 32-bit reference.

**Measure on this device** times the model here, with the page's own runtime. Two things to know about what it shows:
- TensorFlow.js widens 16- and 8-bit weights to 32-bit when it loads them, so a prediction takes the same time at every precision. What a smaller precision changes is the download and, a little, the answers. The table says so, and measures once.
- The table may suggest a precision (for example when 8-bit is a quarter of the size and its answers match on the sample inputs). It **never applies it**: nothing changes until you choose it.

### Speed on a visitor's device
Turn on **Let visitors time the model on their own device** under **App** (off by default), publish, and the page's About section gains **Speed on this device**. It runs the model ten times on the visitor's device and shows a short code such as \`DL1~ios~safari~webgl~88~61~10~6~4~QK\`: a coarse device class (Android, iPhone or iPad, computer), a browser class, the engine, the first and typical time in tenths of a millisecond, and the cores and memory the browser reports. **Nothing is sent anywhere**: the visitor reads the code out or copies it.

Paste a code into **Measured on other devices** in the Targets tab. Two letters at its end are checked, so a mistyped character is refused instead of believed. The table then lists "iPhone or iPad, Safari: 7 ms" beside your own measurement.

### Bringing in a model file
**A model file** on the start screen takes an ONNX file or a TensorFlow.js model. The file is read here, and what it says becomes the signature: the shape of the input says whether it is a row of numbers, a picture (channels first, as PyTorch writes it, or last) or raw numbers; the operator that ends the model says whether its scores are probabilities. A file with several inputs, a size that is not fixed, a batch fixed above 1, weights kept in other files, or an output that is a list of maps cannot be made into a page, and the card says which and how to export it again (for PyTorch, \`external_data=False\`; for scikit-learn's skl2onnx, \`options={id(model): {'zipmap': False}}\`). A scikit-learn classifier's probabilities are read as probabilities, and its label is shown beside them. For an ONNX file there is no TensorFlow.js model to say what the sample inputs should answer, so ONNX Runtime does, when the file is brought in: they hold every copy of the page and every Python app to those answers, and they do not show that the model is right. A Teachable Machine download is opened, its labels become the classes, and its pixel values are set to the range -1 to 1.

## Checks
**Checks** runs when the page is built and says what passed:
- the inputs and outputs are known;
- the bundle loads in the runtime that ships with it;
- every output has the right form;
- sample inputs, made from the signature and never from your training rows, give the answers the Studio gave;
- the page runs in the preview.

It measures the download size, the load time and the time for one prediction on each back end the browser offers, and it warns about what looks like personal data in the examples, the page's words, the model card or the sample inputs; a model card with no licence or no limits; a design edited after training; and a large download. A failing check blocks publishing and says what to do.

## Download
**Download** gives each ticked target as a zip (the single file as the file itself). Each is a release too, kept in this browser.

## Publish
Publishing opens when the checks pass and the build matches the page as it is now.

### Hugging Face
**Sign in with Hugging Face** opens a popup, you agree on huggingface.co, and the Studio is signed in for a few hours; the section says when it ends and offers **Sign in again**. DLWAY asks only to make repositories in your account and reach the ones it made. Or **Use a token instead**: paste a token with write access, which is checked and the permission it lacks is named. The token stays in this browser and is sent only to huggingface.co. One connection serves the whole Studio, including the [Data Hub's](/docs/data-hub) Hugging Face step.
- **Static Space:** free for everyone. DLWAY makes a public Space in your account, fills it, and shows its address. Publishing again updates it so that it holds exactly the new release. A Space made with a token can only be updated with that token.
- **Model repository:** the model's files and card as a repository, for people who want the model rather than the page. Hugging Face keeps every earlier version in its history.

### GitHub Pages
A repository in your account with Pages switched on, made with the token in **Settings → Source Control**. A fine-grained token needs Contents (write), Pages (write) and Administration (write); a classic one needs the \`repo\` scope. The repository is public, which a free account needs for Pages.

### A Python Space on Hugging Face
The Gradio app runs as a Gradio Space; the Streamlit app and the API run as Docker Spaces. Hugging Face sells the compute these Spaces run on: **creating a Gradio or Docker Space needs a paid plan** (PRO, or Team or Enterprise for an organisation), which the card says before you start. A static Space is free. The Space takes a few minutes to build the first time, since it installs TensorFlow.

### GitHub, then Streamlit Community Cloud
The Streamlit app is pushed to a public repository in your account, with the token in Settings. Streamlit has no way to make an app from outside its own page, so you finish there: open share.streamlit.io, choose *Create app*, then *Paste GitHub URL* and paste the address the card gives you (the repository's \`streamlit_app.py\`). Nothing here is hosted by DLWAY.

### Project folder
The files are written to \`deploy/<name>/\` in the open project folder, replacing that folder as a whole, so your own source control and CI pick them up.

### Releases, roll back, newer models
Each publish is a release. The live release and the one before it are kept for each place, with the latest build, and older ones are let go when a new one is made. **Roll back to this** sends a kept release again. When the model is trained again from the same design, or fine-tuned, a banner offers the newer model with its accuracy beside the current one, and **Update to it** points the deployment at it; what is live stays as it is until you publish. The list marks such a deployment **Out of date**.

**Share it** shows the live address, a QR code, the iframe and web-component code with the address in it, and a picture for link previews (the social card) to download and put next to the page.

### Taking it down
**Unpublish** deletes the Space or repository, or switches Pages off (the GitHub repository stays). If Hugging Face does not let a sign-in delete, the screen links to the Space's settings page and does not ask for a wider permission.

DLWAY hosts nothing. The page lives in your account until you take it down, and anyone who can open it can also download the model.

## A Hugging Face model as a page
A model from the Hub is deployed as a page with the form its task needs, and is published, downloaded and rolled back like any other deployment. The model runs in a web worker in the visitor's browser, on the graphics chip (WebGPU) where that suits and on the processor (WebAssembly) otherwise. What a visitor enters stays on their device; the model's files come from Hugging Face the first time, and the browser keeps them.

| Task | The page asks for | And shows |
| --- | --- | --- |
| Text classification, fill in the blank, audio classification | a text, or a sound | the likeliest answers with bars |
| Zero-shot text and picture classification | a text or a picture, and the labels to sort it into | the labels, scored |
| Entity recognition | a text | the names marked in the text, one colour to a kind |
| Question answering | a question and a passage | the answer, marked in the passage |
| Summarisation, translation, captioning | a text or a picture (and, for a model that translates between many languages, the two languages) | the text |
| Chat and text generation | a message, in a conversation that goes on | the answer, written as it comes, with a Stop button |
| Speech to text | a sound file, or the microphone (the visitor presses **Record**) | what was said, with when if asked |
| Object detection | a picture | a box drawn on it for each thing found |

The sections of such a deployment:
- **Model:** what the Hub says (runs in a browser, licence, gated, the commit the page is pinned to), how it runs (the processor, the graphics chip or automatic, and the precision on each, with its size), the task's settings (a visitor can change the ones marked), and where the files come from. A first visit costs what the card says; a page asks before it downloads more than 40 MB.
- **Copy the model into the page:** the model's files are published with the page, so it does not depend on the Hub. The page is then as large as the model. A gated or private model cannot be copied, since its owner has not said everyone may have it, and GitHub does not take a file over 100 MB.
- **App** and **Publish:** as for a trained model: the title, look, words, examples and model card, then a Hugging Face static Space, GitHub Pages, the project folder, or a download. There is no model repository to make (the model is on the Hub already), and the web component is for trained models; an iframe embeds the page, and asks for the microphone or camera only when the page uses it.
- **Checks:** whether transformers.js can run it, that the precisions chosen are in the repository, that a visitor is allowed to download it, the licence, what a first visit downloads, and that the bundle is whole. **Run the model in the preview** loads it and asks it a question of its own, on this device.

The page is pinned to the commit of the model it was set up with, so it does not change when the model's owner changes the model; **Use the latest** moves it. If the owner deletes the model, a page that loads from the Hub stops working, which is what copying the files in prevents.

### The Python apps of a Hugging Face model
**Targets** can also hand the model on as a Streamlit app, a Gradio app or a REST API that runs it with transformers and PyTorch on a machine you run it on. They cover every task the page serves, and ask for what the task needs: a text, a picture or a recording, and besides it the labels to sort into (zero-shot text and picture classification), the question and the passage it is about, the languages of a translation by a model that knows many, or how sure a box must be (object detection, which draws the boxes on the picture). The settings you chose for the page (the labels it starts with, how many answers are listed, how long an answer may be, the instructions to a chat model) are the app's starting values. Audio needs ffmpeg. Summarising, translating, answering questions and captioning use transformers 4.57.6, the last version that still has those pipelines (transformers 5 removed them), and their Gradio apps the newest Gradio that works with it; the app's requirements say so. They are downloads: DLWAY does not publish them to a Space.

## Packages built by pipelines
A pipeline's **Build Package** step turns a trained model into a package: a browser demo page, the model file, or both, plus a \`manifest.json\` that lists every file with its hash. Before packaging it checks the model with one input in a worker (unless you turn the check off). Rebuilding the same model the same way gives the same package hash. Put a **Quality Gate** in front of it: with a gate's decision connected, the model is packaged only if the decision approves that very model, and a rejection ends the run as "gated". Packages are listed on the left of Deployment with a **Download .zip**, and can open the packaged model as a deployment.

## Keeping a live page up to date
A deployment you published once can be kept current by a pipeline. The **Retrain a model and keep a live page up to date** template (in **Templates**) reads a dataset, trains a model graph, evaluates it, passes it through a **Quality Gate** and ends in **Publish Deployment**, which builds the deployment you pick with the new model and sends it to the place you chose. Schedule the pipeline and the page follows the data.

- **Nothing is sent unless everything passes:** the gate must approve this very model, and the build must pass the same checks as the Deployment section's. A refusal or a failure ends the run with the reason and leaves what is live exactly as it was.
- **What is sent is what you set up.** The page, the corrections to what the model takes and gives, how the model runs and how its weights are stored are read from the deployment, so editing them there changes what the next run publishes. Once the new model has been published, the deployment follows it, and the banner that offers a newer model clears.
- **Hugging Face needs a connection that is still good.** A token you pasted in **Deployment → Publish** does not run out, which is what a run with no one there needs. A sign-in lasts a few hours: when a run you started by hand finds it has run out, the step asks for one click to sign in again and goes on; a scheduled run cannot ask, so it stops and says to paste a token or sign in and run again. GitHub uses the token in **Settings → Source Control**.
- **It is never retried by itself and never reused:** running it again publishes again. Each publish is a release, so an earlier one can be sent again from the Deployment section.

A package is a ready-to-use file set, not a running endpoint. Packages are kept in this browser's storage; **Manage storage** opens the Projects **Storage** tab, where each is listed with its size and can be deleted. Deleting one does not affect files you downloaded or published, and the model it was built from stays.

## Gate conditions
A quality gate compares an evaluation with thresholds you set, or with a baseline evaluation. For classification you can use accuracy, macro and weighted precision, recall and F1; for regression, the error and fit metrics the evaluator reports. A missing or undefined metric fails its condition, and a baseline comparison is only made when both evaluations used the same task, partition, classes and dataset version. See [Pipeline step reference](/docs/pipeline-steps).

## Data and privacy
Building, checking and previewing run in your browser; nothing is uploaded until you publish, and then it goes from your browser to your own Hugging Face or GitHub account. A model that reads text or pictures through a Hugging Face encoder downloads that encoder the first time. A Hugging Face model's page is the same: what a visitor enters stays on their device, and the model's files come from the Hub (or from the page, if you copied them in). Asking the Hub about a model sends only its name, and your token if you have connected one, straight to Hugging Face. See [Privacy and storage](/docs/privacy-and-storage).`,
    },
  },
  {
    after: "ai-copilot",
    page: {
      slug: "copilot-agent",
      title: "AI Copilot Reference",
      description: "Providers and keys, chat and agent mode, the tools the agent can use and which ones ask first, slash commands, DLWAY.md memory, hooks, custom agents and commands, MCP servers, undo and spending limits.",
      readTime: "8 min read",
      content: `## Open the Copilot
Open the Explorer and choose **AI Copilot** in the sidebar, or press Ctrl+Shift+A. It has two modes, **Chat** and **Agent**, a message box with slash commands, a transcript that shows each tool call as a card, and a cost footer.

## Connect a provider
Under **Settings → AI → Provider and model**, create a connection:
- **Anthropic**, **Google Gemini**, **OpenAI** and **DeepSeek**, each with its own endpoint and key
- **Anthropic-compatible** or **custom OpenAI-compatible** services, where you enter the base URL yourself. For a service that speaks Anthropic's Messages API (for example Kimi Code), enter its base URL and the model name and key that service issued. Agent mode works with these.

Choose the model and use **Test connection**. The key stays in session memory unless you enable **Remember key on this device**. Model calls pass through the DLWAY backend, and the agent's tools (reading and editing files, running code) run in your browser.

## Ollama and other model servers
Select **Custom OpenAI-compatible** and enter the server's API base URL, model ID and key:

| Server | Example base URL | Model and key |
| --- | --- | --- |
| Ollama | \`http://localhost:11434/v1\` | A model you have pulled; use \`ollama\` as the key for local Ollama, which ignores it. |
| LM Studio | \`http://localhost:1234/v1\` | A model served by LM Studio; use its configured credential, or a nonempty placeholder if authentication is disabled. |
| vLLM or another compatible server | \`https://models.example.com/v1\` | The model ID and credential configured by its operator. |

Use **Refresh models**, select an available model ID, then **Test connection**. DLWAY calls the server's chat-completions endpoint; it does not download or start models. Chat, structured JSON, images and tool use depend on the server and model. The connection test checks structured JSON; test the features you need with your chosen model.

These URLs are reached from the DLWAY backend. \`localhost\` refers to that backend's machine or container, and cannot reach a hosted user's laptop. Run DLWAY alongside your local server, configure an address reachable from your backend, or use an approved company gateway. Production blocks private AI hosts by default; the installation operator can explicitly enable \`AI_PROVIDER_ALLOW_PRIVATE_HOST=true\` for an installation that needs them. Development permits them automatically. Industry deployments require approved HTTPS origins, approved models and server-managed internal credentials, even when the underlying model server is Ollama.

**Give a local server a large enough context.** Agent mode sends about 5,000 tokens before your first word, and Research sends whole pages. Ollama's default context on a small graphics card is shorter than that, and it cuts the request without saying so: start it with \`OLLAMA_CONTEXT_LENGTH=16384\`. Models that think before answering are asked not to when they run on your own machine, since on a small card the thinking can take minutes.

What to expect from a small local model: in a check on a 6 GB laptop card with two Qwen models (about 7 and 9 billion parameters), Copilot's chat and agent did a write-and-run task correctly in under half a minute, while the Studio Agent took minutes to plan and often planned something other than what was asked.

See the server documentation for [Ollama](https://docs.ollama.com/api/openai-compatibility), [LM Studio](https://lmstudio.ai/docs/developer/openai-compat), or [vLLM](https://docs.vllm.ai/en/latest/serving/online_serving/openai_compatible_server/).

The built-in model list names Claude Opus 4.8 (most capable), Claude Sonnet 5 (recommended) and Claude Haiku 4.5 (fastest); you can switch model mid-conversation with \`/model\`.

## Chat and Agent
- **Chat** answers questions about your code and data in the context of the open files.
- **Agent** runs a loop in your browser: it plans, calls tools, reads the results and continues until the task is done or it reaches the maximum iterations per turn. The server route only relays model calls.

## What the agent can use
Tools are grouped by how much they can change:
- **Read only (no prompt):** read file, list files, glob, grep, git status and diff, diagnostics, open in editor, web fetch, web search, read notebook, read the todo list, the pipelines tools that list, inspect, summarise runs, and show operations and assets, and the deployment tools that **list** and **show** deployments and **check** one (a check builds the page in memory and sends nothing anywhere).
- **Edits (asks, unless you auto-approve edits):** write file, edit file, multi-edit, edit notebook, **save a pipeline draft** (a draft is saved, never published or run) and **make a deployment** for a trained model (a record: nothing is built or published).
- **Execution (asks):** run Python (in the browser, or on an [attached kernel](/docs/remote-compute)), **run a pipeline**, which starts real work, and **publish a deployment**, which builds it, runs every check and sends it to a Hugging Face, GitHub or project-folder place you name, using the connection kept in this browser. The agent cannot sign in or paste a token for you.
- **Spawning (asks):** start a **subagent** (the task tool) to work on a side task with its own context.
- **Planning:** the agent can present a plan with \`exit_plan\` and wait for your approval before changing anything. In plan mode only read-only tools are available.

The todo list keeps multi-step work visible while it runs.

## Permission modes
Under **Settings → AI Copilot → Agent mode**, choose how far the agent acts alone:
- **Ask before every mutation**
- **Auto-approve edits, ask for execution**
- **Auto-approve everything**

Read-only tools never ask. When a card asks, you can allow once, deny with a reason or "always allow" that tool for the session. Denying a call tells the agent so, and it adapts.

## Undo, checkpoints and context
- **Checkpoints and diffs:** before the first change to a file in a turn, the original is captured. \`/undo\` reverts the last turn's changes, and each edit shows a diff.
- **Compaction:** when the conversation grows large, \`/compact\` (or automatic compaction) summarises it to free context.
- **Images:** you can attach images for models that read them.
- **Resume:** \`/resume\` returns to a previous session.

## Slash commands
Type \`/\` to open the list. The built-ins are:
- \`/help\`, \`/clear\`, \`/new\`, \`/compact\`, \`/cost\`, \`/model\`, \`/status\`, \`/memory\`, \`/permissions\`, \`/resume\`, \`/todo\`, \`/undo\`, \`/settings\`, \`/export\`
- \`/init\`: generate a \`DLWAY.md\` project memory file
- \`/review\`: review the changes against git HEAD
- \`/fix\`, \`/explain\`, \`/test\`, \`/doc\`: act on the active file

## Project memory: DLWAY.md
A \`DLWAY.md\` file at the project root is read at the start of every conversation, so the agent knows your conventions. A \`DLWAY.md\` inside a folder is picked up when the agent touches files there. Memory files can include other files with \`@path/to/file\`. **User memory** in the Agent mode settings applies across every project.

## Hooks
Hooks run automatically around the agent's actions. Declare them in a \`## Hooks\` section of \`DLWAY.md\`, with a subsection per trigger and a bullet per action:

\`\`\`
## Hooks

### After write_file
- Run \`print("file written")\`
- Check types

### Before run_python
- Block if the input contains \`os.remove\`

### On SessionStart
- Remind me to check the data version
\`\`\`

Events are PreToolUse, PostToolUse, UserPromptSubmit, Stop, SubagentStop, PreCompact, SessionStart, SessionEnd and Notification. A hook can run Python, run diagnostics, block a call that contains a keyword, or show a message. A browser has no shell, so a hook that names a command-line tool such as a linter can only show its text; it does not pretend to run it. Hooks time out after ten seconds.

## Custom agents and commands
- **Custom agents** are Markdown files in \`.dlway/agents/\`. The front matter sets a \`name\`, \`description\`, the \`tools\` the agent may use and an optional \`model\`; the body is its system prompt.
- **Custom commands** are Markdown files in \`.dlway/commands/\`. The file name becomes the slash command, an \`argument-hint\` can be given, and \`$ARGUMENTS\` in the body is replaced by what you type after the command.

## MCP servers
**Settings → AI Copilot → MCP servers** adds extra tools over the Model Context Protocol. The browser can use servers that speak SSE over HTTP; stdio servers need a subprocess, which a browser does not have. The server must send CORS headers that allow the Studio's origin, and many servers built for command-line clients do not do that out of the box. MCP tools are not offered in plan mode.

## Costs
**Settings → AI Copilot → Spending limits** shows what Copilot has cost so far and lets you set a **daily** and a **monthly** budget in US dollars. \`/cost\` prints the token and cost breakdown of the current session.

## Privacy
Only the text of your messages and the tool results you allow are sent to the provider you chose. Nothing is sent until you send a message. See [Privacy and storage](/docs/privacy-and-storage).`,
    },
  },
  {
    after: "ai-copilot",
    page: {
      slug: "using-ai-offline",
      title: "Using AI Offline",
      description: "Offline AI keeps every AI request on your computer: DLWAY's AI services are refused and analytics is paused. Connect a model running on your own machine and the canvas bar edits your model with it.",
      readTime: "6 min read",
      content: `## What Offline AI does
**Settings → AI controls → Offline AI** is one switch. While it is on:
- DLWAY's AI services (the Copilot, the Studio Agent, Research extraction, completions, model tests) are **refused in your browser before any request is made**, and any that was already running is stopped;
- **usage analytics is paused entirely**, not just the AI events;
- the only AI destination allowed is a model server you run on this computer, called from your browser (below).

The check is made where every request already passes, so it covers \`fetch\`, \`XMLHttpRequest\`, WebSocket and beacon calls. A header mark, **Offline AI**, shows while it is on.

Under the switch, a **request log** lists every request the guard saw while it was on: when, the method, the address (origin and path, never the query), what kind it was, how many bytes were sent, and whether it was allowed. **It never holds a payload, a header or a credential.** Export it as text if an administrator wants to see it.

## What it does not cover
It is about **AI traffic only**. The Studio page itself is served by DLWAY, so loading it needs the network; something you start yourself (a Kaggle or Hugging Face import, publishing a page) still uses it. A Studio that works with no network at all is a separate piece of work.

With Offline AI on, the **Copilot** (the AI Copilot tab in Explorer) and the **Studio Agent** use the model on this computer connected below, called from your browser, with no key. Without one they say so. The Agent's approvals are then kept in your browser (turn Offline AI off and you review a plan again), after the same checks of scope. An installation under an industry policy records every approval on its server, so its Studio Agent does not run with Offline AI on. Agent work needs a model that can call tools, with a context of 16k or more. The rule-based assistants (formula explanations, fixes, insights) never use a model and keep working.

With Offline AI off they use the provider set under **Copilot Provider**, and their messages go through a DLWAY route. They can run on a model on your computer that way too when the Studio itself runs on your computer (\`npm run dev\`): choose **Custom OpenAI-compatible** under Copilot Provider, with the server's address and \`/v1\` (Ollama: \`http://127.0.0.1:11434/v1\`) and any key. The Copilot's tool loop runs in your browser; the Studio's server only passes the messages on to that address, which a hosted Studio cannot reach. Tried with \`qwen2.5:7b\` and \`qwen3.5:9b\`: the Copilot's chat and agent modes work (a write-and-run task took 14 to 22 seconds); the Studio Agent runs, but plans more slowly and less reliably than with a large hosted model.

## A model on this computer
In the same card, **A model on this computer** connects the Studio to a server you run yourself: **Ollama**, the **llama.cpp** server or **LM Studio**, anything that speaks the OpenAI chat format on a loopback address (\`localhost\` or \`127.0.0.1\`; any other address is refused).
1. Start the server so that it allows this page to call it. For Ollama: \`OLLAMA_ORIGINS=<this page's address> ollama serve\`, then \`ollama pull <model>\`. In LM Studio, start the server and turn on "Enable CORS".
2. Press **Connect**. **Nothing is called until you do.** The Studio asks the server for its models and lists them.
3. Pick a model and press **Test**. It asks for a one-line JSON answer and tells you how firmly the server can hold the model to a shape: to a JSON schema (best), to "a JSON object", or to plain text that is checked afterwards.

The browser may ask once whether this site may reach devices or apps on your computer. Allow it, or Connect fails.

The Studio calls the server **from your browser**; DLWAY's servers never see the request or the answer. What it sends is the model on your canvas, as text, and your request. No cookie, token or header that identifies you is sent.

Edits have been measured on **one laptop only**, with two Qwen models of about 7 and 9 billion parameters: most requests came out right, and both models often guessed which layer was meant instead of asking. A smaller model is likely to need the typed commands more often. A wrong answer is checked and shown to you before anything changes.

## The canvas bar
In the Model Builder, **Ctrl J** (⌘ J) opens a bar on the canvas: "Tell the canvas what to change…". It works with **no model and no network**:
- it reads typed requests such as \`add dropout 0.3 after Dense 1\`, \`add a conv block with 64 filters after MaxPool2D 1\`, \`set Dense 2 to 256 units\`, \`remove Flatten\`, \`connect Conv2D 1 to Dense 1\`, \`train for 20 epochs\`;
- it **never guesses**: a name that fits two layers ("Dense" with two on the canvas) is a question with buttons; an out-of-range value is refused with the limit; a request it does not fully understand is said not to be understood, not half done;
- it shows **what the edit would do** (layers added or removed, settings changed, and which layers now receive a different size) and changes nothing until you press **Apply**. Apply is **one undo step**;
- it **answers questions** about the model from DLWAY's own checks, with what they found shown beside the answer: \`what is wrong?\` (the problems and their fixes, or that there are none), \`explain Dense 1\` or \`explain the first Dense layer\` (what the layer is, what it takes and gives here, its weights and settings), \`what does Dropout do?\`, \`why is my model slow?\` or \`how many parameters?\` (where the weights are, what the model ends in), \`why did training fail?\` (the last run's error, and the problems expected to make a run fail) and \`is ReLU 2 dead?\` (the last run's X-ray findings). No model is asked, so it says nothing the checks did not find. The Studio Agent has the same answers as \`builder.explain\`.

Every edit is run first on a copy of the model and checked by the same engine as the canvas. An edit that would add an **error** is not offered, and the engine's own message is shown; a warning it would add is shown beside it.

While a proposal waits, **the canvas draws what the edit would leave**: new layers dashed and marked *new*, layers whose settings change marked *changed*, and a note that it is not applied yet. Nothing on the canvas can be edited during the preview; **Apply** makes it real, **Discard** (or a new request) puts the canvas back.

With a model on this computer connected, a request the typed commands do not read goes to that model, and what it writes is checked and shown the same way. **Measure on the canvas tasks** (beside Test, in Settings) asks the model the evaluation's requests that the typed commands do not read and DLWAY's checks do not answer, marks its answers, and says what it is good for: *good for edits* (three in four right, few wrong), *edits often wrong: check each*, or *not recommended for edits*. The result is kept in this browser for that server and model. It takes about half a minute for a 7B model on a laptop graphics card. It gets one retry when its answer cannot be used, told why. If it chooses not to edit, its words are shown as its words, not as fact.

## The Studio Agent and the canvas
When the Studio Agent works on a model design it has two capabilities of its own, \`builder.describe\` (read the design as text under its canvas names) and \`builder.edit\` (up to eight edits, checked the same way, applied together or not at all). An edit it makes is written as a new version of the same design, which the open canvas takes in as one undoable edit, and is covered by the Agent's own **Undo**. They work with whichever model the Agent uses, and need no network of their own.`,
    },
  },
  {
    after: "privacy-and-storage",
    page: {
      slug: "settings-and-account",
      title: "Settings and Account",
      description: "Every Settings section explained: account and security, appearance, editor, shortcuts, data and pipelines, notifications, compute, source control and the AI Copilot options.",
      readTime: "5 min read",
      content: `## Opening Settings
Press Ctrl+, or choose the gear at the bottom of the sidebar. Sections are grouped as **Account**, **Workspace** and **AI**. Many places in the Studio link straight to the section that explains a setting.

## Account
- **Profile:** who is signed in to DLWAY in this browser.
- **Security:** two-factor sign-in with an authenticator app (TOTP) and your password.
- **Connected accounts:** outside accounts linked to this one, such as GitHub and Google sign-in.

Sign-in uses short-lived access tokens with refresh rotation, and password reset is by email.

## Workspace
- **Appearance:** light, dark, or follow your system.
- **Editor:** font family (Fira Code, Cascadia Code, JetBrains Mono, Consolas or the system monospace), font size, word wrap, line numbers, cursor style, line highlight, format on paste and format on save.
- **Keyboard shortcuts:** rebind any Studio shortcut, or **Reset All**. See [Keyboard shortcuts](/docs/keyboard-shortcuts).
- **Data and pipelines:** how much automatic analysis the Data Hub shows (Off, Quick or Complete), how many pipeline runs are kept, how stubbornly failed steps retry, and what a new schedule does about missed runs. See [Running pipelines](/docs/pipeline-runs-and-schedules).
- **Notifications:** alerts for jobs that finish while you work elsewhere. See [Jobs and notifications](/docs/jobs-and-notifications).
- **Compute:** where Python runs, in this browser or on a Jupyter or Kaggle kernel you attach. See [Remote compute](/docs/remote-compute).
- **Source control:** the identity, token and remote used by the git client: remote URL, GitHub username, personal access token, commit author and email, and the **CORS proxy** that remote operations go through. See [Source Control](/docs/source-control).

## AI
- **AI controls:** enable or disable each AI feature globally or for the current project.
- **Provider and model:** the provider, endpoint, model and key, including local or remote compatible model servers. The connection is shared by Copilot, Studio Agent and Research.
- **Studio Agent:** task limits, shared usage, data sharing, history and project memory.
- **Agent mode:** enable the tool-use loop, the permission mode, the default model, the maximum iterations per turn, and user memory applied across projects, plus hooks.
- **Spending limits:** daily and monthly budgets.
- **MCP servers:** extra tools over the Model Context Protocol.

See [AI Copilot reference](/docs/copilot-agent).

## Company accounts
Personal accounts do not see **Industry policy** in desktop or mobile settings, global search, or direct settings links. Company accounts use server-managed organization membership; a personal account cannot grant itself industry access in Settings. An installation operator creates the organization, and its owner or administrators add existing accounts as members or administrators.

Company members can view their applied boundary and connect an approved company gateway. Owners and administrators can edit organization policy and manage membership; only owners can manage administrator membership. Company installations also show the industry section when installation policy applies without organization membership. Installation restrictions always take precedence, and policy and membership changes are authorized on the server.

## Where settings are stored
Editor, pipeline and notification preferences are stored in this browser. They do not follow you to another browser, but your account does. Credentials you ask to be remembered are held in this browser's storage; the Hugging Face token never goes to the DLWAY server, and Kaggle and database credentials are encrypted on the server. See [Privacy and storage](/docs/privacy-and-storage).`,
    },
  },
  {
    after: "research",
    page: {
      slug: "research-guide",
      title: "Research Guide",
      description: "Step through the Research module from sources to results: adding papers, review, configuration, generating and running code, figures, exporting a ZIP, supported models, limits and recovery.",
      readTime: "9 min read",
      content: `## What Research does
Research turns a paper into an editable project: it reads the PDFs, shows you what it found and where, lets you settle conflicts and override settings, writes concrete code, runs it and produces measured figures on the Dashboard. It is a reproduction workflow. A generated project, a successful run and a reproduced published result are three different claims, and the module labels each separately.

Research appears in the sidebar and in **New Project → From research papers**. To explore it without a paper or an AI key, choose **Load original tutorial**, a complete public-domain specification you can generate, train and chart.

## The workspace
One research session is open at a time. The header holds the session switcher, **Import** and **New research**. A **stage rail** runs Sources, Review, Configuration, Generate and run, Results. Each stage shows what is saved ("1 decision needed", "Generated, not run", "Smoke results only"), and only a completed check or run earns a success mark. Experiment and target selectors in the rail apply to every stage. Any **Evidence** link opens a reader beside the stage showing the cited quote, the line in the extracted text and, when the PDF is stored, the rendered page.

## 1. Sources
Drop PDFs, or fetch from an arXiv identifier, abstract page or PDF address, or paste text that has no PDF. Scanned pages are read on this device with OCR; **Inspect text** lets you read a page again, correct it by hand, or (when allowed in Settings → Research) have your AI provider read it from a picture. Mark exactly one included document **primary**, its **supplements**, and background papers **reference**. Reference papers cannot supply this experiment's hyperparameters. A source can be excluded or removed; either detaches the current specification until the next analysis.

Before anything is sent, the stage names the provider and shows the session's request and token budget. Set up the provider under Settings; the key stays in memory unless you choose **Remember key**.

## 2. Analyze and review
Choose **Analyze sources**. Each stage is saved as it validates, so a retry reuses finished work. In **Review**, settle competing values under **Decisions**, check each experiment's operations and inferred shapes, and read what had to be assumed. Evidence opens the exact preserved span. Quotes must match the supplied text exactly, and one repair attempt is allowed before a failure is reported.

## 3. Configuration
Every setting is listed with where its value came from (the paper, a default, or your override). Filter by name or origin, and open a setting's **audit** for its rule, reported candidates, override history and the code that consumes it. Edits form a draft: **Apply configuration and regenerate** creates a new specification revision, and **Discard changes** drops the draft. An unresolved conflict blocks generation.

## 4. Generate and run
**Generate** writes the project files. For files you edited, choose **Keep** or **Replace**. Open Code to read them; the Model Builder shows the pinned architecture, and Research code stays authoritative. The reproduction ladder beside the stage states separately whether the project is generated, smoke-checked, fully run and published.

- Run a synthetic **smoke** check first. It is labelled as smoke wherever it appears.
- For a **full** run, bind complete data, the feature order, labels, class order and split protocol. Complete Data Hub CSV, TSV, JSON or derived versions can be copied in; remote, Parquet and preview-only sources must first be materialised into a supported format.
- When the paper uses MNIST, Fashion-MNIST, CIFAR-10, CIFAR-100 or SVHN, **Get this dataset** opens it in the Hugging Face import. A PyTorch run can instead download it on the machine that runs it (**Benchmark the machine downloads** in Configuration): the pinned files are checked against their hashes, cached, and the official test set is the test set.
- A browser run uses the CPU unless the **Device** setting is gpu, which trains full runs on the graphics card (WebGL): faster, and not bit for bit the same twice.
- A run's measured history is drawn as it arrives.
- A project holds one generated project. After a newer specification revision, run actions wait until you generate again.

## 5. Results and figures
Results lists runs. Each shows its metrics, training history and confusion counts, which figure intents it could fill (with the reason for each one it could not), and its frozen configuration and hashes. Completed evaluations create Dashboard figures automatically, even when Research and the Dashboard are not on screen. Figures are normal editable widgets; your edits to titles, palettes and position are kept when figures are regenerated. Deleted figures stay deleted unless you choose **Restore deleted figures**.

Figure types are learning curves, complete confusion matrices, single-run method comparison bars, regression predictions and residuals, and ROC and precision-recall curves when the positive class is declared. Curves are never smoothed or invented, and numbers reported in the paper stay separate from your measurements.

## Compare with the paper
**Analyze** also reads the results the paper reports for its own method, each with the exact cell or sentence it came from. In **Review**, under **What the paper reports**, check each against its quote and press **Confirm** (or correct it, or type one in). Nothing is compared with a number you have not confirmed. Say there too how the paper measured (split, augmentation, evaluation, parameter count) where its words do not.

**Experiment card** shows every line of the experiment and whether it is from the paper, from a supplement, decided by you, assumed, waiting for review or missing; export it as PDF or Markdown.

In **Results**, **Paper vs. ours** puts each confirmed number beside your full runs:
- **Run 3 seeds** trains the experiment three times with seeds s, s+1 and s+2; the 95% interval of the three is what one run cannot tell you.
- Say which dataset your bound data is, and whether its split column is the paper's official split. DLWAY does not assume either.
- A checklist compares dataset, split, metric, model, preprocessing, augmentation, training budget and evaluation. Where one differs, both numbers are shown with **no difference and no verdict**, and why. Where the paper does not say, the item is listed as assumed.
- Otherwise the verdict is **Matches the paper** (its value is inside your interval or yours inside its spread), **Close** (within one point), or **Above** or **Below**. It says the numbers agree under a matching protocol, never that the paper is right or wrong.
- **Chart** puts the comparable numbers on a Dashboard page as grouped bars, with an error bar only where it comes from repeated runs.

**Simple baselines** (in Results) trains a fixed set of small models on the same split: a most-common-class guess, logistic or linear regression, a random forest and a two-layer network, or, for pictures, logistic regression on 8 × 8 pixels and a two-layer CNN. They say what the data alone gives and catch a broken binding early. They are never compared with the paper.

## Deploying a run
On a completed full browser run, **Deploy** makes the run's network into a model of the project and opens Deployment on it. The scaling the run fitted on its training rows is put in front of the network, so a page asks for the raw columns (or pictures) and answers as the run did; a network that gives raw scores gets a softmax. The model card says it is a reproduction of the paper and how its numbers compared. A run that scaled each pixel of a picture by its own mean is not carried: run it with per-channel or no normalisation.

## Variants
**Edit as a variant** (in Configuration) opens the experiment's network as an ordinary design in the Model Builder. Change it, come back and choose **Add as experiment**: you get a new experiment with the same data and settings, named by what changed (for example *Variant: + dropout 0.3*). The paper's experiment is not touched. A variant's results are shown beside the paper's numbers (as another model, so with no verdict) and against your own reproduction. Layers Research cannot build are named rather than dropped.

The numbers, your answers and the comparison table travel with **Export a Research ZIP**.

## What it can generate
- **Tabular MLP** classifiers and regressors
- **Small image CNNs**
- **Residual or branched** classifiers with add and concat
- An explicit **logistic-regression** baseline

in **PyTorch**, **TensorFlow.js** (CPU, or the graphics card for full runs) or **scikit-learn**, depending on the family. Supported neural operators are dense, conv2d, max and average pooling, flatten, global average pooling, ReLU, tanh, sigmoid, softmax, dropout, batch normalisation, add, concat and zero-padded channel shortcuts (ResNet's option A). Picture experiments can use random horizontal flips and pad-and-crop on training pictures, and normalise by pixel or by colour channel. Anything else fails explicitly instead of producing a model that looks right and is not. Full tabular runs use numeric features with training-only standardisation; image full runs use train, validation and test class folders at the model's exact dimensions; browser full runs support tabular JSON rows.

## Running outside the browser
Generated PyTorch and scikit-learn projects run with Python 3.11 or newer:

\`\`\`
pip install -r requirements.txt
python train.py --config configs/smoke.json --run-id smoke
python evaluate.py --run-id smoke --split test
python plot_results.py --run-id smoke
python self_test.py
\`\`\`

TensorFlow.js projects use Node:

\`\`\`
npm install
node train.mjs --config configs/smoke.json --run-id smoke
node self_test.mjs
\`\`\`

For paper data, use \`configs/effective.json\` and a fresh run ID. Passing self-tests prove the template works on its fixture, not that it reproduces a published accuracy.

You can also submit a frozen snapshot to an attached Jupyter kernel. Training runs in two-epoch segments; **Resume next segment** continues from saved optimizer and random state, and **Reconcile remote run** checks artifacts after a disconnect without restarting. Snapshots are limited to 1 MiB of encoded text. See [Remote compute](/docs/remote-compute).

## Export and import
**Export a Research ZIP** to move code, configuration, specification revisions, runs and Dashboard formatting and data to another machine; including original PDFs is optional. **Import** needs no AI connection. ZIPs exclude credentials, and every path and checksum is validated before import.

## Limits
- Up to 10 sources per session, 25 MiB per PDF, 200 pages per document and 500 pages per session
- One primary reproduction experiment at a time
- Textless pages need supplied text or must be excluded
- Multi-paper comparison, generic attention and arbitrary model families are not supported yet
- Local writes require the tab that owns the project; a second tab is blocked

## Recovery
Interrupted work is durable while the Studio is open. If a folder publication was interrupted, **Recover folder publication** restores the files safely and can be run repeatedly. Failed figure jobs show their diagnostic and a retry in the [Job Centre](/docs/jobs-and-notifications).

## Related
The shorter overview is [Research](/docs/research). Follow [Turn a Paper into a Running Experiment](/tutorials/research-paper-to-experiment) for a worked example.`,
    },
  },
  {
    after: "settings-and-account",
    page: {
      slug: "troubleshooting",
      title: "Troubleshooting",
      description: "Fixes for the most common problems in DLWAY: a project blocked by another tab, files that will not import, snapshots that look incomplete, remote kernel errors, pipelines that do not run, and slow or failing training.",
      readTime: "6 min read",
      content: `## Projects and storage
### "This project is open in another tab"
Only one tab may edit a project. Close the other tab, or press **Work here instead** in the blocked one. See [Projects](/docs/projects).

### I cannot save a project to a folder
Saving to a folder needs a Chromium browser (Chrome, Edge, Brave and similar). Firefox and Safari keep projects in the browser's own storage, which is fully supported but is not a folder you can open in a file manager.

### Storage is full or slow
Open the Data Hub's **Local Storage** view. Remove files no dataset references, delete data you no longer need, or run the project cleanup, which shows what it will remove first. See [Profiles, versions and lineage](/docs/profile-versions-lineage).

## Importing data
### A file imported but shows as binary or will not preview
Some formats are stored but not read: Python pickles (.pkl, .pt, .pth, .joblib) are never opened because loading them can run code, and ONNX models are previewed rather than loaded. Convert to SafeTensors, NumPy or Parquet.

### A large file fails or is cut off
Formats DuckDB cannot read natively are limited to 16 MB or 200,000 rows. Convert to Parquet or CSV. Large CSVs use a streaming parser that needs UTF-8, a header row and double quotes. See [Importing data](/docs/importing-data).

### The same file keeps being flagged as a duplicate
DLWAY compares file content. Choose **Keep copy** to import it again, or **Link it** to point a new dataset at the existing bytes.

### A database table looks incomplete
Live previews show only the first rows, and snapshots are capped at 25,000 rows and say when they were truncated. Transform refuses a live preview; import a snapshot first. See [Database connections](/docs/database-connections).

### A Kaggle or Hugging Face import fails
For Kaggle, reconnect your account (the last check's result is shown), and make sure you are signed in to DLWAY. For Hugging Face, a gated dataset needs its terms accepted on huggingface.co and a valid \`hf_\` token; the message says which of the two is missing.

## Remote compute
- **"The kernel is busy":** the kernel runs one request at a time. Wait for the current run, or press **Stop**.
- **A connection to a local server is refused:** the server must allow the DLWAY origin. Public servers go through the relay, which refuses private addresses.
- **A run stopped after about two minutes:** streams last up to 120 seconds (290 through the relay). Use the provider's own jobs for long training.
- **"Too many changes to sync":** a run uploads at most 300 files or 4 MB of changed text. Turn sync off, or reduce the number of changed files.
- **A PrepFlow run on the kernel is refused:** image steps that read browser-only media cannot run remotely. Run in the browser, or materialise the images first.

See [Remote compute](/docs/remote-compute).

## Training
### Training is slow
Training uses WebGPU where available and WebGL otherwise. Check [Browser requirements](/docs/browser-requirements), close other GPU-heavy tabs and lower the batch size. The Model Builder's **Resources** tab shows the memory the run needs.

### The Model Builder warns about memory before training
It compares the estimate with a budget. The browser cannot report GPU memory, so the budget starts as an assumption; set your GPU's real figure in **Resources**. **Apply & train** makes the suggested changes, **Train anyway** leaves the model alone.

### The browser runtime is unavailable for my graph
Graphs that use Hugging Face blocks produce a Python script instead of running in the browser. Open the **Code** tab to take the script and notebook. See [Visual Model Builder](/docs/model-builder).

## Pipelines
- **A scheduled pipeline did not run:** schedules run only while the Studio is open in a tab. A missed run either catches up once or is skipped, as set under **Settings → Data and pipelines**.
- **A step says "branch not taken" or was skipped:** a Branch, New Rows with nothing new, or an earlier stop left it with nothing to do. This is not a failure.
- **A run ended "gated":** the Quality Gate rejected the model, so packaging was withheld.
- **New Rows finds nothing on the second run:** a successful run moves its position forward, so running again straight away finds no new data. This also affects parameter sweeps.
- **A write to a database waits for approval:** that connection's write mode is Ask, Type to confirm or Dry run first. See [Database connections](/docs/database-connections).

See [Running pipelines](/docs/pipeline-runs-and-schedules).

## Dashboard
- **PNG export says a chart did not respond:** wait for every chart to finish drawing, then export again.
- **A chart is empty after a dataset changed:** check the dataset version under the toolbar, and whether a calculated field refers to a column that was renamed.

## AI Copilot
- **A tool call never appears:** in Ask mode the agent waits for your approval. Look for the approval card.
- **An MCP server cannot connect:** only HTTP servers that speak SSE work in a browser, and the server must allow the Studio's origin.
- **A hook did not run a linter:** hooks cannot run command-line tools in a browser; they show their text instead. Use a Python hook or the diagnostics hook.

## Still stuck?
Use the [contact page](/contact) and tell us the module, what you expected and what happened.`,
    },
  },
  {
    after: "fine-tuning",
    page: {
      slug: "gpu-out-of-memory-recovery",
      title: "When the GPU Runs Out of Memory",
      description: "A training step that does not fit in GPU memory is redone in smaller pieces of the same batch, so the run goes on instead of ending. What is tried, in what order, what it costs, and where you see it.",
      readTime: "6 min read",
      content: `## What happens
A GPU that is too small for a batch raises an out-of-memory error, and a run that is left alone usually ends there, hours in. On a local or Kaggle GPU run, DLWAY catches that error, frees the memory and redoes **the same step** in smaller pieces. It works on the same rows and takes one update from all of them, so the model gets the update it would have got, and you lose nothing but a little time.

It covers three kinds of runs: a **Hugging Face LoRA fine-tune on a kernel** (Fine-Tune), a **research project's native PyTorch run**, and a **portable project trained with the Python runner** (see [Portable Projects and Scale to GPU](/docs/portable-projects)). Training in the browser is not covered, because the browser gives a page nothing to catch (see [What the browser does](#what-the-browser-does) below).

## What it tries, in order
1. **A second go.** If much of the memory is held but unused (fragmentation), the cache is emptied and the step is tried again as it was.
2. **Smaller pieces.** The batch is cut into two, four, eight pieces, each size dividing the batch evenly. A batch of 32 might become 4 rows at a time, 8 times per step. Gradients are added up, so the update is the one a batch of 32 gives.
3. **Activation checkpointing.** Each layer's work is recomputed in the backward pass instead of kept. The numbers are the same; the step takes longer.
4. **Half precision**, only if you allowed it. It changes the numbers, so it is off unless you choose **Also allow half precision**, and the run says so when it happens.
5. **Going back to the last checkpoint** when the optimizer ran out of memory (it may have changed some weights and not others) or the GPU's CUDA context broke. The run restarts itself from its checkpoint, at most twice, and goes on with what it learned.

A run gives up after eight recoveries so it cannot loop. If nothing smaller fits, the run ends with a **measured diagnosis** in place of a stack trace: what was asked for, how much memory the GPU has, how much another program holds, and what to change (a shorter maximum length, a smaller model, closing the program that holds the memory).

## Where you set it and see it
- **Fine-Tune → Hugging Face Hub → Run it on a kernel:** **If the GPU runs out of memory** has three choices: *Recover automatically (same results per step)*, *Also allow half precision (changes the numbers)* and *Stop the run*. The choice is kept in this browser.
- **Research → the run settings:** the same three choices as the \`oomRecovery\` setting. It is part of the run's configuration.
- **A portable project:** the runner recovers by itself; \`--no-oom-recovery\` turns it off. Half precision is never used there.

Every recovery is shown on the run: a dashed line on the chart where it happened, a list of what failed and what was done, and in the result, how many rows at a time the run finished with. A run that never ran short shows nothing.

## What it does not change
- **The update of a step.** Splitting a batch gives the same gradient up to float rounding; a test compares them. A model with **Dropout** or **BatchNorm** has the batch's randomness and statistics seen in pieces, so those runs are close, not equal, and the run says so.
- **A run you did not allow to change.** Half precision never switches on unless you chose it.

## Trying it without a GPU
Set \`DLWAY_OOM_INJECT\` before the run, for example \`step=2,micro>4,phase=backward\`, and DLWAY raises an out-of-memory error at that step, on a CPU. It does nothing when it is not set.

## On Windows, a full graphics card does not always fail
Windows can lend a graphics card's work to ordinary memory instead of refusing it, and on most laptops it does by default. On an RTX 3050 laptop with 6 GB, a program that asked for 10 GB was given it, and a pass over that memory ran at about **a tenth** of the speed (the plain case, no other program): a training step took 200 seconds instead of a few. There is no error to recover from, only a run that crawls.

So on Windows DLWAY holds a run to what the card has free (95% of it), and a shortfall becomes a real out-of-memory error that the steps above handle. The run notes it once ("This run is held to 4.8 GB of the card"). Set \`DLWAY_OOM_NO_CAP=1\` to turn it off.

If **another program is using the same card**, Windows moves memory between the two programs as they take turns, and a step that fits can still be slow. In one test, a second program holding 3 GB made a recovered step take minutes where it takes seconds alone. The recovery was right (the rows were split and the update was the same); the speed was not. Close the other program, or train on a card it is not using.

## What the browser does
Training in the browser cannot recover, and this was measured. TensorFlow.js was filled until the graphics card gave up, on an RTX 3050 and on the laptop's Intel graphics:
- **WebGPU:** the card reported *out of memory* as a device error (\`CreateCommittedResource … out of memory\`), the page's next read failed with an \`AbortError\`, and the device was lost. That happened after about 5.9 GB on the 6 GB card and about 6 GB on the Intel graphics.
- **WebGL:** the tab stopped answering, or was closed by the browser.

Neither gives a page an error it can catch while the device is still usable, so there is nothing to redo a step with. The Model Builder's **Memory** check before a run, and **Save progress in this browser** (checkpoints), are what protect a browser run: if a tab is lost, the run can start again from its last checkpoint with a smaller batch.

## What was measured, on what
All on one laptop: an RTX 3050 6 GB Laptop GPU with Intel UHD graphics, PyTorch 2.14 with CUDA 12.6, Windows 11. Each number is one run, not an average.
- **A real error is recognised.** The allocator's \`OutOfMemoryError\` ("CUDA out of memory. Tried to allocate 512.00 MiB…") is classified as one, and the size it asked for is read from the message.
- **The update is the same.** A step of 65,536 rows that did not fit was split into pieces of 32,768 after two recoveries, and its weights equal those of the same rows added up by hand at that size, to the last bit.
- **What splitting costs.** The recovered step took 7.0 s against 3.5 s for the same pieces without the failed first tries: the cost is the tries, once. The split is then kept, so later steps do not fail again.
- **What checkpointing costs.** On the same model, activation checkpointing made a step 1.3 times slower and used 22% less memory (peak 3.4 GB down to 2.6 GB).
- **Another program.** The diagnosis reads other programs' memory as free memory subtracted from the card's total and this process's own. On Windows it saw about 1 GB of a 3 GB hold, because the driver had moved part of it aside, so "another program is using…" appears only when more than 30% of the card is measured as taken; a smaller share is not named.

Not measured: a Hugging Face LoRA fine-tune of a 0.5 to 1.1 billion parameter model on the kernel, and a Kaggle T4. The numbers above come from a plain PyTorch model made to need more memory than the card has.

See [Fine-Tune](/docs/fine-tuning) and the [Research Guide](/docs/research-guide).`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "explaining-image-models",
      title: "Explaining Image Models",
      description: "For a model that reads pictures: where it looked when it gave its answer, drawn over the picture by three methods, and a check that says whether a method's maps can be believed for this model.",
      readTime: "6 min read",
      content: `## What it shows
For a few pictures of your dataset, the **Explain** tab draws where the model's answer comes from: a heat map over each picture, warmer where the answer depends more. It is for a model that reads pictures (a convolutional network trained in the Model Builder on a folder of images). A model that reads a table is explained with SHAP, in the same tab.

Open **Model Builder → Explain**, choose the model (image models say **Image model**), choose which rows' pictures (test rows, else validation, else train), how many (4 to 200), and **Show where it looks**. The pictures are spread over the rows, so they are not all of the first class. Everything runs in your browser and nothing is sent anywhere; the last three batches are kept with the model. **Average per class** shows each class's mean picture and mean map, which means something only for aligned pictures (digits, centred objects). Where the model was evaluated, each answer is checked against the evaluation's, and a picture whose answer has changed gets no map.

## The three methods
- **Gradient saliency.** Which pixels the answer is most sensitive to: one forward and one backward pass. It is quick, and it is noisy.
- **Integrated gradients.** Which pixels, added up along a path from a black picture to this one. The numbers add up to the change in the model's answer between the black picture and this one, and each card says how closely ("adds up to 96% of the change"). If it adds up to less than 95% the path is cut into twice as many steps, once.
- **Grad-CAM.** Which regions of the picture the model's last convolution found for the class: coarse, because that layer sees a small grid, but easy to read. It needs a convolution; a model that branches (a residual or two-path network) is looked at where its paths have come back together.

By default the maps are about the class the model **answered**. Choose another under **Explain the class** to see where the model would look for it.

## Can the map be believed?
A map can look convincing and say nothing about the model: some methods draw much the same picture whatever the weights are, mostly the picture's own edges (Adebayo et al., "Sanity checks for saliency maps"). So the panel runs the **model-randomisation check** on up to four of the pictures: the same method on the model and on a copy with its weights thrown away, and the rank correlation between the two maps. Under 0.5 it says *Passed: the map changes when the model's weights are randomised*; at 0.5 or above it says *Failed: the map barely changes… so it mostly shows the image's own edges, not the model*.

This is a real result, not a formality. On a model that tells a bright square in one of three places on a dark picture, gradient saliency and Grad-CAM pass and **integrated gradients fail**: its map is the gradient multiplied by how far each pixel is from black, and on a bright-on-dark picture that is mostly the bright square whatever the model learned. A method that fails the check is still drawn, with the verdict above it.

## What it does not tell you
- A map is what the **answer is sensitive to**, not what is in the picture, and not a cause. A model can look at the wrong thing and be right.
- Four pictures are a small sample for the check. It says something about these maps for this model, not about the method in general.
- There is no batch over the whole dataset (200 pictures at most at a time).

See [Reading the X-Ray](/docs/reading-the-x-ray) for what a layer did during training, and [Comparing Runs Honestly](/docs/comparing-runs-honestly).`,
    },
  },
  {
    after: "explaining-image-models",
    page: {
      slug: "explaining-a-model",
      title: "Explaining a Model",
      description: "What DLWAY can tell you about why a model answered as it did, for tables, pictures and text, in the Studio and on a published page, and what each method does not tell you.",
      readTime: "5 min read",
      content: `## Where it is
Open **Model Builder → Explain** and choose a model. What you get depends on what the model reads:
- **A table** (classical models and networks): **SHAP**, which shares each row's answer between its columns; **permutation importance**, how much the score falls when a column is shuffled; for a classical model also a local surrogate (LIME) and what would change a row's answer.
- **Pictures**: heat maps by gradient saliency, integrated gradients and Grad-CAM, with a check of whether each can be believed. See [Explaining Image Models](/docs/explaining-image-models).
- **Text, through an encoder** (a head tuned in Fine-Tune): one text at a time, word by word.

## Text, word by word
Type or paste a sentence, or take one from the open dataset, then choose a method (for a head that predicts a number, the effects are changes in that number):
- **Leave one word out.** Each word is left out in turn and the change in the chance of the class is its effect: one reading of the text per word, plus one. Up to 80 words. Words that only matter together ("not" and "good") each show less than they should.
- **SHAP over words.** Shares the answer between the words, so the effects add up to the answer less the answer for an empty text. It reads many more variants of the text (the screen says how many before you start), so it takes up to 64 words. Short texts are exact; longer ones are estimates.

## Why? from the error analysis
In [Finding Where a Model Fails](/docs/finding-where-a-model-fails), **Why?** on a row explains that row (by its columns, by its words for a text head, or by where a picture model looked, for the answered and the true class), and **Why?** on a failure slice measures permutation importance on the slice's rows, and compares each column's mean |SHAP| in the slice with rows in general.

## Runs made in Python
The portable runner and the exported PyTorch script take \`--explain N\`: Kernel SHAP of N held-out rows of a table, or integrated gradients and Grad-CAM of N held-out pictures, made with [Captum](https://captum.ai) (\`pip install captum\`). A run read back into the Studio keeps them with its model, where the Explain tab shows them. On the same weights Captum's maps agree with the Studio's (tested).

## The model card
A model that has been explained says **What it relies on** on its card: the top columns by SHAP or by shuffling, or how its picture maps fared in the randomisation check.

## Why? on a published page
Under Deployment → App → More, turn on **Offer “Why?” under each answer**. It is off by default. A visitor then gets a button under the answer, and nothing is computed until they press it; it runs on their device and sends nothing.
- **A table:** SHAP over the fields of the form against a **typical row**: each number's median and each category's most common value. These are column summaries, never a row of your data, and the model card lists them. With up to 8 fields the values are exact; with more they are an estimate.
- **A text:** each word left out in turn, up to 60 words.
- **A picture:** the picture is covered one square at a time on a 6 × 6 grid, and the squares whose covering lowers the answer most are warmest.

It works for a model with a class or a number as its answer (the first, if it has several). A page for a model from the Hugging Face Hub offers it for sorting a text or a picture into classes, and the Streamlit and Gradio apps offer it for rows, texts and pictures. Each explanation runs the model many times, which on a slow phone with a large model can take a while.

## What none of this tells you
An explanation says what the **answer is sensitive to**. It is not the cause of anything in the world, and it does not say the model is right. A model that leans on a column that merely travels with the answer will explain itself convincingly. Check the [data](/docs/is-my-split-trustworthy) and the [errors](/docs/finding-where-a-model-fails) as well.`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "capsules-and-verify",
      title: "Capsules and Verify",
      description: "Every Model Builder run keeps a capsule: the script that ran, the data's hash, the seed and the environment. Verify runs it again and says whether it comes out the same, within a stated tolerance, or not, and why.",
      readTime: "7 min read",
      content: `## What a capsule is
When a Model Builder run ends, DLWAY keeps a **capsule** with it: one record of what decided the run and what it did.

- **The script** that ran, kept by its hash. It is the text that ran, not what the design would generate today, since the generator changes with the app.
- **The data**: which dataset version, and a hash of the rows the run read, so a version that has changed since cannot pass for the one the run used.
- **The seed** and the training settings.
- **The environment**: the DLWAY version, the TensorFlow.js version and backend (WebGPU, WebGL, WASM or CPU), the GPU, the browser.
- **The results**: the loss and accuracy by epoch, the model's answers on the rows held out for validation (a network trained on a table), and a hash of the model's weights.
- **The project's git state**, when it has a repository: the commit, the branch and whether anything was uncommitted.

Classical models, pipeline training steps and Fine-Tune runs keep capsules too. A pipeline's network can be verified from the Runs tab; its classical step and fine-tunes cannot.

The capsule has a hash of its own. Two runs that did the same thing in the same place have the same hash, and a capsule that has been edited no longer matches it. What a run could not record is listed under **Not recorded**, never filled in with a guess.

Open it from the **Runs** tab: select a run and choose **Capsule and Verify**. Runs made before capsules existed get a read-only capsule built from what they kept, marked version 0, which lists what they lack (the script, the data's hash, the environment).

## Every run has a seed
Training in the browser used to differ from run to run even on the same machine, because the starting weights, dropout and the order of the rows came from the browser's own random numbers. Now each run has a **seed** that decides all of them. A new seed is drawn for each run and kept with it, so any run can be done again. In **Training**, choose **Use the same seed every run** to pin one.

The seed also decides which rows are held out for validation when the data does not say. A run that is not pinned therefore holds out different rows each time, which is what you want when comparing a model across seeds and not what you want when comparing two models on one split: pin the seed for that.

## Verify
**Verify** runs the script a run kept, on the same data version, with the same seed, and compares the result.

Before it runs anything it checks, and shows you:

- the data is the data the run read (the hash matches). If it changed or is gone, Verify will not run: a repeat would not be a repeat of this run.
- the script is there. A run that kept none can be run again with today's code, and Verify then says it can only tell you whether the result is **similar**.
- the design the run started from is on its record.

The repeat is a normal run in the queue. It writes nothing to your project folder, and its model is kept apart so it never passes for the newest model you made.

### The verdicts
| Verdict | Meaning |
|---|---|
| **Identical** | The weights are the same, to the last bit. |
| **Reproduced within tolerance** | The weights differ, but every number compared (the final metrics, the curve epoch by epoch) is within the tolerance for this case. |
| **Not reproduced** | Something is outside tolerance. The causes listed are differences that were recorded between the two places the runs ran (a different backend, a different GPU, a different TensorFlow.js). If none was recorded, it says so. |
| **Could not run** | A check failed before it started. |

### The tolerance
How close a repeat has to come depends on where it ran. The same CPU gives the same numbers to the last bit. A GPU adds up in an order that depends on the device and the driver, so the same GPU agrees to about the sixth digit, another GPU to about the second, and another backend a little less. The numbers are set from a measurement, not a guess: five model families (a dense network, a small CNN, a residual block, an LSTM, an autoencoder) were trained from one seed on the CPU, WebAssembly, WebGL and WebGPU, on an RTX 3050 and on the Intel graphics of the same laptop, twice each.
- **The same backend on the same GPU, run twice:** identical in all 20 comparisons, every metric at every epoch.
- **The same backend on another GPU:** accuracy within 0.001 and every held-out answer the same; a loss within 0.006 (a loss that small is a large share of itself, so a loss is allowed 0.01 or 2%).
- **Another backend:** WebGPU and WebAssembly agree with the CPU to about 1e-5. WebGL is the one that drifts: a loss up to 0.009 and accuracy 0.002 away, and on one network 97.5% of held-out answers the same. A loss is allowed 0.02 or 4%, and 96% of answers the same.

So the starting tolerances are accuracy within 1e-4 on the same GPU, 0.01 on another, 0.02 on another backend. This is one laptop and small models, so it is a floor for what other machines do, and a verdict says which tolerance it used; you can widen or tighten it in the dialog.

DLWAY promises **a stated tolerance**, not bit-exactness, except where the verdict says Identical.

### What Verify is not
Verify answers "does this run come out the same when done again?". It does not say whether the run matches a paper's published numbers: that is a different claim, and the Research module keeps the two apart.

A verdict is not certification. It is shown for whoever decides; it does not decide.

## Verify a Research run
A Research run (Research, **Results**) has the same **Capsule and Verify** card. Verify takes the generated project **as it was frozen** and the configuration that run recorded, never the files as they are in the editor now, and runs it again: in a browser worker for a TensorFlow.js project, or on the connected Python runtime for PyTorch or scikit-learn (a segmented PyTorch run is carried on until it ends).

- The checks first: the generation and specification are kept, the data is part of the frozen project (rows read from the project's files are noted, and their hash is compared), the code has the hash the run recorded, and whether there was a seed.
- The repeat is listed as a **repeat**. It publishes no figures and counts as no run of its own.
- The verdict is kept beside the original run, and the **Verified** rung of the reproduction ladder lights once a full run has been done again with the same result.
- A Python checkpoint file is not the same bytes twice even when the weights are, so for Python runs **Identical** means every epoch's number and every held-out answer is the same.

## Share a run
**Export capsule** writes \`<model>-<date>.dlway-capsule.zip\`: the capsule, the script, the design, the model, the rows the run read (leave **with the data** off for private data), a Methods paragraph and a model card. Someone who opens it in DLWAY with **Import capsule** (in the Runs tab) can check that nothing in it was changed, and verify it in their own browser with nothing installed.

Opening a capsule checks every file against the manifest, the capsule against its own hash, the script against the capsule's hash, the rows against the hash of what the run read, and the model's weights against theirs. A file that was changed is refused, and the message says which. The archive is read with limits on its size and number of files, and a path that climbs out of its folder is refused.

## Methods and the model card
**Copy Methods** gives a paragraph for a paper, in Markdown or LaTeX. It is built from the capsule by a template, not written by a language model, so every number in it is in the capsule and a sentence the run could not support is left out, with a list of what is not recorded. **Copy model card** gives a card with the same facts; **Intended use** and **Limitations** say "Not stated" until you write them.

## What this does not do yet
- The tolerances were measured on one laptop with small models, so they are a floor for other machines.
- A fine-tune (in the browser or on a kernel) cannot be run again from here: their scripts are not seeded.
- A Research run's capsule is read from the run itself; it can be verified but not exported as a capsule file (use **Export Research archive**).
- Picture and paged-table runs do not keep their held-out answers, so Verify compares their weights, metrics and curves.

See [How the Canvas Checks Shapes](/docs/how-the-canvas-checks-shapes) and [Portable Projects and Scale to GPU](/docs/portable-projects).`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "is-my-split-trustworthy",
      title: "Is My Split Trustworthy?",
      description: "Before a run, DLWAY checks the data for what makes a model look better than it is: rows in training and test, a feature that is the answer, a patient on both sides. What it checks, how the score works, and what to do about each finding.",
      readTime: "6 min read",
      content: `## Why it checks
A model scored on rows it was trained on, or given a column that is the answer, looks excellent and is useless. It is the most common reason a student's result is not valid, and nothing in a number tells you. So before **Train**, the Model Builder looks at the table it is about to train on, on the split it is about to make, and says what it found.

If something would make the results unreliable, the check before training lists it. **Training is never blocked**: you can go on, and the run records that you did.

## What it checks
| | Check | What it means |
|---|---|---|
| **Split** | S1 Copies between parts | Rows in validation or test whose features are the same as a training row's |
| | S2 Near copies | The same once case, spaces, the sixth digit and the time of day are ignored; texts that differ by a few words |
| | S3 Groups | A patient, customer or other group with rows in more than one part |
| | S4 Time order | Test rows older than the training rows, when the data is ordered in time |
| | S5 Classes | A class in test that training never saw, or a class with one training row |
| | S6 Sizes | An empty part, under 30 rows, a class missing from a part |
| | S7 Shift | A feature that looks different in test than in training: a hint the file was split in the order it came |
| **Leakage** | T1 One feature predicts the target | Measured on the training rows and confirmed on rows the model did not see, so memorisation is not mistaken for a leak |
| | T2 The order or an id predicts it | A file sorted by label, or an id handed out as outcomes happened |
| | T3 The target copied | A renamed copy, or one class against the rest written as a column |
| | T4 Sounds like the outcome | A refund amount, a closing date or a status, beside a target that is one, that also predicts it |
| **Labels** | L1 Conflicting rows | The same features, different labels |
| | L2 Neighbours disagree | Rows that look more like another class than their own. Suspects to look at, not errors |
| | L3 Imbalance | A class under 5% of the training rows |
| | L4 No label | Rows with no value for the target |
| **Quality** | Q1, Q2 | A column that is the same in every row, or empty in most |

## The split it checks
A column given the **split** role in the Schema Editor is the split, whatever it is called (the Model Builder, Fine-Tune and Deployment read it too). Otherwise, if the table has a column named \`split\`, \`fold\`, \`set\` or \`partition\` with train, validation and test values, that is the split. If not, DLWAY **simulates the split the Model Builder would make** (20% held out, drawn from every class, with the run's seed) and says so: the check before training reads *on the split this run would make*. A column that says which rows are for testing replaces it.

Columns you marked in the Schema Editor are respected: an **id** is not a feature, a **group** is checked for rows on both sides, a **timestamp** is the column for time order, and a column set to **ignore** is left out. A column that looks like a group (a name like \`patient_id\` whose values repeat) is checked and reported as a warning that asks you to confirm it.

## The score
The score is out of 100. Each finding takes points by its severity and by the share of rows it touches (a blocking one 30 to 50, a warning 5 to 15, a note 0 to 2); each kind of problem can take off only so much; and **any blocking finding caps the score at 49**.

| Score | Says |
|---|---|
| 90 to 100 | No problems found that would make results unreliable. |
| 70 to 89 | Usable; some things to look at. |
| 50 to 69 | Results may be optimistic; see the warnings. |
| 0 to 49 | Results from this split can't be trusted yet. |

The score is about **this data with this split and these roles**: change the split or a role and it changes. The points are placeholders until they are calibrated on more data; they are written down, not hidden.

## The Health tab in the Data Hub
Every dataset version has a **Health** tab beside Profile, with the score, the four subscores, what was found and why, and buttons that do something about it:

- **Do not use a column as a feature** (or mark it as an id or a group) changes its role at once, and the version is checked again.
- **Split again** opens the Splits screen already set to the way that fixes it.
- **Remove copies** opens Transform with a step that removes them, to review before you apply it. It makes a new version; the checked one is never changed.
- **View rows** shows the rows behind a finding, side by side for pairs.

A version with a target is checked on its own when it is made or its roles change (a background job, up to 1,000,000 rows), and when you open its Health tab if it has no current result. The score of the last check shows beside the version: in the header, the Versions list and the Model Builder's version menu. The check runs away from the page, so the screen stays responsive.

A version of more than 200,000 rows is not read into the page: the checks between training and test (S1, S3, S4, S5, S6) read every row with the Data Hub's query engine, and the others read a sample of 200,000, which the report says. The **Check data integrity** pipeline step does the same.

For a folder of pictures, the deep check also finds the same picture, or one that looks the same (resized, recompressed or slightly brighter: a difference hash within 4 of 64 bits), in more than one part.

A full **Research** run records the check of its bound data beside its checks (and in \`REPRODUCTION.md\`); **Fine-Tune** on a kernel says when texts are in both the training and validation rows.

## What to do
- **Copies between parts:** remove the copies from the held-out part, or split again so copies stay together.
- **A group on both sides:** split again, grouped by that column.
- **Time order:** split by time, on the date column.
- **A feature that is the answer:** do not use it as a feature. Ask whether the value is known at the moment the model has to predict.
- **Conflicting rows and suspect labels:** look at them. Nothing is relabelled or removed for you: a label is only wrong if someone who knows the data says so.

## Limits
- The deep checks (near copies of rows and texts, shift, neighbours) run on their own only up to 20,000 rows. The Model Builder's check before training reads up to 200,000 rows.
- A version read in pages (a very large file or a database) cannot be checked yet.
- Pictures are compared by their content and a difference hash: a copy cropped, rotated or heavily edited is not found.
- It does not train a model to find mislabelled rows (L2 compares neighbours instead).
- A passing check is not a proof. It looks for the common ways a split goes wrong, not every way.

The check is kept with the run: **Capsule** shows its score, and the Methods paragraph says what it found. See [Capsules and Verify](/docs/capsules-and-verify) and [Visual Model Builder](/docs/model-builder).`,
    },
  },
  {
    after: "is-my-split-trustworthy",
    page: {
      slug: "finding-where-a-model-fails",
      title: "Finding Where a Model Fails",
      description: "See where an evaluated model goes wrong: the mistakes it makes most, the rows it is sure about and wrong, how far to trust its confidence, the groups of rows where it errs more than elsewhere, and where two models disagree.",
      readTime: "9 min read",
      content: `## What it is
A single accuracy figure says how often a model is right, not where it is wrong. Every evaluation DLWAY makes now keeps what the model predicted for **every row it scored**, and the **Errors** tab in the Model Builder's dock turns that into a place to look.

It opens on the evaluation of a model you trained in the Model Builder, or of a model scored by an **Evaluate** step in a [pipeline](/docs/pipeline-steps). Test rows come first in the list, then validation, then train. A few seconds after a run ends, its evaluations are there.

## The sections
- **Overview.** Rows, accuracy (with a 95% interval), macro F1, Cohen's kappa and the Matthews coefficient for a classifier, and each class's precision, recall (with its own interval), F1 and specificity, the weakest class first. For a regression, the errors that matter: mean and median absolute error, RMSE and R².
- **Confusion.** The mistakes the model makes most (\`versicolor → virginica: 24 · 39% of versicolor\`), and the pairs of classes it mixes up in both directions. Click one to open its rows.
- **Hardest rows.** The rows to check first. **Confident mistakes** are wrong and sure of themselves, which is as often a wrong label as a wrong model. **Uncertain rights** are right by a hair. **Highest loss** ranks by how badly the model scored the true answer. In a table of pictures (one with a \`media_ref\` column) the rows are shown as their pictures, and an opened row shows its picture beside its answer. A row that the Data Hub's **Health** check marked as a **label suspect** (another row has the same features and a different label, or its nearest rows mostly carry another label) has a badge: a confident mistake on such a row is as likely a wrong label as a wrong model. The badges come from the last Health check of the dataset version the evaluation read; run it (with the target set in the schema editor) to get them.
- **Calibration.** Whether "80% sure" means right 80% of the time: a reliability diagram, the calibration error, the Brier score and log loss, and a **threshold explorer** for a two-class model that shows what each cut-off does to precision, recall and the number of rows flagged. **Use … in Deployment** keeps the cut-off on the model: a published page and the Python apps then call the class from it, when the model answers with one probability (a sigmoid output). A model with two outputs (softmax) names the larger score, so for it the cut-off is shown in Deployment as advice. A setting under Deployment → App → Results still wins, and **Clear** goes back to 0.50.
- **Residuals** (regression). Residual against prediction, to see where the error grows.
- **Slices.** Groups of rows where the model errs more than anywhere else. Columns that describe people are **left out** of the search unless the project allows them: a column named for a protected characteristic (gender or sex, race or ethnicity, religion, disability, nationality, marital status, pregnancy, sexual orientation, age), one in which the governance classifier finds personal data (a date of birth, a postal code, an email…), and one the schema gives the role *group*. The section names them and has **Look through them too** (and back, **Leave them out**); the setting is the project's. A slice on such a column reads "The error rate differs for …": where the model errs, not a verdict on bias.
- **Compare groups by** (under the slices) shows how the model does for each group of one column you choose, and is made only when you choose one: the share right with its 95% interval and the rows behind it, and for a two-class model the share called positive, the true and false positive rates and the precision of each group, with the largest gaps between groups of 30 rows or more. A number column is cut into four groups of about the same size. It describes the model's answers on these rows; whether that is fair depends on the use, on what the groups mean and on how the labels were made.
- **Clusters** (a classifier). The rows grouped by their input values, the groups ranked by how often the model is wrong in them: what sets each group apart (which columns are higher or lower, in standard deviations), the classes that differ most from the whole, and the most common mix-up inside it. Press **Find groups**. The number of groups (2 to 10) is the one with the cleanest separation. For a network trained in this browser, **By what the model learned** groups the rows by what its last hidden layer (the layer before its answer) gives for each row, read by running the model on them: rows the model sees as alike end up together, whatever their columns say. Under the groups, a **map** draws every row (up to 3,000) as a dot at the first two principal components, coloured by its group and solid where the model was wrong; draw round some dots with the pointer to select them, and **Open rows** lists them.

Every rate comes with the number of rows behind it and, where it is a rate, its 95% interval. A class with few rows has a wide one, and the tab says so rather than hiding it.

## Failure slices
A slice is a group such as \`region = north\`, \`5.7 ≤ sepal_length < 6.0\` or \`region = north and age < 25\`: a value of one column, a range of a number, or two of those together. DLWAY looks at the single ones and at pairs built from the worst of them, and keeps one only if the model's error rate inside it is higher than outside it by more than chance explains.

"More than chance" is tested exactly, and **corrected for how many groups could have been looked at** (Holm's method, at p < 0.05). The note under the list says how many that was. That correction is why a wide table with many columns needs strong evidence before a slice appears, and why a model that is simply noisy shows none: on random data with no real pattern, a slice is reported in a few runs out of a hundred, not in every other one.

A slice says **where** the model errs, not **why**. Click one to see its rows next to what the model said; a slice dominated by one value of a column you would not expect is often a data problem rather than a model problem.

Slices need the dataset the model was evaluated on to be open in the Model Builder (the same version, or for a Builder run the same number of rows), because they are made from the values of its columns. Without it the other sections work and Slices says why it is empty. A column that is nearly all distinct values (an identifier, a name, free text) is left out, since no slice of it could be tested.

## From a pipeline, the Experiments table or Research
The same panels open without a dataset being open anywhere:
- a pipeline run's **Evaluate** step has **Open error analysis**;
- a line of the **Experiments** table has **Errors**;
- a Research run has **Where it fails** on its Results.

DLWAY reads the rows itself: the dataset version the evaluation (or the training run) recorded, or, for Research, the data file kept with the generation the run was made from. If that version is gone, or too large to hold in one piece, the counts still show and the note says why the rows' values do not. A Research smoke check has synthetic data, so it has no analysis.

## Where two models disagree
When another classifier was scored on **the same rows** (the same part of the same dataset version), the sections gain **Against another model**: the rows both get right, the rows only one gets right, and the rows both miss, with McNemar's test saying whether the gap is more than chance would give. Click a count to see those rows with both answers side by side. In the Experiments table, select two runs and press **Where they disagree**. Two evaluations whose true labels differ row for row are refused: they are not the same rows.

## Why?
In a list of rows, **Why?** explains that one row: how far each feature moved the model's answer from the average, about the class it answered. Beside a failure slice, **Why?** measures permutation importance on the slice's rows alone: what the model leans on there. Both use the model's own train rows as the background, like the Model Builder's Explain tab. They need the model in the project and the dataset's values, so a model that reads pictures and a Research run have no **Why?**.

## Save these rows as a dataset
Open any list of rows (a confusion pair, a slice, the confident mistakes) and press **Save these rows as a dataset**. DLWAY writes them to the Data Hub as a new dataset with every column the data had, then:
- for a classifier: \`predicted\`, \`confidence\` (how sure the model was of what it predicted) and \`correct\`;
- for a regression: \`predicted\` and \`error\` (predicted minus actual).

A column of yours that already has one of those names is never overwritten: the model's gets \`_model\` after it. The new dataset is an ordinary one: look for wrong labels, fix them, or train on just those rows.

To look before saving, **Open in a grid** shows every row of the list with every column, in the same grid as the Data Hub.

## What it keeps, and its limits
- The predictions are kept with the evaluation, in this browser. An evaluation of more than 200,000 rows keeps a sample stratified by class (or, for a regression, by decile of the true value), and says so.
- A table too large to load into the browser is evaluated in pages through the data engine. Those evaluations have no stable row identities, so they keep no per-row predictions and Errors says so.
- A model that reads images, or an encoder's vectors, is scored with an Evaluate step in a pipeline; its rows are shown as their pictures when the table names them in a \`media_ref\` column.
- A Health check keeps the top 50 rows of each label check, so a row with no badge may still be a suspect further down that list.
- Groups by what the model learned are for a network trained in this browser on a table; a classical model has no hidden layer, and a model that reads pictures is not read inside here. Groups have no significance test behind them: a small group with a high rate may be chance, which its interval shows. Slices are the tested ones.
- The map is two principal components, not UMAP: the same picture every time, but groups apart in many dimensions can overlap on it.
- A failure slice opens in a grid here, not as a filter on the dataset's own page in the Data Hub, and does not add itself to a dashboard (Add to Dashboard adds the whole analysis).
- An evaluation made before predictions were kept has none, and Errors asks you to evaluate again.

See [Capsules and Verify](/docs/capsules-and-verify) for how a run is recorded, and [Is My Split Trustworthy?](/docs/is-my-split-trustworthy) for what to check before a run, so a number worth investigating is not one the split made up.`,
    },
  },
  {
    after: "gpu-out-of-memory-recovery",
    page: {
      slug: "saving-training-progress-in-the-browser",
      title: "Saving Training Progress in the Browser",
      description: "A power cut or a closed tab should cost one epoch, not the evening. Progress is saved in this browser after each checkpoint, and a run that stopped part-way offers Resume.",
      readTime: "4 min read",
      content: `## The problem
A long run on a laptop can end without warning: the battery, a closed lid, a crashed tab. Until now a project with **no folder** (one kept in this browser only) had nowhere to save a checkpoint, so everything since the start was lost.

## What is saved
After each checkpoint (the Training dialog's **Checkpoints** setting; every epoch by default) the model's **weights and the epoch it reached** are written to this browser's private file storage, one slot for each model name, replacing the one before. It is the same file a project folder would hold, written by the same code.

With a **project folder open**, nothing changes: checkpoints go to its \`checkpoints/\` folder as before.

The setting is **Training → Save progress in this browser**, on by default for a project with no folder. Under it each saved slot is listed with its epoch, size and age, and **Discard** deletes it. Deleting a project deletes its slots.

## Runs that were waiting
Runs you **queued** (the Queue button while another run is going, or the extra runs of a group) are kept across a reload, but they **do not start by themselves**. When you open the project again, a bar above the canvas says, for example: *2 queued runs were kept from your last visit and have not started.* **Start 2** puts them back in the queue, in the order you asked for them, on the version of the data each was asked for and with the design and settings as they were then; **Discard** drops them. The Runs tab lists them as *kept · waiting for OK*. A run that was already going when the page closed is not in this list: its saved progress is the checkpoint below.

## Resuming
Open the Model Builder after a run stopped part-way (a power cut, a closed browser, or the Stop button) and a bar above the canvas says, for example: *Training fashion-cnn stopped at epoch 7 of 20.* **Resume from epoch 7** starts the run again from the saved weights and the epoch it reached; the run's log says *Resumed fashion-cnn from epoch 7*. **Discard** deletes the slot.

## What cannot be restored
TensorFlow.js cannot restore an optimizer's internal state, so a resumed run starts with **fresh optimizer moments**: it is a warm start, not a bit-for-bit continuation. Its curve may show a small step at the resume. A resumed run is therefore not expected to match a run that was never interrupted.

Resuming turns the Training dialog's **Resume from the last checkpoint** setting on for that run only, and puts it back afterwards: left on, every later run would start from the end of the last one and train for no epochs.

## Presets for a small laptop
The Training dialog has three presets, which only fill in settings you can see and change:
- **Quick check:** one epoch, no checkpoints, no early stopping. Does the model run at all, before an hour is spent on it. It uses all the data; a sample is not offered yet.
- **Low memory:** batch size 16 and a 2 GB memory budget for the browser, so the memory check says what does not fit and suggests how to shrink it.
- **Low power:** saves progress after every epoch and stops early after 3 epochs with no improvement.

## In the storage manager
**Projects → Storage** lists each model's saved progress under Model Builder with its size and the epoch it reached, and deletes one slot at a time.

## Limits
- Only the weights and the epoch are kept, once per checkpoint. A long epoch is not saved part-way through it.
- A browser can clear its private storage when the device is short of space. For work that matters, open a project folder.
- A run that is not a TensorFlow.js run in the browser (a remote kernel, a classical model) has its own checkpoints or none.

See [When the GPU Runs Out of Memory](/docs/gpu-out-of-memory-recovery) for runs that stop for that reason, and [Privacy and Storage](/docs/privacy-and-storage) for what this browser keeps.`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "comparing-runs-honestly",
      title: "Comparing Runs Honestly",
      description: "One run gives one number, and another seed would have given another. Repeat a run with other seeds, read the mean and its 95% interval, and ask whether A is really better than B.",
      readTime: "6 min read",
      content: `## Why one run is not enough
Train a model twice and you get two accuracies. The starting weights, the dropout and the rows held out for validation all depend on the seed, so a difference of half a point between two models may be nothing but that. Most reported results are a single run. DLWAY makes the repeat cheap and says what it found.

## Repeat a run
In **Training settings**, under **Runs**, choose **3** or **5**. Train starts the run and queues the others, each with the next seed, as one **group**. They run one after another. In the **Runs** tab each shows *one of 5 runs of this experiment* with the mean of the validation figure and its **95% interval**.

The interval is the mean plus or minus t · s / √n, with t the Student value for n − 1 degrees of freedom. A group of one has a number and no interval (*1 run: no interval*); a group of two has a very wide one and says so.

Each seed changes the rows held out for validation as well as the starting weights. That measures the variation a reader of the result would see. To compare two architectures on the same rows instead, turn on **Hold out the same rows in every run** (under Runs): the seeds then change only the starting weights, dropout and the order of the rows. Pin the same seed for both designs and their runs are paired seed by seed.

## Tags, notes and stars
Every run can be starred, given tags and a note, in its detail in the Runs tab. They are kept on the run's own record, so they go with it in an export or a capsule.

## The Experiments view
**Experiments** in the sidebar (also **Open in Experiments** in the Runs tab, or *Go to Experiments* in the command palette) lists every run the project has kept: Model Builder runs (networks and classical models), pipeline training steps, hyperparameter searches, Fine-Tune runs and Research runs, in one table. A classical model is fitted in one go, so it has no curve and no Capsule and Verify. A run whose model has been evaluated carries those figures too: \`testAccuracy\`, \`testMacroF1\`, \`testAuc\`, \`testRmse\`, \`testR2\` and the validation ones, from the Model Builder's scoring or a pipeline's Evaluate step.

- **Filter** with words and keys: \`tag:baseline design:"Simple CNN" data:v3 kind:research status:completed starred valAccuracy>0.9 loss<=0.2\`.
- **Group by** design, data version, tag or any setting. **Columns** picks settings (the ones that vary come first) and results; click a heading to sort.
- Runs repeated with other seeds are **one line** with the mean ± the half-width of its 95% interval; open it to see each seed.
- Tick up to six runs or groups to **draw their curves** on one chart (a group is its mean with its interval as a band), or tick exactly two runs for **Side by side**: what changed in the settings and layers, the data and its hash, where each ran, the lines of the script that differ, and the difference in results.
- Star runs, tag a selection, and export the table as **CSV** or a **LaTeX** table (mean ± interval; a figure is bold only when it is reliably better than every other, never from one run).

- A search is one line showing its **best** trial; open it to see every trial.
- **Dashboard** adds an *Experiments* page: each experiment's figure with the 95% interval of its runs, that figure against the setting that varies most, the curves, and the runs. It draws from two live tables, *Experiment runs* and *Experiment curves*, which any dashboard page can use; **Save a copy to Data Hub** freezes one as a dataset you can query with SQL.

The table stores nothing of its own: it reads the records each module keeps, and tags travel with them.

## Is A really better than B?
**Compare runs** (in the Runs tab, or **Compare** in Experiments) takes two runs or two groups and one number. It gives the difference first, with its 95% interval, then what it rests on.

**Across seeds.** With two or more runs on each side: Welch's t-test, with the Mann-Whitney test beside it, which does not assume a normal distribution. When every run on both sides held out the same rows and the seeds match, it is a paired t-test with Wilcoxon's signed-rank beside it.

**On the same rows.** The scoring of a model keeps its answer for every row. When the runs on both sides were scored on the same data, the rows that every one of them held out are compared: a paired bootstrap of the difference over those rows (accuracy, macro-F1, RMSE or MAE), with McNemar's test (classification) or Wilcoxon's (regression) on the rows where they differ. A group answers each row by the majority of its runs (the mean, for a number). With no split column and a different split per seed, few rows are shared by every run, and the dialog says so.

**The verdict.** *A is better* only when every analysis that could be run puts the whole interval on A's side. Otherwise: *no reliable difference*, which means the difference could not be told apart from the variation between runs. It does not mean the two are the same. It then says how many seeds per model would be needed to detect a difference that matters (half a point for an accuracy), from the spread observed.

When several comparisons are made together the p-values are Holm-adjusted across them; the intervals are not.

## What it does not do
- It does not call a result significant without saying how large, and never "A wins" from a single run: it says *1 run: its variation is unknown*.
- It compares what it is given. Two models trained on different data versions differ in the data as well as the model; the dialog says so.
- AUC is not recomputed on the same rows; compare it across seeds.
- Runs trained before their models kept row answers can only be compared across seeds. Train them again to compare on the same rows.

See [Capsules and Verify](/docs/capsules-and-verify) for repeating one run to check it, and [Is My Split Trustworthy?](/docs/is-my-split-trustworthy).`,
    },
  },
  {
    after: "portable-projects",
    page: {
      slug: "export-a-design-as-a-notebook",
      title: "Export a Design as a Notebook",
      description: "One .ipynb that rebuilds a design's project, trains it with PyTorch and checks the ONNX file it writes, in Colab or Jupyter, with nothing from DLWAY. What is in it and what it needs.",
      readTime: "4 min read",
      content: `## What it is
The **Export** panel (**Export…** on the Model Builder's Code tab, or *Export portable project* in the command palette) lists what the open design can be exported as. Choose one, then **Download** it or **Add to the project** (as files for the Code editor and an attached kernel). **Notebook** saves one \`.ipynb\` file. It is the portable project of [Portable Projects and Scale to GPU](/docs/portable-projects) in a single file, so a design leaves DLWAY without its folder:

1. **Setup**: one \`%pip install\` line with the packages the project pins, and \`onnx\`, \`onnxruntime\` and \`matplotlib\`.
2. **The model**: the layers as the canvas drew them, as a readable \`nn.Module\` in a cell of its own, written to \`model.py\`. Its layers have the canvas's names. Edit it, and the next cells use what you wrote.
3. **The project**: the runner that trains, the configuration, the run that was prepared, and the data (as Parquet), written as files by one cell.
4. **Train**: one cell runs the runner with the settings the canvas had. The same seed gives the same weights on the same machine.
5. **The curves**: loss and accuracy by epoch.
6. **The ONNX file**: the runner writes \`model.onnx\`; this cell runs it in ONNX Runtime and in PyTorch on the same rows and prints how far apart the answers are.

Run the cells from the top. On Colab, choose a GPU runtime first.

## What it needs
- A design the portable format can carry (the badge in the Model Builder says). A design with layers the format does not carry has no notebook, and the dialog says why.
- Data up to about 6 MB travels inside the notebook. A larger table is not carried: the notebook says so, and a cell checks that you put the project's \`dlway/datasets\` folder beside it.

## What it is tested with
The notebook is run, cell by cell, in an empty folder with a CPU build of PyTorch: it must train, write the ONNX file, and get answers from ONNX Runtime within 1e-4 of PyTorch's. Colab itself and a GPU run have not been tried.

## The single-file script
**PyTorch script** in the same panel saves a zip with one PyTorch file, its data as \`data.parquet\`, \`requirements.txt\` and a README. The file reads top to bottom: the settings, the model as a class, repeatability, data loading and the split, the loss and optimizer, the training loop, the evaluation (accuracy, macro F1 and confusion, or RMSE, MAE and R²), and an export that writes the weights and, with \`onnx\` installed, an ONNX file checked against PyTorch.

\`\`\`
pip install -r requirements.txt
python iris_mlp_train.py --data data.parquet --epochs 20
\`\`\`

The loss, TensorFlow.js's optimizers and the evaluation are the runner's own functions copied in, and a test requires the script to train **exactly** the weights the runner trains. \`--data\` takes Parquet or CSV; with a \`__split\` column the rows are split as the Studio split them, otherwise the Model Builder's seeded hold-out is made again. For a picture dataset the zip carries \`labels.parquet\` and the pictures it names.

## Trained weights
When the design has a run that kept its model, the panel offers **Trained weights** for the PyTorch script, the notebook and the Keras script. The script zip then carries \`weights.safetensors\` (converted to PyTorch's layout) and the README shows how to score the held-out rows with them (\`--weights weights.safetensors --epochs 0\`) or train on from them; the notebook gets a cell that loads them and scores the held-out rows; the Keras zip carries \`weights.npz\` and \`DLWAY_EPOCHS=0\` scores them without training (dense, convolution, embedding and normalisation layers only: TensorFlow.js's recurrent layers use another curve than Keras 3's). Tests require each to answer what the browser's model answers. A run whose design was edited since is refused, saying what differs.

**Trained model as ONNX** writes the run's model as ONNX only after ONNX Runtime Web gives TensorFlow.js's answers from the file, without creating a deployment; a classical model is written by its own writer. Each export is noted in the project's activity.

**TensorFlow.js (Node)** saves the Studio's own training code as \`train.mjs\` with the data as CSV and a \`package.json\`: \`npm install\`, then \`node train.mjs\`. It uses \`@tensorflow/tfjs-node\` when it installs and plain JavaScript otherwise. Tables only.

**Trained model** saves the run's TensorFlow.js model (\`model.json\` and \`weights.bin\`), which \`tf.loadLayersModel\` reads. Binary files are left out when you add an export to the project: download it to get them.

## A Keras or scikit-learn script
**Keras / scikit-learn** saves the code the Python kernel target generates, as a file that reads \`data.csv\` beside it and installs nothing, with pinned requirements. It works for designs the PyTorch path does not carry too. TensorFlow is in maintenance mode, so prefer the PyTorch script; without a \`split\` column it holds rows out with scikit-learn's generator and numbers classes in sorted order, so its figures can differ from the Studio's.

## What it does not do
- The notebook's training loop is the runner's, which is held to what the browser trains, not a short loop written for reading (the script's is).
- It does not include a design the browser cannot train (attention, for one), since the portable format does not carry it yet.`,
    },
  },
  {
    after: "model-builder",
    page: {
      slug: "reading-the-x-ray",
      title: "Reading the X-ray",
      description: "Switch on X-ray in Training settings and, after every epoch, DLWAY looks inside each layer and says what is wrong at that layer: dead units, gradients that fade, a learning rate that is off. What each finding means and why its fix helps.",
      readTime: "6 min read",
      content: `## What it does
A loss curve says that training is going badly, not where. With **X-ray** on (Training settings), after every epoch DLWAY runs the model once on a fixed batch of 128 rows (64 pictures), in inference mode, and measures each layer: how much of what it outputs is zero or saturated, how large its gradient is, and how far its weights moved since the last look. Rules read those numbers and the curves and say what is wrong, at the layer, in the Run tab.

It does not change training. The probe draws no random numbers and updates nothing, so a run with X-ray on trains to exactly the weights a run with it off does (a test checks this). If a probe fails, X-ray turns itself off for the rest of the run and says so; the run goes on.

It works for models with built-in losses: one output or several, trained on a table, on pictures or on a large table read in pages. A run of fewer than five epochs is also probed three times within its first epoch, and **Detailed** (Training settings) probes about four times every epoch. If probing took more than a twentieth of the training time, it probes half as many rows and says so.

## The findings
| Finding | What it says | Why the fixes help |
|---|---|---|
| **Dead units** (X1) | In a ReLU layer, a share of units are zero for every probe row, at two probes in a row. Over 40% is a warning, over 80% an error. | A dead unit passes no gradient, so it cannot recover. **LeakyReLU** keeps a small slope below zero; **BatchNorm** recentres what the unit sees; a **lower learning rate** stops the step that killed it. |
| **Gradients fade** (X2) | The gradient at the first layer is a thousand times smaller than at the last, and the first layers' weights barely move. Saturated sigmoid or tanh outputs are named as the likely cause. | Layers near the input learn nothing. **ReLU** does not saturate; **BatchNorm** keeps each layer's input in the range where the gradient is alive. |
| **Gradients explode, or the loss is not a number** (X3) | The loss became NaN or infinite (an error), or a gradient grew tenfold twice in a row. | The weights are thrown about instead of nudged. A **lower learning rate** is the first fix. |
| **Overfitting** (X4) | Validation loss has risen for two epochs while training loss falls, and the gap is over 20% of the training loss. | The model is fitting rows, not the pattern. **Dropout** after the widest layer, **early stopping**, **weight decay**. |
| **Learning rate** (X5) | Too high: the loss jumps up and down. Too low: the weights barely move and the loss falls under 1% an epoch. | A healthy step changes a weight by about a thousandth of its size. |
| **Inputs on different scales** (X6) | One column is in the thousands next to one in fractions. | A **BatchNorm** straight after the input rescales them. |
| **Not learning** (X7) | After three epochs the model does no better than always guessing the commonest class. | Nothing has been learned: a learning rate, the labels, or inputs with no signal. |

A finding that was measured while the run was going says **so far**; when the run ends it is read again and one that recovered is withdrawn. One cause is reported once: a loss that went to NaN is not also reported as a learning rate that was too high.

## The fixes
Each finding offers fixes that edit the design: switch a layer's activation, add a BatchNorm or Dropout on a connection, change the optimizer's learning rate, turn on early stopping. **Nothing is applied for you**, and nothing is offered while the run is going. A fix to the learning rate or weight decay needs an optimizer layer on the canvas.

## The X-ray view on the canvas
When the last run had X-ray on, the canvas toolbar gains an **X-ray** button. It colours each layer by the size of its gradient at the latest probe, on a log scale from the smallest layer to the largest, marks the layers something was found about, and lists the gradients by depth beside the graph (click one to go to it). Select a layer and the Inspector shows how its gradient, update ratio, dead and saturated units moved over the probes, and its activations as a stack of histograms, one for each epoch. A kept run keeps its measurements: its detail in the Runs tab says how many errors and warnings it found, shows them again, and downloads the frames as JSON.

## PyTorch runs
A design exported with X-ray on makes the portable runner record the same measurements (or run it with \`--xray\`); a run read back into the Studio keeps them, under the same layers. The single-file PyTorch script takes \`--xray\` too and writes \`out/xray.json\`.

## What it does not do yet
- The numbers are measured on a fixed batch in inference mode, not on the batches training saw: dropout is off and batch-norm uses its running statistics. That is enough for orders of magnitude, dead units and saturation, and it is what keeps training unchanged.
- The thresholds are the plan's starting values, tested on broken models made for each rule and on healthy ones; they have not been calibrated on a wider set of models.
- The PyTorch code Research generates has no probe yet.

See [Comparing Runs Honestly](/docs/comparing-runs-honestly) to test whether a fix helped, and [How the Canvas Checks Shapes](/docs/how-the-canvas-checks-shapes).`,
    },
  },
  {
    after: "importing-data",
    page: {
      slug: "sensors-and-recording",
      title: "Sensors and Live Recording",
      description: "Record sensors over USB, Bluetooth, MQTT or WebSocket (or a simulated board), several at once if needed, label what is happening as it happens, and save each recording as a session in a dataset.",
      readTime: "7 min read",
      content: `## What it is for
A project with a sensor (movement, temperature, light, heartbeat) needs the readings in a table before anything can be learned from them. **Data Hub → Add data → Live stream / device → Set up a recording** (or **Ctrl K → Record from a sensor**) reads them straight from your board (over USB, Bluetooth, an MQTT broker or a WebSocket), shows them live, and saves them as a dataset in this browser. Nothing is sent to DLWAY.

## Connecting a board
1. Plug the board in. Upload a sketch that prints one line per reading (the examples are listed at the bottom).
2. Choose **USB board**, set the **baud rate** to the one in the sketch's Serial.begin(...) (115200 and 9600 are the usual ones) and press **Choose the board and start**. The browser asks which port; pick the board.
3. A board the browser has allowed before can be chosen from the list and reopened without asking. **Forget** takes it off the list.

USB needs **Chrome, Edge or Opera** on a computer, or **Firefox 151 or newer**. Safari and phones cannot talk to USB devices. If the board never appears in the browser's list, its USB driver is probably missing (many cheap Arduino and ESP32 boards use a CH340 chip that Windows needs a driver for). If opening fails, close the Arduino IDE's Serial Monitor: only one program can hold a port.

No board? Choose **Simulated board**. It prints real-looking readings (a motion sensor that rests, waves, shakes and taps; a noisy signal with 50 Hz hum; a temperature sensor with the odd bad reading; a heartbeat), so the whole path from recording to a trained model can be tried without hardware.

## How the lines are read
Most sketches print one of these, and DLWAY works out which from the first lines:

| Format | Example line |
|---|---|
| Arduino Serial Plotter | temp:23.4,hum:51.2 (or ax:0.01 ay:-0.98 az:0.12; = also works; bare numbers are named value1, value2…) |
| Columns | t,ax,ay,az on the first line, then 1203,0.01,-0.98,0.12 (commas, tabs, semicolons or spaces) |
| JSON lines | {"t":1203,"temp":23.4} |
| Binary frames | Fixed-size frames of bytes, described by you (below); never guessed |

A line that does not fit is counted and shown, never silently dropped, and is left out of the recording. If nothing can be read, DLWAY says so and suggests checking the baud rate. Open **How the readings are read** to choose a format by hand.

## Bluetooth
Choose **Bluetooth** for a Bluetooth Low Energy board. It needs Chrome or Edge on a computer or an Android phone (not Firefox, Safari or iPhones). Pick how the board sends:
- **Serial over BLE (Nordic UART)**: ESP32 BLE UART sketches, Adafruit boards, micro:bit.
- **HM-10 style module (FFE0)**: HM-10, HM-19, AT-09 and similar.
- **Another service**: give the service UUID (four hex digits or in full) and, if the service has several characteristics, which one to read and which to write.

Press **Choose the device and start** and pick the board in the browser's list; **Name starts with** shortens the list. What arrives is read exactly as USB data is. A classic serial module (HC-05, HC-06) is not Bluetooth Low Energy: pair it in the computer's own Bluetooth settings and read it as a **USB board**, because it appears as a serial port.

## MQTT
Choose **MQTT broker** and give the broker's WebSocket address, the topic and, if the broker asks, a user name and password. Each message is one reading in one of the formats above (or one or more binary frames). + and # in the topic listen to several topics, which then all go into the same table; to keep boards apart, add each as its own board (see Several boards at once). Your browser talks to the broker directly, and the password is not saved.

The broker must offer **MQTT over WebSocket**, because a browser cannot open the usual port 1883. With Mosquitto, add to its configuration: listener 9001, then protocol websockets. The address must be wss://, or ws://localhost for a broker on this computer (a secure page may not reach a plain ws:// address on another machine).

## Binary frames
Printed text is easy but slow: for fast sampling a board can send bytes. Under **How the readings are read** choose **Binary** and describe one frame:
- **Fields**, in order, as name:type with u8, i8, u16, i16, u32, i32, f32 or f64. Add *0.001 to scale a raw number and +5 or -40 to shift it; a field called _ is skipped. Example: ms:u32, ax:i16*0.001, ay:i16*0.001, az:i16*0.001.
- **Header bytes** that every frame starts with (AA 55). Required over USB and Bluetooth; may be left empty for MQTT and WebSocket, where each message then has to hold whole frames.
- **Byte order** (Arduino, ESP32 and Pico are little-endian) and an optional **checksum**: sum, XOR, CRC-8, CRC-16 CCITT-FALSE or CRC-16 Modbus, over the fields or over the header and fields.

The setup shows the size of a frame and writes the **Arduino code** that sends it. A frame with a bad checksum is dropped and counted, and DLWAY finds the next header; if nothing at all matches, it says so.

## Several boards at once
**Read another board at the same time** adds up to three more (four in all), of any kind: two Arduinos, a Bluetooth sensor and an MQTT topic. Name them (left wrist, right wrist). Each further USB board or Bluetooth device is chosen there beforehand, because the browser shows its list only for a click. All are read with the same format and time settings.
- A label or a marker goes on every board at the same moment.
- Each board is saved as its own session ("2026-11-30 14:00 · left wrist") in one dataset, so signal steps treat them one at a time.
- The live view shows one board at a time; the tabs above the plot switch, and show each board's samples and rate.
- A board that drops out stops on its own while the others go on.
- In a long recording each further board is written into its own dataset.
- Each board's time starts at its own first sample. The received_at column is the computer's clock, to line boards up.

## Where the time comes from
Filters and spectra need to know when each sample was taken. A recording uses, in this order of preference:
- **The board's own clock.** If a printed value is named ms, millis, micros, us, t or time, it is used (and a wrap at 2³² is handled). This is the most accurate.
- **A fixed rate**, when the sketch samples at a known number of times a second.
- **The computer's clock**, the moment each line arrived. USB delivers lines in bursts, so this has a few milliseconds of jitter. DLWAY spreads a burst over the time since the last one to soften this.

The live view shows the measured **rate**, whether the **timing** is even, the number of **gaps** (stalls) and **unreadable** lines, so a problem is seen while there is still time to fix it.

## Labelling while you record
Type the labels you will need (idle, wave, shake) before you start, or add them during the recording. **Keys 1–9** set the label for every sample from then on, **0** clears it, and **M** drops a marker. The plot shades each labelled stretch. The label becomes a column, so the table is ready to learn from. With the simulated motion board, a hint says what it is doing now, so you can press the matching key.

## The recording goes on
The recording is not a screen. Close the window and a red button at the bottom left shows it is still running; open PrepFlow or the Model Builder and carry on. Every couple of seconds the new samples are also kept safe in this browser, so a closed tab or a crash loses only the last moments: the next time the project opens, **Recover** offers to save what was kept. An unplugged board ends the recording and saves what arrived. The browser asks before the tab is closed during a recording.

An ordinary recording holds up to 1,000,000 samples (about 2 hours 45 minutes at 100 Hz) in memory while it runs; for anything longer, see Long recordings below. Sleeping the computer suspends USB and Bluetooth connections. The port is read in a worker, off the page's thread, so a busy page does not delay the bytes the board sends; where the browser cannot do that, the page reads the port itself.

## Long recordings
Tick **A long recording** in the setup and the recording is written out as it goes, in pieces of 50,000 samples, and only the latest samples stay in memory. It is then not limited by memory (up to 20,000,000 samples), and the dataset can be read while it is still recording:
- **Publish now** makes everything recorded so far the dataset's newest version, and the recording goes on. A pipeline or PrepFlow that reads the dataset then sees it. The setup can also do this every few minutes by itself.
- Publishing is cheap, because a version only lists the pieces; the pieces already written are the same files in every version.
- The recording is one session whose samples keep their numbers across the pieces.
- If the tab closes, **Recover** carries on in the same dataset from what was last published: no sample is lost or doubled. Samples recorded after the last safekeeping copy (a couple of seconds) are lost, as with any recording.
- The live plot shows the latest samples only. Saved to a dataset made in pieces, a recording is read by the signal steps like any other; for one too big to hold, use the **Process signals** pipeline step.

## Run a model on the live signal
Open **Run a model on the live signal** on the recording screen, choose a model you trained, and it answers every half second while the board prints. It reads what the model was trained on from the model itself: a model of single readings (inputs named ax, ay, az) is given the latest reading; a model of windows (inputs named ax_mean, ax_std, ax_power_0.5_3, the table the Window features step makes) is given the latest window of the signal, put through that very step, so the numbers are made the same way. Say how long the window is: it must be the one the model was trained with.

Tick **Send the answer back to the board** and each answer is written to the port as a line of text: the label (shake), the label with its confidence (shake,0.93) or the class number. Send only when the answer changes, or only when the model is sure enough, so the board is not flooded. Over USB the sketch reads it with Serial.readStringUntil with a newline. Answers can also go back over Bluetooth, to a WebSocket, or to an MQTT topic you name for them.

## What is saved
Each recording is a **session** in a dataset. The table has the **session**, the sample number **seq**, the time **t** in seconds, **received_at**, a column for each thing the board printed, and **label** and **marker** columns when you used them. Choose **Save into → Add to an existing dataset** and the next recording is added as another session under the earlier ones (a dataset holds up to 2,000,000 samples this way). Signal steps work on one session at a time, so a filter never runs across two recordings.

## Next
- Look at it, try a filter and see the frequencies: **Signal Lab** (opened from the saved screen, or **Ctrl K → Open in Signal Lab**).
- Process it in PrepFlow with the [signal and image steps](/docs/signal-and-vision-steps), then train a classifier from the window features.
- A pipeline for the whole thing: the **Record from a device, make features, then train and evaluate** template records into the table your PrepFlow flow reads, runs the flow on the version the recording just made, and trains and scores a model. **Process signals (big recordings)** runs a flow of signal steps over a table too big to hold, one session at a time.
- Record on a schedule or when a pipeline runs: the **Record from a device** pipeline step records a USB board (one the browser already allows), a topic on an MQTT broker, a WebSocket or the simulated board for a set time and adds the run as a session. A broker password is kept as a secret in this browser; the pipeline holds only its name. Bluetooth is not offered, because the browser opens a Bluetooth device only for a click. The tab must be open.

## WebSocket, and boards the browser cannot open
**WebSocket** reads a wss:// address (or ws://localhost) where each message is one line in the formats above, or binary frames. A device the browser cannot reach directly, such as a camera or a board with a plain TCP server on the local network, can be passed through a short Python script on your computer that serves its lines on ws://localhost:8765: see the bridge below.

## Example sketches
Open these files, copy them into your board's tools and adjust the pins:
- [Arduino: one analog reading, 100 times a second](/examples/sketches/arduino_analog_plotter.ino)
- [Arduino: MPU-6050 accelerometer, 50 times a second](/examples/sketches/arduino_accelerometer_mpu6050.ino)
- [ESP32: ADC reading with a microsecond clock](/examples/sketches/esp32_adc_serial.ino)
- [Raspberry Pi Pico (MicroPython)](/examples/sketches/pico_micropython_adc.py)
- [micro:bit (MakeCode)](/examples/sketches/microbit_makecode.txt)
- [ESP32 over Bluetooth Low Energy (Nordic UART)](/examples/sketches/esp32_ble_uart.ino)
- [Arduino: binary frames, 500 readings a second](/examples/sketches/arduino_binary_frames.ino)
- [Optional bridge: a serial port as a local WebSocket](/examples/bridge/serial_to_websocket.py)`,
    },
  },
  {
    after: "prepflow-transforms",
    page: {
      slug: "signal-and-vision-steps",
      title: "Signal and Image Steps",
      description: "Filters, spectra, peaks and window features for sensor recordings, and edge detection, thresholds and measurements for pictures, with the Signal Lab and Image Lab to try them first.",
      readTime: "8 min read",
      content: `## Why they match the Python you know
Every signal step is built on the same functions as SciPy and NumPy, and every image step on the same as OpenCV, and they are checked against them: a Butterworth filter, a Welch spectrum, a peak search and a Canny edge map give the numbers the Python gives. The exported Python script for a PrepFlow flow runs these steps with SciPy and pandas and gives the same table (a test runs it in a real Python and compares).

## Signal steps
They work on a **sensor table**: a **session** column (one value per recording), a **t** column (seconds) and one number column per channel, exactly what a recording makes. Each step processes one session at a time, takes the sample rate from the time column unless you give one, bridges missing readings while it works and leaves them empty afterwards, and by default adds a new column beside the original so the two can be compared.

| Step | What it does |
|---|---|
| Remove drift (detrend) | Takes out the average or the best straight line |
| Calibrate to units | Multiply and add, or two known readings |
| Filter (Butterworth) | Low-pass, high-pass, band-pass or band-stop, order 1–8, zero phase by default |
| Remove mains hum (notch) | Cuts 50 or 60 Hz |
| Smooth | Moving average, median or Savitzky–Golay |
| Remove spikes (Hampel) | Replaces readings far from their neighbours and flags them |
| Envelope | Hilbert or RMS outline of an oscillation |
| Find peaks | Marks peaks by height, spacing, prominence and width in a true or false column |
| Vector magnitude | Combines axes, for example sqrt(ax² + ay² + az²) |
| Resample to a fixed rate | Linear (any timing) or polyphase (filtered, exact ratios) |
| Spectrum (FFT) | A table of frequency against amplitude or Welch power |
| Spectrogram | Strength by time and frequency |
| Window features | One row per window with its label: mean, spread, RMS, dominant frequency, band powers and more |

**Window features** is the step between a recording and a model. It cuts each session into windows (say 2 seconds every 1 second), describes each with the features you choose, and gives each window the label that holds most of it (or drops windows that straddle two labels). The result is an ordinary table you can send to **Train classical**, to the Model Builder, or to a pipeline.

A zero-phase filter needs a session longer than about 40 samples; a shorter one is left out and the run says so. A cutoff must be below half the sample rate, and DLWAY says what that is for your recording.

## Signal Lab
Open it from the recorder's saved screen or with **Ctrl K → Open in Signal Lab**. Pick a session and a channel, switch on a notch, a filter or smoothing, and watch the signal, its frequencies (with the filter's cutoff marked and its response drawn) and a spectrogram change. The lab works on the part you select, up to 300,000 samples. Two tabs write what is on screen as the **SciPy code** and as the **PrepFlow steps** (with their settings) that repeat it on every session; **Add to PrepFlow** puts those steps on the PrepFlow canvas, one after the other, starting at the dataset.

## Image steps
They work on a column of pictures (a folder of pictures dropped into Data Hub makes a table with the pictures in a column called **media_ref**). The Image Lab's **Add to PrepFlow** button puts the steps you stacked on the canvas, one after the other.

| Step | What it does |
|---|---|
| Blur or sharpen | Gaussian, box, median, edge-keeping (bilateral) or sharpen |
| Detect edges | Canny, Sobel, Scharr or Laplacian |
| Make pictures black and white | Fixed, Otsu or adaptive threshold |
| Grow, shrink and clean shapes | Erode, dilate, open, close, outline, top-hat, black-hat |
| Grey, contrast and brightness | Grey, histogram equalisation, local contrast (CLAHE), brightness and contrast, gamma, invert |
| Describe texture | Local binary patterns, as a picture or as a ten-bin histogram |
| Find outlines, lines and circles | Contour tracing (the outline of every white shape, with or without holes, optionally simplified), Hough lines (from an edge picture) and Hough circles, drawn white on black |
| Pick out a colour | A hue, saturation and brightness range as a mask |
| Measure pictures | Numbers only: brightness, share of white, number of objects, sharpness, an 8-bin histogram, a ten-bin texture histogram, a 36-number shape descriptor (HOG), and from the traced outlines the number of shapes and holes and the largest shape's length, roundness, solidity, width over height and corners |

Each step can add a new picture column, replace the pictures, or only add the measured numbers. The numbers make a table a classical model can learn from without a neural network: the share of edge pixels in a Canny map, the number of objects after a threshold, how sharp a photo is, whether the largest shape has three corners or four.

The outline numbers describe the white shapes of a black-and-white picture, so measure them after a threshold or a colour mask. In **Find outlines, lines and circles** they are read from the picture going into the step, not from the drawn outlines.

## Image Lab
**Ctrl K → Open Image Lab**, or Add data → Live stream / device → Open the camera. Stack steps on a picture, a sample scene or the **live camera** (Canny edges follow your hand), move the sliders and see the result at once. Tabs show the **OpenCV code** and the **PrepFlow steps** for the stack. With the camera running, **Take a photo** adds it to a set; give a label first and each label becomes a folder, so **Save as an image dataset** makes the folder layout Data Hub reads as classes.

## Limits
- Image steps run in the browser, on the pictures stored in the project. A remote Python kernel cannot read them, so the exported script marks them as browser-only.
- The lab previews at up to 640 pixels; the steps run on the full picture.
- Contour tracing equals cv2.findContours point for point, with the same order and hierarchy, and the outline measurements and simplification equal cv2's. Areas are measured through the centres of the edge pixels, so a filled 5 by 5 square has area 16 and a thin line 0.
- Texture (local binary patterns) and the HOG shape descriptor equal scikit-image's, Hough lines equal cv2.HoughLines line for line, and CLAHE equals cv2's pixel for pixel. Hough circles use OpenCV's method and find the same circles to within a pixel or two, but read each radius a little differently. The 36-number shape descriptor scales the picture to 32 by 32 first.
- Canny matches OpenCV's cv2.Canny pixel for pixel on the test pictures; blurs on 8-bit pictures can differ by one grey level, because OpenCV uses fixed-point arithmetic there.`,
    },
  },
];
