// Module tutorials: each walks one part of the Studio end to end. `content` is the Markdown subset components/marketing/content/Prose.tsx renders.

import type { Tutorial } from "./tutorials";

export const MODULE_TUTORIALS: Tutorial[] = [
  {
    slug: "find-leakage-before-you-train",
    title: "Find Leakage Before You Train",
    category: "Data",
    difficulty: "Beginner",
    time: "15 min",
    description: "Plant two common mistakes in a small table, let the integrity check find them, and fix them from the Health tab.",
    content: `## What you will do
Make a table that looks too good to be true, see why, and fix it.

## Before you start
A CSV with a few hundred rows, a few feature columns and a label column. Add a column named \`split\` with \`train\`, \`val\` or \`test\` on each row (or let the Splits screen add it).

## Step 1: Plant two mistakes
In a copy of the file: copy ten training rows into the test rows, and add a column \`answer\` that repeats the label. Import it into the **Data Hub**.

## Step 2: Say what the columns are
Open the dataset's **Schema**: mark the label as **target** and the split column as **split**.

## Step 3: Open the Health tab
Open **Health** on the version (or wait: a check runs on its own). The score is under 50, because a blocking problem means results from this split cannot be trusted. You will see the ten test rows that are also in training, and the column that is the answer.

## Step 4: Fix them
Use **Do not use answer as a feature**, then **Remove the copies**: Transform opens with the step, and applying it makes a new version. The new version is checked again; the score goes up.

## Step 5: Train
In the **Model Builder**, choose the new version. The version menu shows its score, and the check before training has nothing blocking to say.

## Where to go next
- What every check means: [Is My Split Trustworthy?](/docs/is-my-split-trustworthy)`,
  },
  {
    slug: "is-model-a-better-than-model-b",
    title: "Is Model A Really Better Than Model B?",
    category: "Train and Ship",
    difficulty: "Intermediate",
    time: "20 min",
    description: "Repeat two designs with the same seeds on the same held-out rows, and let the Experiments view say whether the difference is more than chance.",
    content: `## What you will do
Train two versions of a network on one table, five times each, and ask which is better.

## Before you start
- A project with a labelled table in the Data Hub (a few hundred rows or more)
- A model on the Model Builder canvas that trains on it

## Step 1: Fix what should stay fixed
In **Training settings**, set **Runs** to **5**, turn on **Hold out the same rows in every run**, and turn on **Use the same seed every run** (42 will do). Both designs then train with the same five seeds on the same rows, so their runs can be paired.

## Step 2: Train the first design
Press **Train**. The first run starts and four are queued; they run one after another.

## Step 3: Change one thing
Change one thing about the model, such as the units of a dense layer or adding dropout, and give it another model name. Press **Train** again with the same settings.

## Step 4: Read the table
Open **Experiments**. Each design is one line: the mean of its five runs and the half-width of its 95% interval. Tick both lines and draw their curves.

## Step 5: Ask the question
Press **Compare**, choose the two groups and **testAccuracy** (or **valAccuracy** when the data has no test rows). Read the difference and its interval first. The words *A is better* appear only when both analyses (across seeds, and on the same rows) agree.

## Step 6: Keep the figure
Press **Dashboard** for a chart of each experiment with its interval, or **LaTeX** for a table for a report.

## Where to go next
- What the tests are and what they do not say: [Comparing Runs Honestly](/docs/comparing-runs-honestly)
- Find the rows the better model still gets wrong: [Finding Where a Model Fails](/docs/finding-where-a-model-fails)`,
  },
  {
    slug: "explore-and-profile-a-dataset",
    title: "Explore and Profile a Dataset in the Data Hub",
    category: "Data Hub",
    difficulty: "Beginner",
    time: "20 min",
    description: "Import a CSV, preview it, profile every column, assign ML roles, add constraints and check for target leakage, all without leaving the browser.",
    content: `## What you will do
Load a small table, read its profile, tell DLWAY what each column means, and set rules that every future version of the data must obey. You will use the bundled Iris sample, but any CSV with a label column works.

## Before you start
- A project open in the Studio (any template will do)
- A CSV file. The Iris sample has five columns: four measurements and a \`species\` label.

## Step 1: Add the data
Open the **Data Hub** and choose **Add data**. Pick **Files**, then choose your CSV. On the file step, look at the parse options: the delimiter, whether the first row is a header and the text encoding. For a normal CSV the defaults are right. Confirm.

The dataset opens on its preview. Nothing has been profiled yet, and nothing has left your machine.

## Step 2: Profile it
Choose **Profile dataset**. When it finishes, scroll through the columns. For each one you get its type, the number of missing values, the exact number of distinct values and a distribution. The **Correlated columns** section lists the strongest relationships. Use the **filter columns** box to find one by name.

Make a note of anything surprising: a numeric column stored as text, a column that is almost entirely empty, or a column with only one value.

## Step 3: Assign roles
Open the dataset's **schema editor**. Each column has an ML role: target, feature, ignore, id, group, timestamp or unresolved. DLWAY has already suggested roles from the names and statistics. Use **Apply every suggested ML role**, then check them. Set \`species\` to **target** and make sure the four measurements are **features**.

Roles describe your intent, so they belong to the dataset and carry over to every new version.

## Step 4: Add constraints
In the schema editor add rules the data must satisfy:
1. A **range** on \`sepal_length\`, for example a minimum of 4 and a maximum of 8.
2. A **not-null** rule on \`species\`.

Each constraint shows how many rows break it. Try tightening the range to 5 to 7 and watch the count of violations change, then put it back.

## Step 5: Check for leakage
With a target set, the schema editor flags any feature that predicts it suspiciously well. For Iris the petal measurements are strong predictors but legitimate. A column derived from the answer after the fact, such as a numeric copy of the label, is exactly what this check exists to catch, so read the warning before you train on a suspicious column.

## Step 6: Look at versions and lineage
Open the **Versions** tab. A new import is v1. Open the **Lineage** tab to see where the dataset came from. You will use both in the next tutorials: [Clean a Dataset with the Transform Window](/tutorials/clean-data-with-the-transform-window) adds a version, and constraints are enforced by pipelines.

## Where to go next
- Reference: [Importing data](/docs/importing-data) and [Profiles, versions and lineage](/docs/profile-versions-lineage)
- Clean the data: [Clean a Dataset with the Transform Window](/tutorials/clean-data-with-the-transform-window)
- Check data automatically: [Validate data in a pipeline](/docs/pipeline-steps)`,
  },
  {
    slug: "clean-data-with-the-transform-window",
    title: "Clean a Dataset with the Transform Window",
    category: "Data Hub",
    difficulty: "Beginner",
    time: "25 min",
    description: "Remove duplicates, filter rows and fix types in the Data Hub's Transform window, read the generated SQL, then save a new dataset version and compare it with the original.",
    content: `## What you will build
A recipe that cleans a table, saved as version 2 of the dataset with version 1 untouched. We use the Titanic passenger table, which has duplicates and missing values to clean (you can use any CSV with a few duplicate rows).

## Before you start
- A dataset in the Data Hub. To load Titanic, choose **Import from URL** and paste a public CSV address, or use a file from your disk.
- The dataset should already be at **v1**.

## Step 1: Open the Transform window
Open the dataset and press **Transform**. The window shows a ribbon along the top, your **Applied steps** on the side, and a preview grid. The button is disabled for datasets that cannot be read by the SQL engine, such as a live database preview; import a snapshot of those first.

## Step 2: Remove duplicates
On the **Home** tab choose **Remove duplicates**. Leave it on all columns and apply. The preview updates and the step appears in Applied steps. Click an earlier step and the grid shows the data as it was at that point.

## Step 3: Drop rows without an age
Still on **Home**, choose **Remove missing**, pick the \`Age\` column and apply. This is a quick way to keep only complete rows. For modelling you would usually impute instead; that is a [PrepFlow](/tutorials/prepflow-prepare-training-data) job.

## Step 4: Filter and retype
Choose **Filter rows** and keep passengers where \`Fare\` is greater than 0. Then use **Data type** to make sure \`Age\` is a number. Every step you add can be edited or switched off later without starting over.

## Step 5: Add a derived column
On the **Add column** tab choose **Custom column**. Name it \`FamilySize\` and enter a formula that adds \`SibSp\`, \`Parch\` and 1. The new column appears at the end of the grid.

## Step 6: Read the code
Open the code drawer. The **SQL** tab shows the steps folded into one query and tells you how many steps folded; the **Python** tab shows the same logic as pandas. Try editing the SQL in the scratchpad and pressing run: it never changes your steps. A simple SELECT can be turned back into steps with **→ steps**.

## Step 7: Save a new version
Press **Save**. The result is saved as a **new dataset version**, with a message that a new dataset version was saved. Open the **Versions** tab: v1 is still there, and v2 records the recipe that produced it. Select both and use the **diff** to see what changed.

## Step 8: Reuse the recipe
Choose **Save as template** and name it. The template is listed under **Templates in this project** and can be applied to another dataset. A [pipeline](/docs/pipeline-steps) can run it with the **Apply Recipe** step.

## What to try next
- Add a parameter to the recipe (a minimum fare) and use it in the filter as \`{{min_fare}}\`.
- Pin v1 for training, then switch to v2 and see how the pin behaves.
- Read the [Transform window reference](/docs/transform-window).`,
  },
  {
    slug: "import-from-kaggle-and-hugging-face",
    title: "Import Datasets from Kaggle and Hugging Face",
    category: "Data Hub",
    difficulty: "Beginner",
    time: "15 min",
    description: "Connect a Kaggle account, attach a dataset from a ZIP, then add a Hugging Face Parquet split both as an import and as a live remote link.",
    content: `## What you will do
Bring one dataset from each hub into your project, and learn when to import and when to link.

## Before you start
- Signed in to DLWAY (Kaggle credentials are stored encrypted on your account)
- A Kaggle account and an API token from your Kaggle settings
- Optional: a Hugging Face token (\`hf_...\`), only needed for private or gated datasets

## Part 1: Kaggle
### Step 1: Connect
In the Data Hub choose **Import from Kaggle**. The first time, choose **Connect your Kaggle account**, paste your token and save. DLWAY tests it and shows **Connected as** with your username.

### Step 2: Find a dataset
Search for \`iris\`, or paste a kaggle.com/datasets address, or type \`uciml/iris\`. Pick the result and read its file list, licence and size before downloading anything.

### Step 3: Attach it
Choose **Attach from Kaggle**. If the download is a ZIP, DLWAY extracts it and names every dataset it will create before you confirm. Confirm, and each file appears as its own dataset with its Kaggle provenance recorded.

## Part 2: Hugging Face
### Step 4: Find a dataset
Choose **Add from Hugging Face**. Search for \`scikit-learn/iris\` and press Enter, or paste a huggingface.co/datasets address. Pick it to see its splits.

### Step 5: Import or link
For a Parquet split you have two choices:
- **Import** streams the file into the project's storage. Use this for data you will transform, or that you need offline.
- **Link (remote)** adds a live reference. Queries read just the byte ranges they need over HTTP, so a very large split costs almost nothing to attach.

Add the split both ways to compare them. Linked datasets keep their Hugging Face provenance, and an up-to-date check compares them with the upstream commit.

### Step 6: Private and gated data
For a private or gated dataset, enter your token when asked. It is sent only to huggingface.co and is never stored in the DLWAY server. Leave **Remember on this device** on if you want it to survive a reload. For a gated dataset, accept its terms on huggingface.co first.

## Check your work
Open each dataset. Profile one and look at its **Versions** tab: new imports start at v1. Open **Lineage** to see the source recorded for each.

## Keep it fresh
A pipeline can follow either source. Add **Refresh from Kaggle** or **Refresh from Hugging Face** to download only when the upstream has a newer version. See [Schedule an Incremental Data Refresh](/tutorials/schedule-an-incremental-refresh).

## Related
[Kaggle and Hugging Face](/docs/kaggle-and-huggingface), [Privacy and storage](/docs/privacy-and-storage).`,
  },
  {
    slug: "connect-a-database",
    title: "Connect a Database and Control Writes",
    category: "Data Hub",
    difficulty: "Intermediate",
    time: "25 min",
    description: "Save a PostgreSQL connection, browse its tables, import one live and as a snapshot, then set a write policy so a pipeline can only change what you allow.",
    content: `## What you will do
Connect a relational database, bring a table into the Data Hub, and decide how strictly pipelines may write back to it. The steps are the same for MySQL, SQL Server and Redshift apart from the connection fields.

## Before you start
- Signed in to DLWAY
- A database you can reach and a user for it. A **read-only user** is best for browsing.
- If the database is on a private network, the DLWAY server must be allowed to reach it; a hosted Studio cannot reach \`localhost\` on your machine.

## Step 1: Open the Connections screen
In the sidebar open the **Data Hub**, then **Database connections**. You will see the connector catalogue.

## Step 2: Create a connection
Choose **PostgreSQL**. Fill in a name, host, port (5432 by default), database, schema (\`public\` by default), user and password. Switch SSL on if your server requires it. Press **Test**. The credentials are encrypted on the server and never shown again.

## Step 3: Browse
Save the connection. The tables, views and collections are discovered and listed. Select a table to preview its first rows. Use **Re-discover tables** if the schema changes.

## Step 4: Import it two ways
1. Import the table as **Live**. The dataset is bound to the connection; its preview is limited and marked as such.
2. Import the same table as a **Snapshot**. A complete copy is stored as a dataset version. Snapshots read in batches and stop at 25,000 rows; a truncated copy says so.

Open the Transform window on each. The live one is refused, because transforms need a full copy; the snapshot works.

## Step 5: Set a write policy
Reading is always allowed; writing is **off** until you turn it on. Open the connection's **Writes** settings and choose a mode:
- **Dry run first** is a good default. A pipeline's write is tried in a transaction and rolled back, and you see exactly what it would add, change and remove.
- **Ask each time** pauses the run for your approval.
- **Type to confirm** makes you type the table name.
- **Auto** writes without asking, only to the tables you list and only up to a row limit. Use it for scheduled runs nobody watches.

Set the mode and, for Auto, the allowed table list and maximum rows. Save.

## Step 6: Use it in a pipeline
In **Pipelines**, add **Refresh from Database** to read only changed rows, then **Upsert Rows**, and finish with **Write to Database**. On the first run with Dry run first, review the preview before applying it. After the run, the connection's write log lists the table, the kind of write, whether it was a dry run, how many rows and who approved it.

## Safety checklist
- Use a database account that can only touch the tables the pipeline writes.
- Prefer Dry run first or Ask each time until a pipeline has behaved correctly many times.
- Treat Auto as a scheduled-job setting, not an everyday one.

## Related
[Database connections](/docs/database-connections), [Pipeline step reference](/docs/pipeline-steps).`,
  },
  {
    slug: "prepflow-prepare-training-data",
    title: "Prepare Training Data with PrepFlow",
    category: "PrepFlow",
    difficulty: "Intermediate",
    time: "30 min",
    description: "Build a visual preparation graph for a messy table: drop useless columns, impute, encode and scale, mark the target, split, preview every step, then materialize the result and generate the equivalent Python.",
    content: `## What you will build
A PrepFlow graph that turns the Titanic passenger table into model-ready numeric data. The same pattern works for any tabular classification task.

## Before you start
- The Titanic CSV loaded in the Data Hub (see [Explore and Profile a Dataset](/tutorials/explore-and-profile-a-dataset) for how to import a CSV)
- About half an hour

## Step 1: Open PrepFlow with your data
In the sidebar open the **Data Hub**, then **PrepFlow**. Attach the dataset from the **Datasets** panel (you can load more from the Data Hub there). A **Source** node appears on the canvas.

## Step 2: Drop columns you will not use
Search the palette for **Keep / Remove Columns** and drag it onto the canvas. Connect the Source to it and remove \`Name\`, \`Ticket\` and \`Cabin\`. Click the node: the live preview shows the table after this step. These columns are free text or mostly empty, so a model cannot use them directly.

## Step 3: Fill missing values
Add **Missing Value Imputation (Statistic)** and fill \`Age\` with its median. Add **Missing Value Imputation (Constant)** for \`Embarked\` if it has gaps. Watch the preview: the missing counts should drop to zero for those columns.

## Step 4: Encode categories
Add **One-Hot Encoding** for \`Sex\` and \`Embarked\`. Each category becomes its own 0/1 column. Alternatives in the palette include **Ordinal / Label Encoding** and **Target / Mean Encoding**; pick one-hot here because the categories are few and unordered.

## Step 5: Scale numbers
Add **Z-Score Standardization** to \`Age\` and \`Fare\`. Scaling puts numeric columns on a comparable range, which helps neural networks train.

## Step 6: Mark the target
Mark \`Survived\` as the **prediction target**. The mark feeds the steps that need a label and becomes the Output node in the [Model Builder](/docs/model-builder).

## Step 7: Split
Add **Dataset Split (Train / Val / Test)**, set the proportions and a seed, and stratify by the target so each partition keeps the same survival rate. The seed makes the split repeatable.

## Step 8: Check each step
Click through the nodes from the Source to the end. Any step with a problem lists it, for example a column that no longer exists. Use undo and redo from the toolbar, or open the **outline** view to see the graph as a list.

## Step 9: Save the result
Press **Save result**. The log shows what ran, then you choose where the result goes: as a **new version of the dataset it was made from** (the first choice when the flow reads one dataset: the earlier versions stay, and you can go back to any of them) or as a new dataset. It is saved as compressed Parquet, ready to train on. If a Jupyter or Kaggle kernel is attached, the button offers to run on it instead.

## Step 10: Read and keep the code
Press **Python** to generate inspectable pandas and scikit-learn code with a requirements file. Read it to confirm it does what you drew. Press **Save** to keep the chain as a preprocessing artifact the Model Builder can use at prediction time.

## A note on leakage
Scalers and imputers learn from data. If you fit them on the whole table before splitting, information from the test rows leaks into training. In a [pipeline](/docs/pipeline-steps), use **Fit preprocessing**, which fits on training rows only and replays on the rest. See [Build Your First Pipeline](/tutorials/build-your-first-pipeline).

## Related
[PrepFlow](/docs/prepflow) and the [transform reference](/docs/prepflow-transforms).`,
  },
  {
    slug: "model-builder-from-template-to-trained-model",
    title: "From Template to Trained Model in the Model Builder",
    category: "Model Builder",
    difficulty: "Beginner",
    time: "30 min",
    description: "Start from a template, read the problems and resources tabs, train in the browser, see what the run kept, then freeze layers and start from your own weights.",
    content: `## What you will do
Build and train a network without writing code, read the builder's feedback, and then reuse the trained model as a starting point.

## Before you start
- A dataset in the Data Hub with a label column (the prepared Titanic data from [Prepare Training Data with PrepFlow](/tutorials/prepflow-prepare-training-data), or Iris)

## Step 1: Pick a dataset and start from a template
Open the **Model Builder**. Choose the dataset in the header. Start from one of the templates (LeNet, a VGG-style stack, a ResNet-style network or an LSTM) for image or sequence data, or add layers one at a time for tabular data: drag **Dense** from the layer rail onto the canvas, or press Ctrl K, type the layer name and press Enter.

## Step 2: Connect and configure
Drag from the port under one layer to the port above the next. Select a layer to open its inspector: size, activation and other settings. The **Output** layer picks its target from your dataset's columns, and choosing one sets the task type and loss that column calls for.

## Step 3: Read the feedback
The status line at the bottom of the canvas counts problems. Open the **Problems** tab: it lists, for example, a layer with no input, or an Input that does not match the dataset's feature columns, and offers a one-click fix where there is one. Open **Resources** to see every layer's output shape, parameters and share of the total.

## Step 4: Check the memory estimate
The builder estimates the memory a run needs, holding parameters three times over while training and adding the activations kept for the backward pass, which grow with the batch size. It compares this with a budget. A browser cannot report GPU memory, so the budget is an assumption you can replace with your real figure in Resources.

## Step 5: Train
Set epochs, batch size, early stopping and checkpoints under **Training**; the builder explains in plain words what the generated code will do. Press **Train**. If memory is tight, you are shown where it goes and offered changes (a narrower hidden layer, a smaller batch). **Apply & train** makes them as one undoable edit; **Train anyway** leaves the model alone. Loss and accuracy are charted epoch by epoch in the dock under the canvas, and **Stop** ends the run.

## Step 6: See what was kept
When the run ends, the top of the **Run** tab says what was kept and where. The model is stored in the project folder when one is open, otherwise in the browser. Three buttons carry it on: **Fine-tune**, **Deploy** and **add to pipeline**.

## Step 7: Try transfer learning
Select a layer and turn **Trainable** off to freeze it (a lock appears on its card). **Freeze everything above here** freezes a layer and everything above it. The parameter count splits into trainable and frozen, and the memory estimate drops. Now delete the final layers, add new ones, and in **Training** set **Start from** to your trained model. Weights are matched to layers by name; layers that are new or whose shape changed start fresh, and the dialog tells you which.

## Step 8: Look at the code
Open the **Code** tab to see the generated TensorFlow.js (or Keras, if you chose an attached kernel). Press **Generate Code** to keep a copy as a project file, then edit it in the [Code Editor](/docs/code-editor). **JSON** exports the graph itself so you can share it.

## Where to go next
- [Fine-Tune a Model You Trained](/tutorials/fine-tune-a-trained-model)
- [Deploy and Publish a Model](/tutorials/deploy-and-export-a-model)
- Reference: [Visual Model Builder](/docs/model-builder)`,
  },
  {
    slug: "build-your-first-pipeline",
    title: "Build Your First Pipeline",
    category: "Pipelines",
    difficulty: "Intermediate",
    time: "40 min",
    description: "Chain read, split, train, evaluate, a quality gate and a package into one repeatable pipeline, publish it, run it with different parameters and compare the runs.",
    content: `## What you will build
A pipeline that retrains a model, evaluates it on held-out rows, approves it only if it clears a threshold, and packages it. You can run it again with other settings and compare the results.

## Before you start
- A labelled dataset in the Data Hub
- A model graph saved in the Model Builder for that dataset (see [From Template to Trained Model](/tutorials/model-builder-from-template-to-trained-model))

## Step 1: Start from a template
Open **Pipelines**. Choose **Templates** and pick **Train, check and package a model**. Choose your dataset and model graph. A draft is created with six steps: Read Dataset, Split, Train Model, Evaluate, Quality Gate and Build Package. Open it.

## Step 2: Understand the graph
Switch between the canvas and the **outline**. Each wire joins an output to a matching input, and the editor will not connect incompatible ports. Click **Train Model** to see its settings in the panel beside the canvas.

## Step 3: Set the gate
Click **Quality Gate**. The default asks for accuracy of at least 0.9. Change the threshold to something your data can reach, for example 0.8. A gate can also compare against a baseline evaluation instead of a fixed number.

## Step 4: Add a parameter
Open **Parameters** and add a number called \`min_accuracy\` with a default of 0.8. Then, in the Quality Gate's settings, use the parameter binding control to take the threshold from \`min_accuracy\`. Parameters change per run without editing the pipeline.

## Step 5: Check before running
The **estimate** panel lists which datasets will be read (version, rows, size) and which steps use TensorFlow.js or run your own code. It never guesses times.

## Step 6: Publish and run
Press **Publish & Run**. Publishing makes an immutable, numbered revision, and the run uses it. Watch the timeline: each step starts and succeeds in turn. If the gate rejects the model, the run ends **gated** and the package is withheld. That is the pipeline working as designed, not a failure.

## Step 7: Read the results
Open the run details. Evaluate shows accuracy and the other metrics; the model and the package it produced can be opened in their own modules. If packaging happened, open **Deployment → Pipeline packages** to download the zip.

## Step 8: Run again and compare
Run again with \`min_accuracy\` set to 0.95. Then select two runs and choose **Compare**. You see each run's parameters, metrics and gate verdict side by side, with the better value of accuracy or loss marked.

## Step 9: Sweep
Open **Sweep** and give \`min_accuracy\` several values. The pipeline runs once per value, one after another (up to 12), and the runs land in the same history.

## Step 10: Safeguards
Open **Revision history** to see published revisions and a diff between them. If you try to switch projects while a run is in progress, the Studio asks first.

## What you learned
Pipelines turn a one-off notebook run into something repeatable: published revisions, parameters, gates and a recorded history.

## Next
- [Schedule an Incremental Data Refresh](/tutorials/schedule-an-incremental-refresh)
- Reference: [Pipeline steps](/docs/pipeline-steps) and [Running pipelines](/docs/pipeline-runs-and-schedules)`,
  },
  {
    slug: "schedule-an-incremental-refresh",
    title: "Schedule an Incremental Data Refresh",
    category: "Pipelines",
    difficulty: "Intermediate",
    time: "35 min",
    description: "Fetch a file on a schedule, merge it into a table by key so repeats never duplicate, validate it, refresh a dashboard, then backfill a past period.",
    content: `## What you will build
A pipeline that keeps a table up to date from a public file, checks the table and refreshes a dashboard. It uses idempotent steps, so running it twice is always safe.

## Before you start
- A public CSV address that changes over time, or any CSV to test with
- A dataset you can use as the dashboard's source (the pipeline will create the table; you can build a chart on it afterwards)
- The Studio must stay open for scheduled runs to happen

## Step 1: Start from the template
Open **Pipelines → Templates** and choose **Keep a table up to date from a source**. It creates three steps: Fetch from URL, Upsert Rows and Validate Data.

## Step 2: Set the source
Click **Fetch from URL** and paste the address. The step only publishes a new version when the downloaded content changed.

## Step 3: Choose the key
Click **Upsert Rows**. Choose the key column(s), the columns that identify a row. A row whose key already exists replaces the old one; a row with a new key is added; everything else stays. Because merging the same rows twice gives the same table, a retried or repeated step cannot duplicate anything, and a run that changes nothing adds no version.

## Step 4: Add rules
Click **Validate Data** and add rules: required columns, a minimum row count, or constraints saved on the dataset in the schema editor. Leave the action on **fail**, so a broken rule stops the run before anything downstream sees the data.

## Step 5: Run it once
Press **Publish & Run**. Open **Tables kept up to date by pipelines** from the library and you should see the new table. Open it in the Data Hub: it is a dataset with a version per change.

## Step 6: Schedule it
Open the **Schedule** section and choose a timed trigger, such as **Every hour** or **Daily** at a time you pick, or a cron expression (the next fire time is previewed). Alternatively choose **When a dataset gets a new version** and pick the dataset to watch. Decide what a missed run should do: catch up once or skip. Runs only happen while the Studio is open in a tab.

## Step 7: Take only what is new
For a source that grows, add **New Rows** before Upsert. It passes on only the rows that arrived since the last successful run. When there is nothing new, the step finishes without output and the steps that depend on it are skipped, which is not a failure.

## Step 8: Refresh the dashboard
Add **Refresh Dashboard** after the validation and choose the dataset the dashboard reads. It checks that the dashboard's fields still exist before applying the new data.

## Step 9: Backfill a period
To fill in history, open **Backfill**, give a first date, a date to stop before and a window length (days, weeks or months). The pipeline runs once per window, oldest first, setting "from" and "to" parameters you can use in a filter. Swap Upsert for **Replace Partitions** keyed on the date column, so re-running a window replaces its rows instead of adding to them.

## Step 10: Keep an eye on it
Open the **Job Centre** to watch runs and retry failures. In **Settings → Data and pipelines** you can change how many runs are kept and how failed steps retry. In **Settings → Notifications** you can ask for a desktop alert when a run ends.

## Related
[Running pipelines](/docs/pipeline-runs-and-schedules), [Jobs and notifications](/docs/jobs-and-notifications).`,
  },
  {
    slug: "build-an-interactive-dashboard",
    title: "Build an Interactive Dashboard",
    category: "Dashboard",
    difficulty: "Beginner",
    time: "30 min",
    description: "Drag fields onto shelves, add a calculated field and a parameter, wire up filters and cross-filtering, and finish with a bookmarked story and a PNG export.",
    content: `## What you will build
A one-page dashboard about a table of your choosing (Titanic works well): a comparison chart, a distribution, a KPI and a slicer, with a parameter and a story.

## Before you start
- A dataset in the Data Hub. The Dashboard reads the active dataset.

## Step 1: Pick the dataset
Open the **Dashboard**. Choose the dataset in the selector. The field list splits the columns into dimensions and measures.

## Step 2: A first chart
Drag a **Column** chart from the palette onto the canvas. Drag \`Pclass\` onto **Columns** and \`Fare\` onto **Rows**. Click the Fare chip and change its aggregation from sum to **average**. You now see average fare by class. Double-click the title to rename it.

## Step 3: Add a second dimension
Drag \`Sex\` onto the **Color** shelf. Each class splits into series with a legend. Try the **Clustered Column** type to compare them side by side.

## Step 4: A distribution
Add a **Histogram** of \`Age\`. In its settings turn on the Gaussian curve overlay and compare it with the bars.

## Step 5: A calculated field
Choose **New calculated field**. Name it \`AgeGroup\` and enter:

\`\`\`
IF [Age] < 13 THEN "Child" ELSEIF [Age] < 60 THEN "Adult" ELSE "Senior" END
\`\`\`

Use it as a dimension in a new chart showing the survival rate (the average of \`Survived\`) by age group. The expression is evaluated for each row, and aggregation happens on the chart.

## Step 6: A KPI
Add a **KPI** or **Card** with the average of \`Survived\`. The result is a fraction between 0 and 1, which is the survival rate; use the number format settings to choose between number and currency and a display unit.

## Step 7: Add a parameter
In the Parameters pane create a **Number range** called \`min_fare\` from 0 to 500. Put \`{min_fare}\` in a chart title, such as \`Passengers paying over {min_fare}\`, and watch the title change as you move the slider. You can also create a **List** parameter whose values are column names and bind it to a shelf field, so one chart can show any of several measures.

## Step 8: Filters, slicers and cross-filtering
Drop \`Embarked\` into the **this page** filter zone and choose a value. Add a **Slicer** for \`Sex\`. Then click a bar in one chart: the others filter to it, and clicking the same bar again clears the filter.

## Step 9: Analytics
In a column chart open **Analytics**. Add a reference line at the average, and try a trend line on a line chart. Add an **annotation** on the highest bar with a short note.

## Step 10: Bookmarks and a story
Set up a filter combination worth showing and save it as a **Bookmark**. Save two or three of those, then create a **Story**: add the bookmarks as steps, write a caption for each and press **Play story**.

## Step 11: Check accessibility, then export
Use **Color Vision Preview** to look at the dashboard as a colour-blind viewer would. Then press **Export PNG** (wait until all charts have finished drawing).

## Step 12: Keep it fresh
Note the data version line under the toolbar. It follows the newest version of the dataset; **pin** a version to freeze the dashboard, or let a [pipeline](/docs/pipeline-steps) refresh it.

## Related
[Building charts and dashboards](/docs/dashboard-charts) and [Calculations, parameters and stories](/docs/dashboard-calculations).`,
  },
  {
    slug: "deploy-and-export-a-model",
    title: "Deploy and Publish a Model",
    category: "Deploy",
    difficulty: "Beginner",
    time: "25 min",
    description: "Turn a trained model into a web page, check it, make it yours, and publish it to a Hugging Face Space or GitHub Pages from your own account, then update it and take it down.",
    content: `## What you will do
Take a model you have trained, turn it into a web page that runs it in the visitor's own browser, check it, make the page yours, and put it on the internet from your own Hugging Face or GitHub account. Nothing is hosted by DLWAY.

## Before you start
- A trained model in the open project. Train one in the [Model Builder](/docs/model-builder), or follow [From Template to Trained Model](/tutorials/model-builder-from-template-to-trained-model).
- A current Chrome or Edge
- To publish: a Hugging Face account (free) or a GitHub account. You can do the rest without either.

## Step 1: Deploy the model
Open **Deployment**. Under **Models you trained**, each model says what it is and whether it is ready, for example "Table → no / yes". Press **Deploy** beside yours. A working page appears in the preview on the right, built from what the model takes and gives. If the list is empty, check that the right project is open.

## Step 2: Try the page
In the preview, enter values (a table model has one box per column, named as in your data) and press **Run**. A classifier shows each class with its probability; a regressor shows a number. Leave a required box blank and press Run: the page asks for a value, it does not quietly use 0. Try a row from your test data whose answer you know.

## Step 3: Look at inputs and outputs
Open **Inputs and outputs**. This is what DLWAY worked out the model takes and gives. Rename a class if the labels are not what you want people to see. Anything it could not find out is listed with one control to answer it.

## Step 4: Make the page yours
Open **App**. Change the **Title** and **Tagline**, pick an accent colour and the shape of the corners, and watch the preview follow. Turn on **Batch scoring from a CSV** if people will score many rows, and turn on **Works offline and can be installed** if the page should keep itself in their browser. Type values in the preview and press **Add the current values** to make an example a visitor can click.

## Step 5: Read the checks
Open **Checks**. Each line says whether the bundle loaded, every output has the right form, and sample inputs give the same answers the Studio gave. It measures the download size and the time for one prediction, and warns about what looks like personal data in the examples and about a model card with no licence. Fix what it names before publishing; a failing check blocks it.

## Step 6: Choose what to build
Open **Targets** and tick what you want: the **Web app** (a folder), a **Single HTML file** that opens from disk, a **Widget** for someone else's page, a **JavaScript module**, or the **Model files** with a model card. If you work in Python, tick a **Streamlit app**, a **Gradio app**, a **REST API** or a **Notebook**: each runs the same model and checks itself against the answers DLWAY got when it starts. They run on ONNX Runtime, with no TensorFlow to install, when the model can be written as ONNX and the file has been shown to give TensorFlow.js's numbers (Step 12); otherwise on Keras, and TensorFlow is a large install.

## Step 7: Download it
Open **Publish** and press **Download web app**. Unzip the folder and host it anywhere that serves files, or open the single file straight from disk. It needs no server; TensorFlow.js is loaded from a CDN when the page opens.

## Step 8: Publish it
Still on **Publish**, choose a place.
- **Hugging Face static Space:** press **Sign in with Hugging Face**, agree in the popup, then **Publish**. DLWAY makes a public Space in your account and shows its address. Or choose **Use a token instead** and paste a token with write access.
- **GitHub Pages:** add a token in **Settings → Source Control** first, then press **Publish** in the GitHub card.
Open the address on your phone. **Share it** below has the link, a QR code and the code to embed the page in another site.

## Step 9: Change it, and go back
Edit the page, or train the model again, and press **Publish new release**: the same address now shows the new version. If you do not like it, find the earlier release under **Releases** and press **Roll back to this**. When a newer model of the same design exists, a banner offers it with its accuracy beside the current one.

## Step 10: Take it down
**Unpublish** deletes the Space or switches Pages off. A site you publish stays up until you do this, and anyone who can open it can also download the model.

## Pretrained models and pipelines
Switch to **A Hugging Face model** on the start screen to run a public model through transformers.js and export a page for it. A pipeline's **Build Package** step makes packages that are listed on the left, each with a download.

## Step 11: Bring in a model made elsewhere
On the start screen, **A model file** takes an ONNX file, a TensorFlow.js model (its model.json with the .bin files beside it) or the zip a Teachable Machine project downloads. The file is read in your browser. What it says becomes what the model takes and gives; what it cannot say (what the columns and classes are called, how pictures were scaled, whether its scores are probabilities) you answer under **Inputs and outputs**. From there it is any other deployment: a page, the Python apps (an ONNX file runs on ONNX Runtime and needs no TensorFlow), checks, a place to publish.

## Step 12: Make it smaller, or run it on ONNX
At the top of **Targets**, **How the model runs** says what runs the model in the browser and in Python and how its weights are stored. Weights can be kept as 16-bit floats (half the size) or 8-bit integers (a quarter), with the size saved and how far the answers move shown first. The page can run on ONNX Runtime Web instead of TensorFlow.js once DLWAY has shown that the ONNX file gives TensorFlow.js's numbers; the Python apps use ONNX Runtime by default when it does, and then install no TensorFlow.

## Step 13: Keep it up to date from a pipeline
In **Pipelines**, **Templates**, choose **Retrain a model and keep a live page up to date**: it trains, evaluates, passes a quality gate and publishes the deployment you pick. Paste a Hugging Face token in **Publish** so a scheduled run can publish with no one there.

## Related
[Deploying and publishing models](/docs/deployment-packages) and [Deployment](/docs/deployment).`,
  },
  {
    slug: "fine-tune-a-trained-model",
    title: "Fine-Tune a Model You Trained",
    category: "Fine-Tune",
    difficulty: "Intermediate",
    time: "25 min",
    description: "Continue training a model you built on new data, watch validation live, see whether the tuned model beats the base, and generate a LoRA script for a Hugging Face model.",
    content: `## What you will do
Fine-tune a model in the browser and judge whether the result is better than what you started with. Then you will generate a LoRA script for a Hugging Face model, for when you want a bigger base model than a browser can train.

## Before you start
- A model trained in the Model Builder or by a pipeline
- A dataset with the same feature columns and target classes as the model was trained on

## Part 1: Tune your own model
### Step 1: Open Fine-Tune and choose a model
Open **Fine-Tune**. The **My trained models** tab lists the models in the project. Every model a training run produces is kept automatically, so there is nothing to export first. Select yours.

### Step 2: Choose the data
Pick the **Dataset** to tune on from your Data Hub and the **Column to predict** (some models do not record what they predict). A table too large to hold in memory is read when you choose it, up to 200,000 rows; for more, take a sample in PrepFlow or a pipeline first.

### Step 3: Settings
Open the settings. **Epochs (at most)**, **Batch size** and **Learning rate** are set gently by default, since fine-tuning wants a lower rate than training from scratch. **Layers to train** is 0 to train every layer, or N to train only the last N and freeze the rest. **Stop after** is how many epochs without validation improvement end the run (0 never stops early). Give the tuned model a name, and save a combination you like as a **recipe** to start from next time. DLWAY holds out validation rows for you: an even share of every class, or the table's own train/val column if it has one.

### Step 4: Run and watch
Start the run. The live view shows every epoch. DLWAY stops when validation loss stops improving and keeps the best epoch rather than the last one. The model you started from is never changed; the result is a new model.

### Step 5: Did it help?
When the run finishes, the tuned model is compared with the base model on the same validation rows: loss, accuracy and a confusion matrix over the classes. If the tuned model is no better, change the settings and run again. Runs are listed in the **Fine-tunes** rail with a state of running, finished, stopped or failed.

### Step 6: Use it
From the same screen, open the tuned model in [Deployment](/docs/deployment), or tune it again. To keep working on the design, choose **Tune it as a graph**: the Model Builder opens the model with its weights set as the starting point.

## Part 2: A Hugging Face model
### Step 7: Find a model
Switch to the **Hugging Face Hub** tab and search for a model. Search works without signing in. Choose the task, such as text classification.

### Step 8: Generate the script
Choose the **Text column**, the **Label column** and the LoRA **rank (r)**, **alpha** and **dropout**, plus epochs, batch size and learning rate. DLWAY writes a LoRA fine-tuning script with its requirements and your dataset, as a script or a notebook for Colab. The script adapts the attention layers of the model's own architecture, pads each batch to its longest text and reports accuracy and macro-F1 every epoch. DLWAY does not run it, and no model comes back to the project; run it somewhere with a GPU and bring the results back yourself.

### Step 9: Look at it as a graph
Choose **Open as a graph**. The Model Builder draws the same fine-tune as blocks: a pretrained model, an adapter and a task head. Editing a block changes the script.

## Pipelines
The same engine runs the **Fine-tune Model** step of a [pipeline](/docs/pipeline-steps), so the same model and data give the same result from either.

## Related
[Fine-Tuning](/docs/fine-tuning) and [Visual Model Builder](/docs/model-builder).`,
  },
  {
    slug: "work-with-the-copilot-agent",
    title: "Work with the AI Copilot Agent",
    category: "AI Copilot",
    difficulty: "Beginner",
    time: "20 min",
    description: "Connect a provider, ask questions in chat, hand a task to the agent, control what it may do, add project memory and a safety hook, and undo a turn you do not like.",
    content: `## What you will do
Set up the Copilot, learn the difference between chat and agent mode, and put guardrails around the agent.

## Before you start
- An API key for a supported provider (Anthropic, OpenAI, Google Gemini, DeepSeek, or a compatible service)
- A project with a Python file or two

## Step 1: Connect a provider
Open **Settings → AI Copilot → Provider and model**. Pick the provider, choose the model and paste your key. Use **Test connection**. The key stays in your browser.

## Step 2: Set spending limits
Under **Spending limits** set a small daily and monthly budget while you are learning. The footer in the Copilot shows the running cost, and \`/cost\` gives a breakdown.

## Step 3: Ask in chat
Open the Explorer and choose **AI Copilot** (or press Ctrl+Shift+A). In **Chat**, open a file and ask a question about it. Chat answers in context, and nothing is changed.

## Step 4: Give the agent a task
Switch to **Agent**. Try: "Read main.py and add a function that loads the CSV from the Data Hub and prints the column names." Each tool call shows as a card. Reads happen automatically; the first edit or the first Python run asks for your approval, with a diff for edits. Allow it once.

## Step 5: Choose a permission mode
Under **Settings → AI Copilot → Agent mode** pick how far the agent acts alone: ask before every change, auto-approve edits and ask before running code, or approve everything. Keep the first until you trust a workflow. A denied call is reported to the agent, which adapts.

## Step 6: Plan first
For a bigger job say "Plan this before changing anything". In plan mode only read-only tools are available, and the agent presents its plan for your approval. Watch the todo list as it works.

## Step 7: Add project memory
Run \`/init\` to generate a \`DLWAY.md\`, then edit it to describe your conventions, for example "use pandas, not polars; keep functions under 40 lines". It is read at the start of every conversation.

## Step 8: Add a hook
Add a hooks section to \`DLWAY.md\`:

\`\`\`
## Hooks

### After write_file
- Check types

### Before run_python
- Block if the input contains \`os.remove\`
\`\`\`

Ask the agent to write a file, then to delete something with Python, and see the hook react.

## Step 9: Undo
If a turn went the wrong way, type \`/undo\` to revert that turn's changes. Each file's original content is captured before the first edit of the turn.

## Step 10: Make it yours
Create \`.dlway/commands/explain-data.md\` with a one-line description and a body using \`$ARGUMENTS\`, and it becomes the slash command \`/explain-data\`. Put a Markdown file in \`.dlway/agents/\` with a name, tools and a system prompt to create a specialist subagent.

## Pipelines and the agent
The agent can list your pipelines, inspect their runs and save a **draft** pipeline; saving a draft asks like any edit, and it never publishes or runs. Running a pipeline always asks first.

## Related
[AI Copilot reference](/docs/copilot-agent), [AI Copilot](/docs/ai-copilot).`,
  },
  {
    slug: "research-paper-to-experiment",
    title: "Turn a Paper into a Running Experiment",
    category: "Research",
    difficulty: "Intermediate",
    time: "35 min",
    description: "Load the original Research tutorial with no AI connection, review its evidence, change a setting, generate code, run a smoke check and a full run, and read the Dashboard figures.",
    content: `## What you will do
Walk the whole Research workflow on an original, public-domain tutorial specification, so you need no AI key and no real paper. The same stages apply when you start from your own PDFs.

## Before you start
- A project open in the Studio
- A modern Chrome or Edge

## Step 1: Load the tutorial
Open **Research**. Choose **Load original tutorial** (also under **Import**). A complete specification is imported, and no AI connection is used. The header shows the session and its revision.

## Step 2: Read the stage rail
The stage rail shows Sources, Review, Configuration, Generate and run, and Results, each with a status line. Only a completed check or run earns a success mark. Experiment and target selectors in the rail apply to every stage.

## Step 3: Check the evidence
Open **Review**. For each experiment you see its operations and inferred shapes. Click any **Evidence** link: a reader opens beside the stage showing the cited quote and the line of extracted text it came from. Note anything marked "Not stated in the sources" and read the assumptions the specification makes.

## Step 4: Change a setting
Open **Configuration**. Filter by name, then open one setting's **audit** to see its rule, where its value came from and the code that consumes it. Change the number of epochs, then press **Apply configuration and regenerate**. That creates a new specification revision. **Discard changes** would drop the draft instead.

## Step 5: Generate
Open **Generate and run** and generate the project. Open the code to see the files: \`train.mjs\` or \`train.py\`, the configuration, and a \`REPRODUCTION.md\` listing deviations. The Model Builder shows the pinned architecture, which Research code controls.

## Step 6: Smoke check
Run the **smoke** check. It uses synthetic data to prove the code trains, evaluates, saves a checkpoint and reloads it. The result is labelled as a smoke result everywhere. The reproduction ladder keeps "generated", "smoke-checked" and "fully run" separate.

## Step 7: Full run
For a full run, bind complete data: the sample set includes a 120-row CSV and JSON dataset. Bind the feature order, labels, class order and split protocol, and run. Watch the measured history draw as epochs arrive.

## Step 8: Results and figures
Open **Results**. A run shows its metrics, training history, confusion counts, the figure intents it could and could not fill, and its frozen configuration and hashes. Open the **Dashboard**: automatic figures such as a learning curve and a confusion matrix are ordinary editable widgets with the run's provenance. Edit a title or palette; your edits survive regeneration.

## Step 9: Export
Export a Research ZIP to move the code, configuration, revisions, runs and figures to another machine. Importing it needs no AI connection.

## Using your own paper
1. Create a **New research** session and drop in a PDF or an arXiv identifier.
2. Set the AI provider in Settings and read the request and token budget shown on the Sources stage.
3. Mark one primary document, then **Analyze sources**.
4. Settle any conflicts under **Decisions** in Review and continue as above.

## Limits to remember
A passing smoke or full run on a fixture proves the template works, not that a paper's reported accuracy was reproduced. Only supported families are generated: tabular MLPs, small CNNs, residual classifiers and a logistic-regression baseline.

## Related
[Research Guide](/docs/research-guide) and [Research](/docs/research).`,
  },
  {
    slug: "run-python-on-a-remote-kernel",
    title: "Run Python and Training on a Remote Kernel",
    category: "Compute",
    difficulty: "Intermediate",
    time: "20 min",
    description: "Attach a Kaggle notebook or Jupyter server, run PrepFlow and Model Builder as native Python, sync project files, and detach cleanly.",
    content: `## What you will do
Move heavy Python work off your browser onto a kernel you control, and see exactly what is sent. Nothing is attached unless you do it; the browser runtime remains the default.

## Before you start
- Signed in to DLWAY
- A Kaggle notebook session, or a Jupyter server with token authentication
- An understanding that the kernel can run arbitrary code with its account's permissions. Connect only trusted servers.

## Step 1: Start the kernel
**Kaggle:** start a notebook, keep the session running, open **Run → Kaggle Jupyter Server** and copy the **VS Code Compatible URL**. **Jupyter:** note the server URL including its token. Treat either as a password.

## Step 2: Attach it
Open **Settings → Compute** and paste the URL. For a public HTTPS server, DLWAY connects through its authenticated relay, which refuses private addresses. For a local server, your browser connects directly, so the server must allow the DLWAY origin. When it works, Python in the Studio says it is running on Jupyter.

## Step 3: Run a Python file
In the Code Editor open a \`.py\` file and run it. The output streams to the terminal. Install a package with pip in the terminal: it installs on the kernel. All routed surfaces (the editor, the terminal, Copilot's Python tool and pipeline code steps) share one kernel, one namespace and one working directory.

## Step 4: Turn on project sync
With **Sync project files** on, a run first uploads changed text files to \`.dlway/<project-name>\` on the server and changes the kernel's working directory there. A run fails before starting if more than 300 files or 4 MB of text changed. Edit a file, run again and note that only the change is sent.

## Step 5: Run PrepFlow natively
Open a PrepFlow graph and choose **Run on Jupyter** instead of Save result. The graph is turned into pandas and scikit-learn code, run on the kernel and returned to your normal previews. Open \`generated/prepflow.py\` and \`requirements-remote.txt\` in the editor to see what ran. Steps that read browser-only image media will refuse with a list of what cannot run remotely.

## Step 6: Train natively
In the Model Builder choose the Jupyter target and press **Train**. The same graph that would make TensorFlow.js code makes native Python, saved as \`generated_model.py\`. Imports are checked and only missing packages are installed.

## Step 7: Pull a file back
Use **Save to project** and enter the exact path from the Jupyter root, for example \`.dlway/<project-name>/results.txt\`. One text file up to 4 MB is copied into your project, overwriting a project file at that path without asking.

## Step 8: Stop, restart, detach
- **Stop** interrupts the shared kernel. The kernel handles one request at a time, so other requests are told it is busy.
- **Restart kernel** clears Python memory and the sync cache but not remote files or installed packages.
- **Switch to your own compute** detaches DLWAY. It does not shut down the kernel, and a Kaggle session keeps using quota until you stop it there.

## Know the limits
Runs stream for up to 120 seconds (290 through the relay), the kernel runs one request at a time, \`input()\` is disabled, and only streams, text and PNG images are shown. For long training, use the provider's own jobs and checkpoints.

## Related
[Remote compute](/docs/remote-compute) and [Troubleshooting](/docs/troubleshooting).`,
  },
  {
    slug: "organise-an-image-folder-dataset",
    title: "Organise an Image and Annotation Folder",
    category: "Data Hub",
    difficulty: "Intermediate",
    time: "30 min",
    description: "Load a folder of images and YOLO or COCO labels as one dataset, confirm the layout, link images to labels, create splits that keep pairs together and export a manifest and loader code.",
    content: `## What you will do
Turn a folder of images with labels into one dataset with roles, links and train/validation/test splits, ready for training code. A small public example is the COCO8 sample from Ultralytics; any folder with a similar layout works.

## Before you start
- A folder with images and either YOLO label files (\`labels/x.txt\` for \`images/x.jpg\`) or a COCO annotation JSON
- A Chromium browser to pick a folder easily

## Step 1: Load the folder
In the Data Hub choose **Add folder** (or drop the folder). The wizard reads the paths, and the stepper shows the layout it detected, for example "YOLO detected" with a confidence. A folder with a recognised layout takes you to the **Structure** step.

## Step 2: Confirm the layout
Open the **Structure Manager**. The header shows the detected layout. For COCO the path-only confidence is deliberately modest, so press **Verify** on the Roles tab to read the annotation file and confirm. If nothing is detected, you will see that no known layout was recognised, and you can set up roles by hand.

## Step 3: Roles
On the **Roles** tab, check the glob rules that tag files: images, labels and annotation files. Unmapped files are marked, so nothing is silently ignored. Edit a rule, for example \`images/**/*.jpg\`, and see the file counts change.

## Step 4: Links
On **Links**, DLWAY pairs each image with its label (or its annotations in COCO) and reports how many pairs matched. Image dimensions are read so they can be used as columns. Fix any unmatched files by correcting a rule or a name.

## Step 5: Manifest
The **Manifest** tab is a table with one row per file. Add a column from the path with a regular expression, such as \`scene_(\\d+)/\` into a \`scene\` column. Export the manifest as CSV, JSONL or Parquet.

## Step 6: Splits
On **Splits** choose a strategy:
- **Folder rule:** a path pattern such as \`train/**\` assigns files to a split. This keeps image and label pairs together.
- **Random:** percentages with a seed. Group by a regex so related files, like all frames of one scene, stay in one split.
- **Stratified:** keeps class proportions, using labels read from the annotations.

Remember that a random split treats each file as a sample; with separate image and label files, prefer a folder rule or a grouping regex.

## Step 7: Version history
Create a new empty folder inline and drag a file into it. Open **Versions**: each structural change is a new version of the dataset.

## Step 8: Loader code
Preview the loader code for **pandas**, **PyTorch**, **tf.data** or **Hugging Face**, generated from your roles and splits. Copy it into a script. The Studio shows the code but does not run it.

## Related
[Folders and structure](/docs/folders-and-structure) and [Importing data](/docs/importing-data).`,
  },
  {
    slug: "model-relationships-between-datasets",
    title: "Model Relationships Between Datasets",
    category: "Data Hub",
    difficulty: "Intermediate",
    time: "20 min",
    description: "Draw relationships between datasets, validate them for orphan rows, define a measure, and export the model as SQL DDL, Pandera or Pydantic.",
    content: `## What you will do
Describe how several tables join, check that the keys really behave, define a reusable measure and export the model so other code can use it.

## Before you start
- Two or more datasets in the Data Hub that share a key. For example, an orders table and a customers table, or two tables each with an \`Id\` column.

## Step 1: Open the model
In the Data Hub choose **Model relationships across your datasets**. Add the datasets you want to the canvas. Each appears as a table node listing its columns.

## Step 2: Draw a relationship
Drag from a field on one table to a field on another. A line appears. Click the line to inspect it and choose its **cardinality**: one-to-one, one-to-many or many-to-many. You can also let DLWAY suggest relationships by name and value. Suggestions are dashed and labelled suggested until you accept them.

## Step 3: Validate
Validate the relationship. DLWAY checks referential integrity in both directions: how many rows on each side have no partner (orphans), and whether a key that should be unique is. A clean one-to-one relationship reports zero orphans each way. If you find orphans, trace them with the [Transform window](/docs/transform-window), fix the source, and validate again.

## Step 4: Add a measure
Choose **New measure**. Name it, then enter a formula over the modelled tables, for example \`SUM(orders.amount)\`. The editor tells you if the formula does not make sense for your tables. Preview the measure: it is computed against the live tables, so you see a real number. Save it; measures persist with the model.

## Step 5: Export
Choose **Export model** and pick a format:
- **JSON** for the model itself
- **SQL DDL** for creating the tables, keys and foreign keys in a database
- **Pandera** for validating DataFrames
- **Pydantic** for typed records

Open each export and compare how the same relationship is expressed.

## Step 6: Use it
Run the joins in the [Transform window](/docs/transform-window) or a [pipeline](/docs/pipeline-steps), and keep the model as the written record of how your data fits together.

## Related
[The Data Model](/docs/data-model).`,
  },
  {
    slug: "train-on-your-gpu-with-scale-to-gpu",
    title: "Train a Model on Your GPU with Scale to GPU",
    category: "Model Builder",
    difficulty: "Intermediate",
    time: "25 min",
    description: "Draw a small network, check it is portable, write it to the project folder, train it with PyTorch on this computer's GPU and bring the run back into the Studio.",
    content: `## What you will do
Build a small classifier in the browser, hand the same design to PyTorch, and read the finished run back into the Model Builder's Runs tab next to your browser run.

## Before you start
- A Chromium browser (Chrome or Edge), so the Studio can write to your project folder
- A project with a folder on disk, and a dataset with a label column in the Data Hub (the Iris sample is enough)
- For the GPU, DLWAY Desktop, or Python 3.10 to 3.13 with PyTorch if you want to run the commands yourself

## Step 1: Draw and train in the browser
Open the **Model Builder**, load a small template or draw Input, Dense, Dense and an Output head, and bind your dataset. Train for a few epochs. This is the run you will compare against.

## Step 2: Check the badge
Look at the pill beside the design menu. **Portable** means every layer can be carried to PyTorch. If it says **Browser only**, open it: each blocker names its layer and has a **Select** button. Replace or remove those layers.

## Step 3: Set the seed
Open **Training** and set a **Seed**. It decides which rows are held out for validation and is the seed of the exported run.

## Step 4: Scale to GPU
Choose **Scale to GPU**. Pick the project folder when asked and press **Write and open Desktop**. Watch the files go in: \`dlway.json\`, the design (\`graph.json\`, \`ir.json\`, \`pytorch/model.py\`), the dataset as Parquet, the runner and a pending run.

If **DLWAY Desktop didn't open**, copy the three commands from the dialog into a terminal opened in the project folder. The last one trains with \`--device cuda\`.

## Step 5: Come back
When the run finishes, open the **Runs** tab and press **Check for new runs**. The run appears with a badge for where it ran. Open it, then try **Compare** with your browser run, **Explain**, or **Deploy**.

## Related
[Portable Projects and Scale to GPU](/docs/portable-projects), [Visual Model Builder](/docs/model-builder).`,
  },
  {
    slug: "find-what-a-layer-is-doing",
    title: "Find Out Why a Network Is Not Learning",
    category: "Model Builder",
    difficulty: "Intermediate",
    time: "20 min",
    description: "Turn on X-ray, train a deliberately badly set network, read what each layer is doing, apply a fix and compare the two runs on the same rows.",
    content: `## What you will do
Train a network that learns badly on purpose, let X-ray say why at the layer, apply its fix and check that it helped.

## Before you start
- A project with a labelled table in the Data Hub (the Iris sample is enough)

## Step 1: Build something that will struggle
In the **Model Builder**, draw Input, three Dense layers of 64 units with **sigmoid** activation, a Dense softmax layer for the classes and an Output on your label column.

## Step 2: Turn on X-ray
Open **Training**, set about 8 epochs, and switch on **X-ray**. For a short run it also probes within the first epoch.

## Step 3: Train and read
Press **Train**. In the Run tab, **Findings** names what is wrong as it appears: with stacked sigmoids you will usually see gradients that fade towards the input, and saturated outputs named as the cause. Press **X-ray** on the canvas to see the gradient size of each layer, and select a layer to see its activations over the probes.

## Step 4: Apply and compare
On the finding, press **and compare** next to **Use ReLU**. DLWAY trains a copy with the change on the same data and seed, then shows whether the difference is more than chance on the same held-out rows.

## Step 5: Keep the evidence
Open the **Runs** tab: both runs keep their X-ray. Press **Show findings** on the first one to see why it struggled.

## Related
[Reading the X-ray](/docs/reading-the-x-ray), [Comparing Runs Honestly](/docs/comparing-runs-honestly).`,
  },
];
