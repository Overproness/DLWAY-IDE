"use client";

// The notebook editor, shared by the Web Studio and the desktop IDE. A .ipynb opens as cells with Jupyter's keys
// (command and edit mode), completion from the running kernel, formatting, and outputs shown as Jupyter shows them.
//
// Only cells someone has edited hold a Monaco editor; the rest are highlighted text. A hundred-cell notebook then costs
// a few editors, not a hundred.

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import Editor, { useMonaco, type Monaco, type OnMount } from "@monaco-editor/react";
import { changeType, clearOutputs, copyCell, deleteCell, insertCell, mergeBelow, moveCell, splitCell, type Edit } from "./actions";
import { applyMessage, emptyCell, joined, parseNotebook, serializeNotebook, stripAnsi, type CellType, type Notebook, type NotebookCell, type NotebookOutput } from "./format";
import { fromCodePoints, toCodePoints, type KernelStatus, type NotebookKernel } from "./kernel";
import { renderMarkdown, sanitizeHtml, sanitizeSvg } from "./markdown";
import { formatScript, parseFormatReply, tidy } from "./python";
import "./notebook.css";

export { fromCodePoints, toCodePoints };

export interface NotebookHandle {
  runAll(): Promise<void>;
  clearOutputs(): void;
  interrupt(): void;
  restart(): void;
  format(): Promise<void>;
}

export interface NotebookViewProps {
  /** The file's path: names the editors' models. */
  id: string;
  value: string;
  onChange(next: string): void;
  /** The file's text now. A run that outlasts this editor (the person went to another tab) is written into this, not
   *  into the copy the editor had when it closed. */
  latest?(): string | undefined;
  kernel?: NotebookKernel | null;
  /** Said instead of running when there is no kernel. */
  noKernelReason?: string;
  theme: string;
  host: "web" | "ide";
  fontSize?: number;
  /** Defines the host's editor themes; run before any cell is drawn. */
  beforeMount?(monaco: Monaco): void;
  onSave?(): void;
  /** Offers "View JSON" when given. */
  onShowSource?(): void;
  onOpenLink?(url: string): void;
  handleRef?: { current: NotebookHandle | null };
}

const LINE = 20;
const FONT = "ui-monospace, 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, monospace";

// ── Completion ───────────────────────────────────────────────────────────────────────────────────

interface CompletionSource {
  kernel: () => NotebookKernel | null | undefined;
  /** The code of the cells above, so names from cells not yet run are still offered. */
  before: () => string;
}
const sources = new Map<string, CompletionSource>();
const providerFor = new WeakSet<object>();

const SNIPPETS: [string, string][] = [
  ["import pandas as pd", "import pandas as pd"],
  ["import numpy as np", "import numpy as np"],
  ["import matplotlib.pyplot as plt", "import matplotlib.pyplot as plt"],
  ["def", "def ${1:name}(${2:args}):\n    ${0:pass}"],
  ["class", "class ${1:Name}:\n    def __init__(self${2}):\n        ${0:pass}"],
  ["for", "for ${1:item} in ${2:items}:\n    ${0:pass}"],
  ["if", "if ${1:condition}:\n    ${0:pass}"],
  ["with", "with ${1:expression} as ${2:name}:\n    ${0:pass}"],
  ["try", "try:\n    ${1:pass}\nexcept ${2:Exception} as ${3:error}:\n    ${0:raise}"],
];
// The parts of Monaco's model and position the provider reads (the web app carries no monaco-editor types).
interface Model {
  uri: { toString(): string };
  getValue(): string;
  getOffsetAt(position: Position): number;
  getPositionAt(offset: number): Position;
  getLineContent(line: number): string;
  getWordUntilPosition(position: Position): { startColumn: number; endColumn: number };
}
interface Position {
  lineNumber: number;
  column: number;
}

const KINDS: Record<string, string> = { function: "Function", class: "Class", module: "Module", instance: "Variable", statement: "Variable", param: "Variable", keyword: "Keyword", property: "Property", path: "File" };

function registerCompletion(monaco: Monaco) {
  if (providerFor.has(monaco)) return;
  providerFor.add(monaco);
  monaco.languages.registerCompletionItemProvider("python", {
    triggerCharacters: ["."],
    async provideCompletionItems(model: Model, position: Position) {
      const source = sources.get(model.uri.toString());
      if (!source) return { suggestions: [] };
      const word = model.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const afterDot = line.slice(0, word.startColumn - 1).endsWith(".");
      const suggestions = afterDot
        ? []
        : SNIPPETS.map(([label, insertText]) => ({ label, insertText, range, kind: monaco.languages.CompletionItemKind.Snippet, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, sortText: `z${label}` }));
      const kernel = source.kernel();
      const status = kernel?.status();
      // A busy kernel answers only when the cell is done: asking would show completions long after.
      if (!kernel?.complete || status === "busy" || status === "starting" || status === "dead") return { suggestions };
      const before = source.before();
      const code = before + model.getValue();
      const cursor = before.length + model.getOffsetAt(position);
      const reply = await kernel.complete(code, cursor).catch(() => null);
      if (!reply) return { suggestions };
      const start = model.getPositionAt(Math.max(0, reply.start - before.length));
      const replaced = { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: position.lineNumber, endColumn: position.column };
      const kinds = monaco.languages.CompletionItemKind;
      return {
        suggestions: [
          ...reply.matches.map((match, i) => ({
            label: match,
            insertText: match,
            range: start.lineNumber === position.lineNumber ? replaced : range,
            kind: kinds[(KINDS[reply.types?.[i] ?? ""] ?? "Text") as keyof typeof kinds],
            detail: reply.types?.[i],
            sortText: `${match.startsWith("_") ? "y" : "a"}${String(i).padStart(4, "0")}`,
          })),
          ...suggestions,
        ],
      };
    },
  });
}

// ── Outputs ──────────────────────────────────────────────────────────────────────────────────────

const Output = memo(function Output({ output }: { output: NotebookOutput }) {
  if (output.output_type === "stream") return <pre className={output.name === "stderr" ? "nb-stderr" : undefined}>{stripAnsi(joined(output.text))}</pre>;
  if (output.output_type === "error") return <pre className="nb-error">{stripAnsi((output.traceback ?? []).join("\n")) || `${output.ename}: ${output.evalue}`}</pre>;
  const data = output.data ?? {};
  const text = (mime: string) => (data[mime] === undefined ? "" : joined(data[mime]));
  if (text("image/png")) return <img alt="Cell output" src={`data:image/png;base64,${text("image/png")}`} />;
  if (text("image/jpeg")) return <img alt="Cell output" src={`data:image/jpeg;base64,${text("image/jpeg")}`} />;
  if (text("image/svg+xml")) return <div dangerouslySetInnerHTML={{ __html: sanitizeSvg(text("image/svg+xml")) }} />;
  if (text("text/html")) return <div className="nb-html" dangerouslySetInnerHTML={{ __html: sanitizeHtml(text("text/html")) }} />;
  if (text("text/markdown")) return <div className="nb-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(text("text/markdown")) }} />;
  if (data["application/json"] !== undefined && !data["text/plain"]) return <pre>{JSON.stringify(data["application/json"], null, 2)}</pre>;
  return <pre>{text("text/plain")}</pre>;
});

// ── A code cell's text ───────────────────────────────────────────────────────────────────────────

interface CodeProps {
  cellId: string;
  modelPath: string;
  source: string;
  language: string;
  theme: string;
  fontSize: number;
  lineNumbers: boolean;
  /** Holds an editor (it has been edited), rather than highlighted text. */
  live: boolean;
  focus: number;
  onEdit(cellId: string): void;
  onChange(cellId: string, source: string): void;
  onKey(cellId: string, event: KeyboardEvent, editor: Parameters<OnMount>[0]): boolean;
  completionFor(cellId: string): CompletionSource;
  beforeMount?(monaco: Monaco): void;
}

function Highlighted({ source, language, theme, fontSize, beforeMount }: { source: string; language: string; theme: string; fontSize: number; beforeMount?(monaco: Monaco): void }) {
  const monaco = useMonaco();
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    if (!monaco || !source) return;
    let live = true;
    beforeMount?.(monaco);
    monaco.editor.setTheme(theme);
    void monaco.editor.colorize(source, language, { tabSize: 4 }).then((result) => live && setHtml(result));
    return () => {
      live = false;
    };
  }, [monaco, source, language, theme, beforeMount]);
  const style = { fontSize, lineHeight: `${LINE}px`, fontFamily: FONT };
  // The colouriser escapes the source itself.
  if (html && source) return <div className="nb-static" style={style} dangerouslySetInnerHTML={{ __html: html }} />;
  return (
    <div className="nb-static" style={style}>
      {source || <span className="nb-placeholder">Click to write code</span>}
    </div>
  );
}

const CodeText = memo(function CodeText(props: CodeProps) {
  const { cellId, modelPath, source, fontSize, live, focus } = props;
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const [height, setHeight] = useState(() => source.split("\n").length * LINE + 12);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    if (focus) editorRef.current?.focus();
  }, [focus]);

  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    registerCompletion(monaco);
    const uri = editor.getModel()?.uri.toString();
    if (uri) sources.set(uri, latest.current.completionFor(cellId));
    const fit = () => setHeight(Math.min(editor.getContentHeight(), 900));
    editor.onDidContentSizeChange(fit);
    fit();
    // Per editor: monaco's addCommand is shared by every editor on the page, so the last cell mounted would win.
    editor.onKeyDown((event) => {
      if (latest.current.onKey(cellId, event.browserEvent, editor)) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    editor.onDidFocusEditorWidget(() => latest.current.onEdit(cellId));
    editor.onDidDispose(() => uri && sources.delete(uri));
    if (latest.current.focus) editor.focus();
  };

  if (!live) {
    return (
      <div className="nb-code" onClick={() => props.onEdit(cellId)}>
        <Highlighted source={source} language={props.language} theme={props.theme} fontSize={fontSize} beforeMount={props.beforeMount} />
      </div>
    );
  }
  return (
    <div className="nb-code nb-live">
      <Editor
        height={height}
        path={modelPath}
        language={props.language}
        theme={props.theme}
        value={source}
        loading={<Highlighted source={source} language={props.language} theme={props.theme} fontSize={fontSize} beforeMount={props.beforeMount} />}
        beforeMount={props.beforeMount}
        onChange={(value) => latest.current.onChange(cellId, value ?? "")}
        onMount={onMount}
        options={{
          fontSize,
          fontFamily: FONT,
          lineHeight: LINE,
          minimap: { enabled: false },
          lineNumbers: props.lineNumbers ? "on" : "off",
          lineNumbersMinChars: 3,
          lineDecorationsWidth: 8,
          scrollBeyondLastLine: false,
          automaticLayout: true,
          folding: false,
          glyphMargin: false,
          renderLineHighlight: "none",
          overviewRulerLanes: 0,
          scrollbar: { alwaysConsumeMouseWheel: false, vertical: "auto", horizontalScrollbarSize: 8 },
          padding: { top: 6, bottom: 6 },
          tabSize: 4,
          insertSpaces: true,
          wordBasedSuggestions: "allDocuments",
          fixedOverflowWidgets: true,
          bracketPairColorization: { enabled: true },
        }}
      />
    </div>
  );
});

// ── The notebook ─────────────────────────────────────────────────────────────────────────────────

const SHORTCUTS: [string, string][] = [
  ["Shift+Enter", "Run the cell, go to the next"],
  ["Ctrl+Enter", "Run the cell"],
  ["Alt+Enter", "Run, add a cell below"],
  ["Esc / Enter", "Leave / enter the cell"],
  ["A / B", "Add a cell above / below"],
  ["D D / Z", "Delete cell / undo delete"],
  ["M / Y / R", "Markdown / code / raw"],
  ["C / X / V", "Copy / cut / paste cell"],
  ["Shift+M", "Merge with the cell below"],
  ["Ctrl+Shift+-", "Split at the cursor"],
  ["Shift+Alt+F", "Format the cell"],
  ["L / O", "Line numbers / hide output"],
  ["I I / 0 0", "Interrupt / restart Python"],
];

const STATUS_TEXT: Record<KernelStatus, string> = { off: "Python starts when a cell runs", starting: "Starting Python…", idle: "Ready", busy: "Running…", dead: "Python stopped" };

export function NotebookView(props: NotebookViewProps) {
  const { id, value, kernel, theme, host, onSave, onShowSource, onOpenLink, handleRef, noKernelReason } = props;
  const fontSize = props.fontSize ?? 13;
  const [notebook, setNotebook] = useState<Notebook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [live, setLive] = useState<Set<string>>(() => new Set());
  const [focusTick, setFocusTick] = useState(0);
  const [running, setRunning] = useState<string | null>(null);
  const [queued, setQueued] = useState<Set<string>>(() => new Set());
  const [times, setTimes] = useState<Record<string, number>>({});
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [lineNumbers, setLineNumbers] = useState(false);
  const [help, setHelp] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [, setKernelTick] = useState(0);

  const root = useRef<HTMLDivElement>(null);
  const current = useRef<Notebook | null>(null);
  const written = useRef<string | null>(null);
  const clipboard = useRef<NotebookCell | null>(null);
  const deleted = useRef<{ cell: NotebookCell; index: number }[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const generation = useRef(0);
  const lastKey = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const propsRef = useRef(props);
  useLayoutEffect(() => {
    propsRef.current = props;
  });

  // The file changed somewhere else (opened, reverted, written by the agent).
  useEffect(() => {
    // Synchronising with the file, which is outside React: what this editor wrote itself is skipped.
    if (value === written.current) return;
    written.current = value;
    /* eslint-disable react-hooks/set-state-in-effect */
    try {
      const parsed = parseNotebook(value);
      current.current = parsed;
      setNotebook(parsed);
      setError(null);
    } catch (e) {
      current.current = null;
      setNotebook(null);
      setError(e instanceof Error ? e.message : String(e));
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [value]);

  useEffect(() => kernel?.subscribe(() => setKernelTick((t) => t + 1)), [kernel]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Once the editor has closed, the file is the truth: it may have been edited since, in another editor. */
  const refresh = useCallback(() => {
    if (mounted.current) return;
    const text = propsRef.current.latest?.();
    // Without a way to read the file, nothing is written back over it.
    if (text === undefined) current.current = null;
    else {
      try {
        current.current = parseNotebook(text);
      } catch {
        current.current = null;
      }
    }
  }, []);

  /** Shows a change, and (unless it is a run in progress) writes it to the file. */
  const commit = useCallback((next: Notebook, write = true) => {
    current.current = next;
    setNotebook(next);
    if (!write) return;
    const text = serializeNotebook(next);
    written.current = text;
    propsRef.current.onChange(text);
  }, []);

  const apply = useCallback(
    (edit: Edit) => {
      if (edit.notebook !== current.current) commit(edit.notebook);
      setSelected(edit.selected);
      return edit;
    },
    [commit],
  );

  const patch = useCallback(
    (cellId: string, change: (cell: NotebookCell) => NotebookCell, write = true) => {
      const book = current.current;
      if (!book) return;
      commit({ ...book, cells: book.cells.map((c) => (c.id === cellId ? change(c) : c)) }, write);
    },
    [commit],
  );

  const focusCommand = useCallback((index: number) => {
    setEditing(null);
    (document.activeElement as HTMLElement | null)?.blur?.();
    requestAnimationFrame(() => {
      const node = root.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      node?.focus({ preventScroll: true });
      node?.scrollIntoView({ block: "nearest" });
    });
  }, []);

  const edit = useCallback((cellId: string) => {
    const index = current.current?.cells.findIndex((c) => c.id === cellId) ?? -1;
    if (index < 0) return;
    setSelected(index);
    setEditing(cellId);
    setLive((set) => (set.has(cellId) ? set : new Set(set).add(cellId)));
    setFocusTick((t) => t + 1);
  }, []);

  // ── Running ──

  const execute = useCallback(
    async (cellId: string) => {
      refresh();
      const book = current.current;
      const cell = book?.cells.find((c) => c.id === cellId);
      const python = propsRef.current.kernel;
      if (!cell || cell.cell_type !== "code" || !cell.source.trim()) return true;
      if (!python) {
        setNotice(propsRef.current.noKernelReason ?? "There is no Python to run this in.");
        return false;
      }
      setNotice(null);
      setRunning(cellId);
      patch(cellId, (c) => ({ ...c, outputs: [], execution_count: null }), false);
      const started = performance.now();
      let outputs: NotebookOutput[] = [];
      let count: number | null = null;
      let failed = false;
      let frame = 0;
      const show = () => {
        frame = 0;
        patch(cellId, (c) => ({ ...c, outputs }), false);
      };
      try {
        await python.run(cell.source, (type, content) => {
          if ((type === "execute_reply" || type === "execute_result") && typeof content.execution_count === "number") count = content.execution_count;
          if (type === "error") failed = true;
          const next = applyMessage(outputs, type, content);
          if (next === outputs) return;
          outputs = next;
          // A loop printing thousands of lines draws once per frame, not once per line.
          frame ||= requestAnimationFrame(show);
        });
      } catch (e) {
        failed = true;
        const message = e instanceof Error ? e.message : String(e);
        outputs = [...outputs, { output_type: "error", ename: "Error", evalue: message, traceback: [message] }];
      }
      if (frame) cancelAnimationFrame(frame);
      refresh();
      setRunning(null);
      setTimes((t) => ({ ...t, [cellId]: performance.now() - started }));
      patch(cellId, (c) => ({ ...c, outputs, execution_count: count }));
      return !failed;
    },
    [patch, refresh],
  );

  /** One cell at a time, in the order asked. */
  const run = useCallback(
    (ids: string[]) => {
      const mine = generation.current;
      setQueued((q) => new Set([...q, ...ids]));
      queue.current = queue.current.then(async () => {
        let go = true;
        for (const cellId of ids) {
          if (mine !== generation.current) break;
          setQueued((q) => {
            const next = new Set(q);
            next.delete(cellId);
            return next;
          });
          // As in Jupyter, a failure stops the cells waiting behind it.
          if (go) go = await execute(cellId);
        }
      });
      return queue.current as Promise<void>;
    },
    [execute],
  );

  const stopQueue = useCallback(() => {
    generation.current++;
    setQueued(new Set());
    queue.current = Promise.resolve();
  }, []);

  const interrupt = useCallback(() => {
    stopQueue();
    void propsRef.current.kernel?.interrupt();
  }, [stopQueue]);

  const restart = useCallback(() => {
    stopQueue();
    setRunning(null);
    void propsRef.current.kernel?.restart();
    setNotice("Python restarted: variables are gone, outputs are kept.");
  }, [stopQueue]);

  const runAll = useCallback(() => run((current.current?.cells ?? []).filter((c) => c.cell_type === "code").map((c) => c.id)), [run]);

  const runAt = useCallback(
    (index: number, then: "stay" | "next" | "insert") => {
      const cell = current.current?.cells[index];
      if (!cell) return;
      if (cell.cell_type === "code") void run([cell.id]);
      else if (cell.cell_type === "markdown") setEditing(null);
      const last = index === current.current!.cells.length - 1;
      if (then === "insert" || (then === "next" && last)) {
        const added = emptyCell("code");
        apply(insertCell(current.current!, index + 1, added));
        edit(added.id);
      } else if (then === "next") {
        setSelected(index + 1);
        focusCommand(index + 1);
      } else focusCommand(index);
    },
    [run, apply, edit, focusCommand],
  );

  // ── Formatting ──

  const format = useCallback(
    async (only?: string) => {
      const cells = (current.current?.cells ?? []).filter((c) => c.cell_type === "code" && c.source.trim() && (!only || c.id === only));
      if (!cells.length) return;
      const python = propsRef.current.kernel;
      let formatted: string[] | null = null;
      let tool: string | null = null;
      if (python && python.status() !== "busy") {
        setNotice("Formatting…");
        let out = "";
        await python.run(formatScript(cells.map((c) => c.source)), (type, content) => {
          if (type === "stream") out += joined(content.text);
        }).catch(() => {});
        const reply = parseFormatReply(out);
        formatted = reply?.sources ?? null;
        tool = reply?.tool ?? null;
      }
      const book = current.current;
      if (!book) return;
      const next = new Map(cells.map((c, i) => [c.id, tool && formatted ? formatted[i] : tidy(c.source)]));
      commit({ ...book, cells: book.cells.map((c) => (next.has(c.id) && c.source !== next.get(c.id) ? { ...c, source: next.get(c.id)! } : c)) });
      setNotice(tool ? `Formatted with ${tool}.` : "Tidied spaces. Install black in this Python to format code fully.");
    },
    [commit],
  );

  // ── Cells ──

  const add = useCallback(
    (type: CellType, at: number) => {
      const cell = emptyCell(type);
      apply(insertCell(current.current!, at, cell));
      edit(cell.id);
    },
    [apply, edit],
  );

  const remove = useCallback(
    (index: number) => {
      const cell = current.current?.cells[index];
      if (!cell) return;
      deleted.current = [...deleted.current.slice(-19), { cell, index }];
      focusCommand(apply(deleteCell(current.current!, index)).selected);
    },
    [apply, focusCommand],
  );

  const undoDelete = useCallback(() => {
    const last = deleted.current.pop();
    if (last) focusCommand(apply(insertCell(current.current!, last.index, last.cell)).selected);
  }, [apply, focusCommand]);

  // ── Keys ──

  /** Keys while the cursor is in a cell. True when the key was used. */
  const editKey = useCallback(
    (cellId: string, event: KeyboardEvent, editor: Parameters<OnMount>[0]) => {
      const index = current.current?.cells.findIndex((c) => c.id === cellId) ?? -1;
      if (index < 0) return false;
      const mod = event.ctrlKey || event.metaKey;
      const open = editor.getDomNode()?.querySelector(".suggest-widget.visible");
      if (event.key === "Enter" && (event.shiftKey || mod || event.altKey)) {
        runAt(index, event.shiftKey ? "next" : event.altKey ? "insert" : "stay");
        return true;
      }
      if (event.key === "Escape" && !open) {
        focusCommand(index);
        return true;
      }
      if (mod && event.key.toLowerCase() === "s") {
        propsRef.current.onSave?.();
        return true;
      }
      if (event.shiftKey && event.altKey && event.code === "KeyF") {
        void format(cellId);
        return true;
      }
      if (mod && event.shiftKey && (event.code === "Minus" || event.key === "_")) {
        const at = editor.getModel()?.getOffsetAt(editor.getPosition()!) ?? 0;
        apply(splitCell(current.current!, index, at));
        return true;
      }
      // Arrows past the first or last line move between cells.
      if (!open && !mod && !event.shiftKey && !event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        const line = editor.getPosition()?.lineNumber;
        const to = index + (event.key === "ArrowUp" ? -1 : 1);
        const edge = event.key === "ArrowUp" ? line === 1 : line === editor.getModel()?.getLineCount();
        const neighbour = current.current?.cells[to];
        if (edge && neighbour) {
          if (neighbour.cell_type === "code") edit(neighbour.id);
          else {
            setSelected(to);
            focusCommand(to);
          }
          return true;
        }
      }
      return false;
    },
    [runAt, focusCommand, format, apply, edit],
  );

  const commandKey = (event: ReactKeyboardEvent) => {
    // Typing in an editor or a field is not a command.
    if ((event.target as HTMLElement).closest(".monaco-editor, textarea, input, select")) return;
    const book = current.current;
    if (!book) return;
    const index = Math.min(selected, book.cells.length - 1);
    const cell = book.cells[index];
    const mod = event.ctrlKey || event.metaKey;
    const twice = (key: string) => {
      const now = Date.now();
      const hit = lastKey.current.key === key && now - lastKey.current.at < 600;
      lastKey.current = { key: hit ? "" : key, at: now };
      return hit;
    };
    const used = () => event.preventDefault();
    const select = (to: number) => {
      const next = Math.max(0, Math.min(to, book.cells.length - 1));
      setSelected(next);
      focusCommand(next);
    };
    if (event.key === "Enter") {
      used();
      if (event.shiftKey || mod || event.altKey) runAt(index, event.shiftKey ? "next" : event.altKey ? "insert" : "stay");
      else edit(cell.id);
      return;
    }
    if (mod && event.key.toLowerCase() === "s") {
      used();
      event.stopPropagation();
      propsRef.current.onSave?.();
      return;
    }
    if (mod || event.altKey) return;
    const key = event.key;
    const added = () => emptyCell("code");
    const commands: Record<string, () => void> = {
      ArrowUp: () => select(index - 1),
      k: () => select(index - 1),
      ArrowDown: () => select(index + 1),
      j: () => select(index + 1),
      a: () => focusCommand(apply(insertCell(book, index, added())).selected),
      b: () => focusCommand(apply(insertCell(book, index + 1, added())).selected),
      d: () => {
        if (twice("d")) remove(index);
      },
      z: undoDelete,
      m: () => apply(changeType(book, index, "markdown")),
      y: () => apply(changeType(book, index, "code")),
      r: () => apply(changeType(book, index, "raw")),
      c: () => {
        clipboard.current = cell;
        setNotice("Cell copied.");
      },
      x: () => {
        clipboard.current = cell;
        remove(index);
      },
      v: () => {
        if (clipboard.current) focusCommand(apply(insertCell(book, index + 1, copyCell(clipboard.current))).selected);
      },
      M: () => apply(mergeBelow(book, index)),
      l: () => setLineNumbers((on) => !on),
      o: () => setHidden((set) => toggle(set, cell.id)),
      i: () => {
        if (twice("i")) interrupt();
      },
      "0": () => {
        if (twice("0")) restart();
      },
      "?": () => setHelp((on) => !on),
    };
    const command = commands[key];
    if (command) {
      used();
      command();
    }
  };

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = { runAll, clearOutputs: () => current.current && commit(clearOutputs(current.current)), interrupt, restart, format: () => format() };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, runAll, commit, interrupt, restart, format]);

  const completionFor = useCallback(
    (cellId: string): CompletionSource => ({
      kernel: () => propsRef.current.kernel,
      before: () => {
        const cells = current.current?.cells ?? [];
        const index = cells.findIndex((c) => c.id === cellId);
        const above = cells.slice(0, Math.max(0, index)).filter((c) => c.cell_type === "code").map((c) => c.source.replace(/^[ \t]*[%!].*$/gm, "pass"));
        return above.length ? `${above.join("\n")}\n` : "";
      },
    }),
    [],
  );

  const changeSource = useCallback((cellId: string, source: string) => {
    patch(cellId, (c) => (c.source === source ? c : { ...c, source }));
  }, [patch]);

  const link = (event: ReactMouseEvent) => {
    const anchor = (event.target as HTMLElement).closest("a[href]");
    if (!anchor) return;
    event.preventDefault();
    const url = anchor.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(url)) (onOpenLink ?? ((u: string) => window.open(u, "_blank", "noopener,noreferrer")))(url);
  };

  if (error) {
    return (
      <div className="dlway-nb nb-broken" data-host={host}>
        <p>This notebook could not be read: {error}</p>
        {onShowSource && (
          <button type="button" className="nb-button" onClick={onShowSource}>
            Open as text
          </button>
        )}
      </div>
    );
  }
  if (!notebook) return <div className="dlway-nb nb-broken" data-host={host}>Reading…</div>;

  const status: KernelStatus = running ? "busy" : (kernel?.status() ?? "off");
  const active = Math.min(selected, notebook.cells.length - 1);

  return (
    <div ref={root} className="dlway-nb" data-host={host} onKeyDown={commandKey}>
      <div className="nb-toolbar" role="toolbar" aria-label="Notebook">
        <button type="button" className="nb-button nb-primary" onClick={() => void runAll()}>
          ▶ Run all
        </button>
        <button type="button" className="nb-button" onClick={interrupt} disabled={!running && !queued.size}>
          ■ Interrupt
        </button>
        <button type="button" className="nb-button" onClick={restart} disabled={status === "off"} title="Restart Python">
          ↻ Restart
        </button>
        <span className="nb-sep" />
        <button type="button" className="nb-button" onClick={() => add("code", active + 1)}>
          + Code
        </button>
        <button type="button" className="nb-button" onClick={() => add("markdown", active + 1)}>
          + Markdown
        </button>
        <span className="nb-sep" />
        <button type="button" className="nb-button" onClick={() => void format()} title="Format all code cells (Shift+Alt+F formats one)">
          Format
        </button>
        <button type="button" className="nb-button" onClick={() => commit(clearOutputs(notebook))}>
          Clear outputs
        </button>
        {onSave && (
          <button type="button" className="nb-button" onClick={onSave}>
            Save
          </button>
        )}
        {onShowSource && (
          <button type="button" className="nb-button" onClick={onShowSource}>
            View JSON
          </button>
        )}
        <button type="button" className="nb-button" aria-expanded={help} onClick={() => setHelp(!help)} title="Keyboard shortcuts (?)">
          ⌨
        </button>
        <span className="nb-grow" />
        <span className="nb-status" data-status={status} role="status">
          <span className="nb-dot" />
          {kernel ? `${kernel.label()} · ${STATUS_TEXT[status]}` : (noKernelReason ?? "No Python")}
        </span>
      </div>
      {help && (
        <dl className="nb-help">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys}>
              <dt>{keys}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      )}
      {notice && (
        <div className="nb-notice" role="status">
          {notice}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <div className="nb-cells">
        {notebook.cells.map((cell, index) => {
          const isCode = cell.cell_type === "code";
          const isEditing = editing === cell.id;
          const busy = running === cell.id;
          const waiting = queued.has(cell.id);
          return (
            <div key={cell.id} className="nb-row">
              <AddBar onAdd={(type) => add(type, index)} />
              <div
                className="nb-cell"
                data-index={index}
                data-type={cell.cell_type}
                data-selected={index === active}
                data-mode={index === active && isEditing ? "edit" : "command"}
                tabIndex={-1}
                onMouseDown={() => setSelected(index)}
              >
                <div className="nb-gutter">
                  {isCode && (
                    <>
                      <button type="button" className="nb-run" title="Run cell (Shift+Enter)" aria-label="Run cell" onClick={() => void run([cell.id])}>
                        {busy ? <span className="nb-spin" /> : "▶"}
                      </button>
                      <span className="nb-count">[{busy || waiting ? "*" : (cell.execution_count ?? " ")}]</span>
                    </>
                  )}
                </div>
                <div className="nb-body">
                  <div className="nb-actions">
                    <button type="button" title="Move up" aria-label="Move cell up" onClick={() => apply(moveCell(notebook, index, -1))}>↑</button>
                    <button type="button" title="Move down" aria-label="Move cell down" onClick={() => apply(moveCell(notebook, index, 1))}>↓</button>
                    <button type="button" title="Duplicate" aria-label="Duplicate cell" onClick={() => apply(insertCell(notebook, index + 1, copyCell(cell)))}>⧉</button>
                    <button type="button" title={isCode ? "Change to Markdown" : "Change to code"} aria-label="Change cell type" onClick={() => apply(changeType(notebook, index, isCode ? "markdown" : "code"))}>{isCode ? "M" : "{ }"}</button>
                    <button type="button" title="Delete (D D, undo with Z)" aria-label="Delete cell" onClick={() => remove(index)}>🗑</button>
                  </div>
                  {isCode ? (
                    <CodeText
                      cellId={cell.id}
                      modelPath={`nb/${encodeURIComponent(id)}/${cell.id}.py`}
                      source={cell.source}
                      language="python"
                      theme={theme}
                      fontSize={fontSize}
                      lineNumbers={lineNumbers}
                      live={live.has(cell.id)}
                      focus={isEditing ? focusTick : 0}
                      onEdit={edit}
                      onChange={changeSource}
                      onKey={editKey}
                      completionFor={completionFor}
                      beforeMount={props.beforeMount}
                    />
                  ) : isEditing || !cell.source.trim() ? (
                    <textarea
                      className="nb-text"
                      autoFocus={isEditing}
                      value={cell.source}
                      rows={Math.max(2, cell.source.split("\n").length)}
                      placeholder={cell.cell_type === "markdown" ? "Markdown. Shift+Enter shows it." : "Raw text"}
                      onFocus={() => setEditing(cell.id)}
                      onBlur={() => setEditing((e) => (e === cell.id ? null : e))}
                      onChange={(e) => changeSource(cell.id, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.shiftKey || e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          setEditing(null);
                          runAt(index, e.shiftKey ? "next" : "stay");
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          focusCommand(index);
                        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                          e.preventDefault();
                          e.stopPropagation();
                          onSave?.();
                        }
                      }}
                    />
                  ) : cell.cell_type === "markdown" ? (
                    <div className="nb-markdown" onClick={link} onDoubleClick={() => setEditing(cell.id)} dangerouslySetInnerHTML={{ __html: renderMarkdown(cell.source) }} />
                  ) : (
                    <pre className="nb-raw" onDoubleClick={() => setEditing(cell.id)}>{cell.source}</pre>
                  )}
                  {isCode && times[cell.id] !== undefined && !busy && <div className="nb-time">{formatTime(times[cell.id])}</div>}
                  {cell.outputs.length > 0 &&
                    (hidden.has(cell.id) ? (
                      <button type="button" className="nb-hidden" onClick={() => setHidden((set) => toggle(set, cell.id))}>
                        Output hidden. Show
                      </button>
                    ) : (
                      <div className="nb-outputs" onClick={link}>
                        {cell.outputs.map((output, i) => (
                          <Output key={i} output={output} />
                        ))}
                      </div>
                    ))}
                </div>
              </div>
            </div>
          );
        })}
        <AddBar onAdd={(type) => add(type, notebook.cells.length)} always />
      </div>
    </div>
  );
}

function AddBar({ onAdd, always }: { onAdd(type: CellType): void; always?: boolean }) {
  return (
    <div className={always ? "nb-add nb-add-always" : "nb-add"}>
      <button type="button" onClick={() => onAdd("code")}>+ Code</button>
      <button type="button" onClick={() => onAdd("markdown")}>+ Markdown</button>
    </div>
  );
}

function toggle(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

const formatTime = (ms: number) => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

export default NotebookView;
