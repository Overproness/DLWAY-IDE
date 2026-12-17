// The Explorer's file model. A project is a flat map of path → text plus a tree of those paths for
// the Files panel; a tree item's `name` is its full path ("src/model.js") and the panel shows the
// last segment. Everything here is pure, so the editor, its panels and the tests share it.

export interface FileItem {
  name: string;
  type: "file" | "folder";
  children?: FileItem[];
  language?: string;
  /** A short label shown after the name for a file the editor does not load ("binary · 54 MB"); see lib/studio/folderScan.ts. */
  note?: string;
}

export type FileContentsMap = Record<string, string>;

export function baseName(path: string): string {
  return path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
}

/** The folder a path sits in, "" at the root. */
export function parentPath(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

export function extensionOf(path: string): string {
  const name = baseName(path);
  return name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  jsx: "javascript",
  tsx: "typescript",
  json: "json",
  md: "markdown",
  html: "html",
  css: "css",
  scss: "css",
  txt: "text",
  csv: "csv",
  py: "python",
  ipynb: "json",
  yaml: "yaml",
  yml: "yaml",
  sh: "shell",
  bash: "shell",
  env: "text",
  gitignore: "text",
};

/** The tree's language id for a file name — what picks its badge. */
export function guessLanguage(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  return LANGUAGE_BY_EXTENSION[ext] || "text";
}

const DISPLAY_LANGUAGE: Record<string, string> = {
  py: "Python",
  ipynb: "Jupyter Notebook",
  json: "JSON",
  csv: "CSV",
  txt: "Plain Text",
  md: "Markdown",
  js: "JavaScript",
  ts: "TypeScript",
  jsx: "JavaScript",
  tsx: "TypeScript",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  sh: "Shell",
  yaml: "YAML",
  yml: "YAML",
};

/** The language as people name it: "JavaScript", "Python", "Plain Text". */
export function displayLanguage(path: string): string {
  return DISPLAY_LANGUAGE[extensionOf(path)] || "Plain Text";
}

const MONACO_LANGUAGE: Record<string, string> = {
  py: "python",
  json: "json",
  ipynb: "json",
  csv: "plaintext",
  txt: "plaintext",
  md: "markdown",
  js: "javascript",
  ts: "typescript",
  jsx: "javascript",
  tsx: "typescript",
  html: "html",
  css: "css",
  scss: "scss",
  sh: "shell",
  yaml: "yaml",
  yml: "yaml",
};

export function monacoLanguage(path: string): string {
  return MONACO_LANGUAGE[extensionOf(path)] || "plaintext";
}

// ─── What runs a file ───────────────────────────────────────────────────────

export type RunnerKind = "tfjs" | "js" | "python" | "notebook" | null;

/** Which runtime Run hands a file to. JavaScript goes to TF.js when it (or a file it requires) uses
 *  TensorFlow.js — `needsTF` says so — and to the plain sandbox otherwise. */
export function runnerFor(path: string, needsTF: boolean): RunnerKind {
  const ext = extensionOf(path);
  if (["js", "jsx", "ts", "tsx"].includes(ext)) return needsTF ? "tfjs" : "js";
  if (ext === "py") return "python";
  if (ext === "ipynb") return "notebook";
  return null;
}

// ─── Tree ───────────────────────────────────────────────────────────────────

/** Every file in the tree, depth first. Folders are left out. */
export function flattenFileTree(items: FileItem[]): FileItem[] {
  const result: FileItem[] = [];
  for (const item of items) {
    if (item.type === "file") result.push(item);
    if (item.children) result.push(...flattenFileTree(item.children));
  }
  return result;
}

/** Every folder path in the tree. */
export function folderPaths(items: FileItem[]): string[] {
  const result: string[] = [];
  for (const item of items) {
    if (item.type === "folder") {
      result.push(item.name);
      if (item.children) result.push(...folderPaths(item.children));
    }
  }
  return result;
}

export function buildLanguageMap(items: FileItem[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of flattenFileTree(items)) map[item.name] = item.language || "text";
  return map;
}

export function findItem(items: FileItem[], path: string): FileItem | null {
  for (const item of items) {
    if (item.name === path) return item;
    if (item.children) {
      const found = findItem(item.children, path);
      if (found) return found;
    }
  }
  return null;
}

/** Inserts a file path (e.g. "src/utils/io.js") into the tree, creating its folders on the way.
 *  A path already in the tree leaves it as it is. */
export function addPathToTree(items: FileItem[], path: string): FileItem[] {
  if (flattenFileTree(items).some((f) => f.name === path)) return items;
  const parts = path.split("/");

  function insert(nodes: FileItem[], depth: number): FileItem[] {
    const prefix = parts.slice(0, depth + 1).join("/");
    if (depth === parts.length - 1) {
      return [...nodes, { name: path, type: "file", language: guessLanguage(parts[depth]) }];
    }
    const index = nodes.findIndex((n) => n.type === "folder" && n.name === prefix);
    if (index >= 0) {
      const folder = nodes[index];
      const updated = { ...folder, children: insert(folder.children || [], depth + 1) };
      return nodes.map((n, i) => (i === index ? updated : n));
    }
    return [...nodes, { name: prefix, type: "folder", children: insert([], depth + 1) }];
  }

  return insert(items, 0);
}

/** Puts a new item into a folder (or at the root when `parent` is null). */
export function insertIntoFolder(items: FileItem[], parent: string | null, item: FileItem): FileItem[] {
  if (!parent) return [...items, item];
  return items.map((node) => {
    if (node.name === parent && node.type === "folder") return { ...node, children: [...(node.children || []), item] };
    if (node.children) return { ...node, children: insertIntoFolder(node.children, parent, item) };
    return node;
  });
}

/** The tree with a label set on one file ("binary · 54 MB"). */
export function setTreeNote(items: FileItem[], path: string, note: string): FileItem[] {
  return items.map((item) => (item.name === path ? { ...item, note } : item.children ? { ...item, children: setTreeNote(item.children, path, note) } : item));
}

export function removePathFromTree(items: FileItem[], path: string): FileItem[] {
  return items.flatMap((item) => {
    if (item.name === path) return [];
    if (item.children) return [{ ...item, children: removePathFromTree(item.children, path) }];
    return [item];
  });
}

export function renamePathInTree(items: FileItem[], oldPath: string, newPath: string): FileItem[] {
  const prefix = `${oldPath}/`;
  return items.map((item) => {
    const renamed = item.name === oldPath ? newPath : item.name.startsWith(prefix) ? `${newPath}/${item.name.slice(prefix.length)}` : item.name;
    return {
      ...item,
      name: renamed,
      language: item.type === "file" ? guessLanguage(baseName(renamed)) : item.language,
      children: item.children ? renamePathInTree(item.children, oldPath, newPath) : undefined,
    };
  });
}

/** Folders first, then files, each alphabetically — the order a folder read from disk is shown in. */
export function sortTreeItems(items: FileItem[]): FileItem[] {
  return [...items].sort((a, b) => {
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** The files and folders whose name contains `query`, with the folders they sit in, and the folders
 *  to show open so every match is in view. An empty query keeps the whole tree. */
export function filterTree(items: FileItem[], query: string): { items: FileItem[]; open: Set<string>; matches: number } {
  const needle = query.trim().toLowerCase();
  const open = new Set<string>();
  if (!needle) return { items, open, matches: flattenFileTree(items).length };
  let matches = 0;

  function walk(nodes: FileItem[]): FileItem[] {
    const kept: FileItem[] = [];
    for (const node of nodes) {
      const own = baseName(node.name).toLowerCase().includes(needle);
      if (node.type === "file") {
        if (own) {
          kept.push(node);
          matches++;
        }
        continue;
      }
      // A folder that matches by name shows everything in it.
      if (own) {
        kept.push(node);
        matches += flattenFileTree(node.children || []).length || 1;
        continue;
      }
      const children = walk(node.children || []);
      if (children.length) {
        open.add(node.name);
        kept.push({ ...node, children });
      }
    }
    return kept;
  }

  return { items: walk(items), open, matches };
}

/** Files whose buffer differs from what was last saved. */
export function buildModifiedFileSet(contents: FileContentsMap, originals: FileContentsMap): Set<string> {
  const modified = new Set<string>();
  for (const [fileName, content] of Object.entries(contents)) {
    if (content !== originals[fileName]) modified.add(fileName);
  }
  return modified;
}

/** A path typed by a person: backslashes become slashes, a leading slash goes. */
export function cleanTypedPath(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

// ─── Notebooks and packages ─────────────────────────────────────────────────

/** The code cells of a Jupyter notebook, and the same cells as one script marked by `# %%`. */
export function extractNotebookCode(content: string): { cells: string[]; code: string; cellCount: number } {
  const notebook = JSON.parse(content) as { cells?: Array<{ cell_type?: string; source?: string | string[] }> };
  const codeCells = (notebook.cells ?? []).filter((cell) => cell.cell_type === "code");
  const cells = codeCells.map((cell) => (Array.isArray(cell.source) ? cell.source.join("") : (cell.source ?? "")));
  const chunks = cells.map((source, index) => `# %% [cell ${index + 1}]\n${source}`);
  return { cells, code: chunks.join("\n\n"), cellCount: codeCells.length };
}

/** The packages a `pip install …` (or `python -m pip install …`) command names, reading `-r file`
 *  from the project. Null when the command is not a pip install. */
export function extractPipInstallPackages(command: string, files: FileContentsMap): string[] | null {
  const parts = command.trim().split(/\s+/);
  let packageStart = -1;
  if ((parts[0] === "pip" || parts[0] === "pip3") && parts[1] === "install") packageStart = 2;
  if ((parts[0] === "python" || parts[0] === "python3") && parts[1] === "-m" && parts[2] === "pip" && parts[3] === "install") packageStart = 4;
  if (packageStart < 0) return null;

  const packages: string[] = [];
  for (let i = packageStart; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (part === "-r" || part === "--requirement") {
      const requirementsPath = parts[i + 1];
      i++;
      const requirements = requirementsPath ? files[requirementsPath] : "";
      requirements
        ?.split(/\r?\n/)
        .map((line) => line.split("#")[0].trim())
        .filter(Boolean)
        .forEach((line) => packages.push(line));
      continue;
    }
    if (part.startsWith("-")) continue;
    packages.push(part);
  }
  return packages;
}

/** The npm packages a package.json depends on, dependencies then devDependencies. */
export function packageJsonDependencies(text: string | undefined): string[] {
  try {
    const pkg = JSON.parse(text || "{}") as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})];
  } catch {
    return [];
  }
}
