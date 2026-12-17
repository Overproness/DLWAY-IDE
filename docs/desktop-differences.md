DLWAY Desktop is the DLWAY Studio from dlway.org inside a code editor, running on your own computer. The modules work the way the website's guides describe; this page lists what is different.

## A project is a folder
- Open a folder, or make one with **File → New Project…**. The Studio's datasets, models, runs and records are kept inside it, in `.dlway/`, so copying or moving the folder takes the whole project with it.
- A folder DLWAY did not make, or one copied from someone else, opens in restricted mode: its Python, scripts and pipeline schedules do not run until you choose **Trust Folder**.
- Unsaved editor text is kept while you work. If DLWAY closes unexpectedly, the next start offers to bring it back.

## Python runs on this computer
- Each project can have its own Python environment. DLWAY can make one in the project folder with the packages it needs, and it never installs packages into a Python you set up yourself without asking.
- In the Studio, Python code runs on **This computer**, in the project's environment, instead of in the browser.
- `.py` files have Run and Debug buttons (Ctrl+F5 and F5), Shift+Enter sends the selection to a Python terminal, and notebooks (`.ipynb`) open in DLWAY's own notebook editor.

## Training on your GPU
- Model Builder can train with PyTorch on this computer, on an NVIDIA GPU when there is one (Settings → DLWAY Studio → Hardware Acceleration), as well as with TensorFlow.js in the window.
- DLWAY's terminals have a `dlway` command: `dlway train <project folder> --device cuda:0` trains the project's design without opening the Studio, and `dlway runs <project folder>` lists its runs.

## Data
- Tables are queried by DuckDB running natively instead of in the browser, and large files are read from disk instead of being loaded into the page.
- Parquet, Arrow and large CSV files open as tables in the editor; images, PDFs and model files have viewers. **Open in Data Hub** imports a file into the project.
- Spreadsheets (.xlsx, .xlsm, .xlsb, .xls), SQLite databases, Arrow files and NumPy arrays larger than the website can read (16 MB or 200,000 rows) are imported whole, and OpenDocument spreadsheets (.ods) can be imported. Large Parquet files are profiled and opened in PrepFlow whole, not only their first 100,000 rows.
- PrepFlow's Text Tokens, Detect Language, Extract Keywords (word pairs and word–class terms) and Text Similarity work out a column of 20,000 texts or more (Text Similarity 500) in parallel on this computer, with the same results as the website; over a million reviews Text Tokens takes 6 s here and 8 s on the website. Text in Chinese, Japanese, Thai, Lao, Khmer or Burmese and text with a lone surrogate are cut by the page, for just those texts. Tag Text, Score Sentiment, RAKE keywords and the Topic Model run in the page (it is faster there than with the texts sent across). Median blur and bilateral blur on pictures of 500,000 pixels or more (a 3000 × 2000 photo: 0.75 s instead of 2.6 s) are also worked out natively, with the same pixels.
- A text step over a very large column the page could not hold stops with a sentence ("This step needs about 1.2 GB more than the page has left. Run it on a sample, or on fewer rows.") instead of ending the window; where Rust works the step out, the page does not hold it.

## Pipelines
- A published pipeline whose steps only read datasets (or the file that arrived in a watched folder), apply recipes that SQL can do, and save files also runs without the Studio: `dlway run-pipeline <project folder> <pipeline name>` in a terminal (`--file <path>` for one that reads the file that arrived), on its schedule, and when a file turns up in its watched folder, while no Studio module is open (with the project folder open and trusted in DLWAY). A file saved by such a run is named for the file that arrived (`orders.csv`), where the Studio names it for the dataset's version (`orders-v2.csv`). The Studio does not start a pipeline that is running this way; it says so. `dlway pipelines <project folder>` lists which pipelines can, and why the others cannot.
- Such runs show in the Jobs panel and can be stopped there. They save the same files, but make no new dataset version or run record, and a recipe's result is saved without the version number in its name. When the Studio opens, its schedule carries on from the last run made without it.

## AI
- AI is optional. A model on this computer (Ollama) or a cloud model with your own key serves both the IDE's agent and the Studio's AI features. The agent uses its tools (the IDE's and the Studio's) with Ollama, OpenAI, Gemini and Anthropic models; a provider with no saved key says so before it is asked anything.
- Keys are kept in the system keychain, never in the app's page storage.
- **Settings → AI access** has two switches, AI on this computer and cloud AI, which you can change at any time. With both off, DLWAY does not look for, start or use any model: no Ollama request is made, nothing is picked for you, and inline completion stays quiet. Sending a message while the AI it needs is off opens the same switches. The first-run setup's choice sets them.
- On a business installation, IT turns cloud AI off for everyone on that computer by setting `"offline_only": true` in `enterprise_policy.json` in DLWAY's configuration folder (`~/.config/com.dlway.desktop` on Linux, `%APPDATA%\com.dlway.desktop` on Windows, `~/Library/Application Support/com.dlway.desktop` on macOS). Cloud AI then shows as managed and cannot be turned on, and every model request is checked against it.

## The window
- **Settings → Appearance → Interface Size** makes everything larger or smaller, from 80% to 175%: text, icons, spacing, the editor and the modules together. **Ctrl+=**, **Ctrl+-** and **Ctrl+0** do the same. The web Studio follows the browser's own zoom instead.
- The activity bar on the left opens when the pointer rests on it, naming every view and module with its shortcut, like the web Studio's sidebar.

## Not in DLWAY Desktop yet
- Accounts, sharing, cloud projects and working together on a project: the desktop app works offline with one local user.
- Signing in to Hugging Face.
- Databases other than PostgreSQL, Redshift, MySQL, MariaDB and SQLite files (MongoDB, SQL Server, Snowflake, BigQuery,
  REST and vector stores), writing to a database, session SQL and named query parameters.
- Features that are not available say so ("not available in DLWAY Desktop yet") instead of failing.
