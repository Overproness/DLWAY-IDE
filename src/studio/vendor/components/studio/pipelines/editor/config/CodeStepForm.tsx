"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { hubSelectClass } from "@/components/studio/datahub/ui/hub";
import { useDatasetStore } from "@/lib/dataHub/store/datasetStore";
import type { RunCodeAdapterConfig } from "@/lib/pipelines/adapters/runCodeAdapter";
import { codeContentHash, collectLocalDependencies, isCodeTrusted, JS_TEMPLATE, PYTHON_TEMPLATE } from "@/lib/pipelines/code/codeSnapshot";
import { listProjectScripts, readProjectFilesNow } from "@/lib/pipelines/code/projectFiles";
import type { CodeRuntime } from "@/lib/pipelines/ml/codeRun";
import { lockPackages, lockProblems, type PackageLock } from "@/lib/pipelines/code/lockedPackages";
import { packageProblems } from "@/lib/pipelines/code/packages";
import { lockPythonCopy, pythonLockProblems, type PythonLock } from "@/lib/pipelines/code/pythonLock";
import { keepPythonOffline, pythonOfflineRegistered, pythonOfflineSupported, removeOfflinePython, savedPython, type SavedPython } from "@/lib/pipelines/code/pythonOffline";
import { useRemoteRuntimeStore } from "@/lib/runtime/remoteRuntimeStore";
import { MAX_EXTRA_CODE_PORTS, runCodeAdapterConfigSchema } from "@/lib/pipelines/schemas";
import { OutputDatasetSection } from "./OutputDatasetSection";

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <Label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </Label>
  );
}

type ParamValue = string | number | boolean;

/** "true"/"false" and numeric text keep their type, so a script's `params.threshold` is a number. */
function parseParam(raw: string): ParamValue {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return raw;
}

/** The fields whose change makes any earlier trust stale — editing them clears it at once, so the
 *  step's summary can say "not trusted" without hashing. The hash is still checked when the step runs. */
type ContentPatch = Partial<Pick<RunCodeAdapterConfig, "runtime" | "code" | "source" | "files" | "packages" | "packageLock" | "pythonLock" | "inputNames" | "outputNames">>;

/** What is typed into a names field, split into names; `problem` says what is wrong with them, when something is. */
function parseNames(raw: string, key: "inputNames" | "outputNames"): { names: string[]; problem: string | null } {
  const names = raw.split(",").map((n) => n.trim()).filter(Boolean);
  const checked = runCodeAdapterConfigSchema.shape[key].safeParse(names);
  return { names, problem: checked.success ? null : (checked.error.issues[0]?.message ?? "Those names can't be used.") };
}

/** Python's runtime and packages come from CDNs; this keeps a copy on the device so the step can run with no network. */
function OfflinePython({ packages, lock, applyPythonLock }: { packages: string[]; lock: PythonLock | undefined; applyPythonLock: (lock: PythonLock | undefined) => void }) {
  const [state, setState] = useState<{ saved: SavedPython; registered: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const supported = pythonOfflineSupported();
  const lockFiles = lock ? Object.keys(lock).length : 0;
  const lockValid = !!lock && pythonLockProblems(lock).length === 0;

  const lockCopy = async () => {
    setBusy(true);
    setNote(null);
    try {
      const result = await lockPythonCopy();
      if (!result.ok) return setNote(result.message);
      applyPythonLock(result.lock);
      setNote(`Locked ${result.files} file${result.files === 1 ? "" : "s"} (${(result.bytes / (1024 * 1024)).toFixed(1)} MB).`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([savedPython(), pythonOfflineRegistered()]).then(([saved, registered]) => {
      if (!cancelled) setState({ saved, registered });
    });
    return () => {
      cancelled = true;
    };
  }, [busy]);

  const keep = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { runCodeInWorker } = await import("@/lib/pipelines/ml/codeRun");
      const { withPreamble } = await import("@/lib/pipelines/code/codeSnapshot");
      // One real run that loads the runtime and this step's packages: whatever it fetches is what gets kept.
      const saved = await keepPythonOffline(async () => {
        await runCodeInWorker({ runtime: "python", code: withPreamble("python", "df = df", {}, packages), rows: [], timeoutMs: 600_000 });
      });
      setNote(`Kept ${saved.files} file${saved.files === 1 ? "" : "s"} (${(saved.bytes / (1024 * 1024)).toFixed(1)} MB) on this device.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setNote(null);
    try {
      await removeOfflinePython();
      setNote("Removed the offline copy.");
    } finally {
      setBusy(false);
    }
  };

  if (!supported) return <p className="text-[10px] text-muted-foreground">This browser can&rsquo;t keep Python for offline use (it needs a secure page with service workers).</p>;
  const kept = state && state.saved.files > 0;
  return (
    <div className="space-y-1 rounded-md border border-border/70 p-2">
      {kept ? (
        <p className="text-[11px] font-medium text-hub-success">
          Kept for offline use: {state.saved.files} file{state.saved.files === 1 ? "" : "s"} ({(state.saved.bytes / (1024 * 1024)).toFixed(1)} MB) on this device{state.registered ? "" : ", but the worker that serves them is not registered in this browser"}. Python and the packages it has
          used start with no network.
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">Not kept: Python downloads its runtime (about 10 MB) and packages on the first run of a session, so a run needs network access.</p>
      )}
      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => void keep()} disabled={busy} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
          {busy ? "Working…" : kept ? "Keep again (add these packages)" : "Keep Python for offline use"}
        </button>
        {(kept || state?.registered) && (
          <button type="button" onClick={() => void remove()} disabled={busy} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
            Remove the offline copy
          </button>
        )}
      </div>
      {(kept || lock) && (
        <div className="space-y-1 border-t border-border/60 pt-1.5">
          {lock && lockValid && !kept ? (
            <p className="text-[11px] font-medium text-hub-warn">
              This step is locked to {lockFiles} file{lockFiles === 1 ? "" : "s"} that aren&rsquo;t kept on this device, so it won&rsquo;t run here yet. Keep Python for offline use (online) to fetch them, they are checked against the lock, or remove the lock.
            </p>
          ) : lock && lockValid ? (
            <p className="text-[11px] font-medium text-hub-success">
              Locked: {lockFiles} file{lockFiles === 1 ? "" : "s"}, each checked against its SHA-256 before every run. While this step runs, nothing outside the lock can be loaded, and it won&rsquo;t run if a file changed or is missing.
            </p>
          ) : lock ? (
            <p className="text-[11px] font-medium text-destructive">This step&rsquo;s Python lock isn&rsquo;t valid, so it won&rsquo;t run. Remove it and lock again.</p>
          ) : (
            <p className="text-[11px] text-muted-foreground">Not locked, what is kept is used as it is, without being checked against anything.</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => void lockCopy()} disabled={busy} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
              {lock ? "Lock again (what is kept now)" : "Lock the kept files"}
            </button>
            {lock && (
              <button
                type="button"
                onClick={() => {
                  applyPythonLock(undefined);
                  setNote(null);
                }}
                disabled={busy}
                className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
              >
                Remove lock
              </button>
            )}
          </div>
        </div>
      )}
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
      <p className="text-[10px] leading-snug text-muted-foreground">
        Registers a small worker on this site that keeps what a run fetches, Pyodide&rsquo;s runtime and packages, and PyPI wheels, and answers for it from then on. It runs the step&rsquo;s libraries once now (online) to fill the copy. Packages Pyodide ships are
        checked by Pyodide itself; a PyPI wheel is kept as it came and is not checked further unless you lock the step. A lock pins these files, not what your script does with them.
      </p>
    </div>
  );
}

/** The libraries loaded before the script: what an entry looks like depends on the language. */
function Libraries({
  config,
  changeContent,
  applyLock,
  applyPythonLock,
  remoteAttached,
}: {
  config: RunCodeAdapterConfig;
  changeContent: (patch: ContentPatch) => void;
  /** Sets or clears the lock on the settings as they are now; false when the packages are no longer `forPackages`. */
  applyLock: (lock: PackageLock | undefined, forPackages?: string[]) => boolean;
  applyPythonLock: (lock: PythonLock | undefined) => void;
  remoteAttached: boolean;
}) {
  const id = useId();
  const js = config.runtime === "javascript";
  // Kept as typed (a trailing comma, a half-finished name); the settings take the entries as they are.
  const [draft, setDraft] = useState((config.packages ?? []).join(", "));
  const problems = packageProblems(config.runtime, draft.split(",").map((p) => p.trim()).filter(Boolean));
  const [locking, setLocking] = useState(false);
  const [lockNote, setLockNote] = useState<string | null>(null);
  const specs = config.packages ?? [];
  const lock = js ? config.packageLock : undefined;
  const lockModules = lock ? Object.values(lock).reduce((n, modules) => n + Object.keys(modules).length, 0) : 0;
  const lockStale = lockProblems(specs, lock).length > 0;

  const lockNow = async () => {
    setLocking(true);
    setLockNote(null);
    const result = await lockPackages(specs);
    setLocking(false);
    if (!result.ok) return setLockNote(result.message);
    if (!applyLock(result.lock, specs)) return setLockNote("The packages changed while they were being locked, lock them again.");
    setLockNote(`Locked ${result.files} file${result.files === 1 ? "" : "s"} (${Math.max(1, Math.round(result.bytes / 1024))} KB) and saved a copy on this device.`);
  };

  return (
    <div className="space-y-1">
      <FieldLabel htmlFor={`${id}-packages`}>{js ? "npm packages to load first (optional)" : "Python packages to load first (optional)"}</FieldLabel>
      <Input
        id={`${id}-packages`}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          const packages = e.target.value.split(",").map((p) => p.trim()).filter(Boolean);
          // A lock is for exactly the packages it was made for.
          changeContent({ packages: packages.length > 0 ? packages : undefined, packageLock: undefined, pythonLock: undefined });
          setLockNote(null);
        }}
        disabled={locking}
        placeholder={js ? "lodash@4.17.21, dayjs@1.11.10" : "numpy, pandas, tabulate==0.9.0"}
        className="h-8 text-xs"
      />
      {problems.map((problem) => (
        <p key={problem} className="text-[11px] text-destructive">
          {problem}
        </p>
      ))}
      {js && specs.length > 0 && problems.length === 0 && (
        <div className="space-y-1 rounded-md border border-border/70 p-2">
          {lock && !lockStale ? (
            <p className="text-[11px] font-medium text-hub-success">
              Locked: {lockModules} module{lockModules === 1 ? "" : "s"}, each checked against its SHA-256 before it runs. It runs from the copy saved on this device, so no network is needed once that is there.
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">Not locked, the CDN&rsquo;s current code is loaded on every run, and a run needs network access.</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => void lockNow()} disabled={locking} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
              {locking ? "Fetching…" : lock && !lockStale ? "Lock again" : "Lock for offline use"}
            </button>
            {lock && (
              <button
                type="button"
                onClick={() => {
                  applyLock(undefined);
                  setLockNote(null);
                }}
                disabled={locking}
                className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50"
              >
                Remove lock
              </button>
            )}
          </div>
          {lockNote && <p className="text-[11px] text-muted-foreground">{lockNote}</p>}
        </div>
      )}
      {!js && !remoteAttached && <OfflinePython packages={specs} lock={config.pythonLock} applyPythonLock={applyPythonLock} />}
      {!js && remoteAttached && (
        <p className="rounded-md border border-border/70 p-2 text-[11px] text-muted-foreground">
          The attached Jupyter kernel installs missing entries with <code>pip</code>. Switch back to your own compute to manage the offline Pyodide copy stored on this device.
        </p>
      )}
      <p className="text-[10px] leading-snug text-muted-foreground">
        {js ? (
          <>
            Each one at an exact version, loaded from the jsDelivr CDN before the script runs; <code>require(&quot;lodash&quot;)</code> then gives the package&rsquo;s default export. Locking records a hash of every module, so the same code runs each time.
          </>
        ) : (
          remoteAttached ? (
            <>
              Each entry is installed with <code>pip</code> in the attached Jupyter kernel. Exact versions such as <code>tabulate==0.9.0</code> remain reproducible across local and remote runs.
            </>
          ) : (
            <>
              A name loads a package Pyodide ships with; <code>name==1.2.3</code> installs that exact pure-Python version from PyPI. The first Python run downloads the runtime, which takes a while.
            </>
          )
        )}{" "}
        The libraries&rsquo; code runs with the same powers as your script, and changing an entry asks for the code to be trusted again.
      </p>
    </div>
  );
}

/** Datasets besides "data" and "output" the script reads and produces, each a port of the step. */
function ExtraPorts({ config, changeContent }: { config: RunCodeAdapterConfig; changeContent: (patch: ContentPatch) => void }) {
  const id = useId();
  // What is typed is kept as typed (a trailing comma, a half-finished name); the settings only take names that are valid.
  const [drafts, setDrafts] = useState({ inputNames: (config.inputNames ?? []).join(", "), outputNames: (config.outputNames ?? []).join(", ") });
  const field = (key: "inputNames" | "outputNames", label: string, placeholder: string) => {
    const { problem } = parseNames(drafts[key], key);
    return (
      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
        <Input
          id={`${id}-${key}`}
          value={drafts[key]}
          placeholder={placeholder}
          className="h-8 text-xs"
          onChange={(e) => {
            const raw = e.target.value;
            setDrafts((d) => ({ ...d, [key]: raw }));
            const parsed = parseNames(raw, key);
            if (!parsed.problem) changeContent({ [key]: parsed.names.length > 0 ? parsed.names : undefined });
          }}
        />
        {problem && <p className="text-[11px] text-destructive">{problem}</p>}
      </div>
    );
  };
  const outputs = config.outputNames ?? [];
  const js = config.runtime === "javascript";
  return (
    <div className="space-y-2 rounded-md border border-border bg-card/55 p-2.5">
      <FieldLabel>More inputs and outputs (optional)</FieldLabel>
      {field("inputNames", "Extra inputs", "lookup, regions")}
      {field("outputNames", "Extra outputs", "summary, rejects")}
      <p className="text-[10px] leading-snug text-muted-foreground">
        Each name becomes a connection point on the step (up to {MAX_EXTRA_CODE_PORTS} of each). The script reads them as <code>inputs.name</code>: <code>{js ? "data" : "df"}</code> stays the main input.
        {outputs.length > 0 ? (
          <>
            {" "}
            With extra outputs the script {js ? "returns" : "assigns to df"} an object with one array of rows per output:{" "}
            <code>{js ? "return " : "df = "}{`{ output: rows, ${outputs.map((n) => `${n}: rows`).join(", ")} }`}</code>.
          </>
        ) : (
          " Without any, the script returns its rows as before."
        )}{" "}
        Changing a name asks for the code to be trusted again.
      </p>
    </div>
  );
}

export function CodeStepForm({ config, upstreamDatasetId, update }: { config: RunCodeAdapterConfig; upstreamDatasetId: string | undefined; update: (config: RunCodeAdapterConfig) => void }) {
  const id = useId();
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [importPath, setImportPath] = useState("");
  const [importNote, setImportNote] = useState<string | null>(null);
  const scripts = listProjectScripts(config.projectId, config.runtime);
  const paramEntries = Object.entries(config.params);
  const datasetName = useDatasetStore((s) => (upstreamDatasetId ? s.datasets[upstreamDatasetId]?.name : undefined));
  const remoteAttached = useRemoteRuntimeStore((state) => Boolean(state.config));

  // Whether the recorded trust still matches the code as it is now.
  useEffect(() => {
    let cancelled = false;
    void isCodeTrusted(config, config.trust).then((ok) => {
      if (!cancelled) setTrusted(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [config]);

  const changeContent = (patch: ContentPatch) => update({ ...config, ...patch, trust: undefined });

  // The lock isn't part of what was trusted (it only pins the same packages to the same bytes), so it never clears trust. It is set
  // after a wait for the network, so it is applied to the settings as they are then, not as they were when locking began.
  const latest = useRef(config);
  useEffect(() => {
    latest.current = config;
  });
  const applyLock = (lock: PackageLock | undefined, forPackages?: string[]) => {
    const current = latest.current;
    if (forPackages && (current.packages ?? []).join("\n") !== forPackages.join("\n")) return false;
    update({ ...current, packageLock: lock });
    return true;
  };
  // A Python lock covers what is kept on this device, not what the settings list, so it doesn't clear trust either.
  const applyPythonLock = (lock: PythonLock | undefined) => update({ ...latest.current, pythonLock: lock });

  const changeRuntime = (runtime: CodeRuntime) => {
    if (runtime === config.runtime) return;
    const untouched = config.code === JS_TEMPLATE || config.code === PYTHON_TEMPLATE;
    changeContent({ runtime, code: untouched ? (runtime === "python" ? PYTHON_TEMPLATE : JS_TEMPLATE) : config.code, files: undefined, packageLock: undefined, pythonLock: undefined, source: { origin: "inline" } });
    setImportPath("");
    setImportNote(null);
  };

  const importFile = () => {
    if (!importPath) return;
    // The files as the Code editor has them right now — edits not saved yet included — when it has this project open.
    const { contents, source, unsaved } = readProjectFilesNow(config.projectId);
    const code = contents[importPath];
    if (code === undefined) return setImportNote(`"${importPath}" is no longer in the project.`);
    const deps = config.runtime === "javascript" ? collectLocalDependencies(importPath, contents) : { files: {}, unresolved: [] as string[] };
    const count = Object.keys(deps.files).length;
    const unsavedCopied = [importPath, ...Object.keys(deps.files)].filter((path) => unsaved.has(path));
    changeContent({ code, source: { origin: "project-file", path: importPath, importedAt: Date.now() }, files: count > 0 ? deps.files : undefined });
    setImportNote(
      `Copied "${importPath}" ${source === "editor" ? "as it is in the Code editor now" : "as saved in the project"}${count > 0 ? ` with ${count} local file${count === 1 ? "" : "s"} it requires` : ""}. Later edits to the file do not change this step.` +
        (unsavedCopied.length > 0 ? ` It includes changes not saved to the file yet (${unsavedCopied.join(", ")}), save them in the editor too, or the file will differ from this copy.` : "") +
        (deps.unresolved.length > 0 ? ` Not found: ${deps.unresolved.join(", ")}, the script would fail on ${deps.unresolved.length === 1 ? "it" : "them"}.` : ""),
    );
  };

  const setParams = (entries: [string, ParamValue][]) => update({ ...config, params: Object.fromEntries(entries) });
  const renameParam = (index: number, name: string) => setParams(paramEntries.map(([k, v], i) => (i === index ? [name, v] : [k, v])));
  const revalueParam = (index: number, raw: string) => setParams(paramEntries.map(([k, v], i) => (i === index ? [k, parseParam(raw)] : [k, v])));
  const removeParam = (index: number) => setParams(paramEntries.filter((_, i) => i !== index));
  const addParam = () => {
    let name = "param";
    for (let n = 1; name in config.params; n++) name = `param${n}`;
    setParams([...paramEntries, [name, ""]]);
  };

  const trust = async () => {
    const codeHash = await codeContentHash(config);
    update({ ...config, trust: { codeHash, trustedAt: Date.now() } });
  };

  const fileCount = Object.keys(config.files ?? {}).length;

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-runtime`}>Language</FieldLabel>
          <select id={`${id}-runtime`} className={`${hubSelectClass} w-full`} value={config.runtime} onChange={(e) => changeRuntime(e.target.value as CodeRuntime)}>
            <option value="javascript">JavaScript</option>
            <option value="python">Python</option>
          </select>
        </div>
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-timeout`}>Stop after (seconds)</FieldLabel>
          <Input id={`${id}-timeout`} type="number" min={1} max={600} value={config.timeoutSec} onChange={(e) => update({ ...config, timeoutSec: Math.max(1, Math.min(600, Math.trunc(Number(e.target.value) || 60))) })} className="h-8 text-xs" />
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        {config.runtime === "javascript" ? (
          <>
            Your script gets <code>data</code> (the rows as objects) and <code>params</code>. <strong>Return</strong> the rows this step should output, an array of objects. <code>console.log</code> goes to the job log.
          </>
        ) : (
          <>
            Your script gets <code>df</code> (the rows as a list of dicts) and <code>params</code>. <strong>Assign</strong> the output rows, a list of dicts, back to <code>df</code>. <code>print</code> goes to the job log.
          </>
        )}
        {datasetName ? ` The rows come from ${datasetName}.` : ""}
      </p>

      <div className="space-y-1.5 rounded-md border border-border bg-card/55 p-2.5">
        <FieldLabel>Import a script from the project</FieldLabel>
        {scripts.length === 0 ? (
          <p className="text-[10px] text-muted-foreground">No saved {config.runtime === "python" ? ".py" : ".js / .ts"} files in this project&rsquo;s Code editor. Write the script below instead.</p>
        ) : (
          <div className="flex items-center gap-1.5">
            <select aria-label="Project script" className={`${hubSelectClass} min-w-0 flex-1`} value={importPath} onChange={(e) => setImportPath(e.target.value)}>
              <option value="">Choose a file…</option>
              {scripts.map((path) => (
                <option key={path} value={path}>
                  {path}
                </option>
              ))}
            </select>
            <button type="button" onClick={importFile} disabled={!importPath} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
              Copy into step
            </button>
          </div>
        )}
        {importNote && <p className="text-[10px] leading-snug text-muted-foreground">{importNote}</p>}
        {config.source.origin === "project-file" && !importNote && (
          <p className="text-[10px] text-muted-foreground">
            Copied from &ldquo;{config.source.path}&rdquo;{config.source.importedAt ? ` on ${new Date(config.source.importedAt).toLocaleString()}` : ""}
            {fileCount > 0 ? ` with ${fileCount} local file${fileCount === 1 ? "" : "s"}` : ""}. The step keeps its own copy.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <FieldLabel htmlFor={`${id}-code`}>Code</FieldLabel>
        <textarea
          id={`${id}-code`}
          value={config.code}
          onChange={(e) => changeContent({ code: e.target.value, source: config.source.origin === "project-file" ? { ...config.source, origin: "inline", path: undefined } : config.source })}
          spellCheck={false}
          rows={14}
          className="w-full resize-y rounded-md border border-border bg-background p-2 font-mono text-[11px] leading-snug"
        />
      </div>

      <Libraries config={config} changeContent={changeContent} applyLock={applyLock} applyPythonLock={applyPythonLock} remoteAttached={remoteAttached} />

      <ExtraPorts config={config} changeContent={changeContent} />

      <div className="space-y-1.5">
        <FieldLabel>Settings passed to the script (<code>params</code>)</FieldLabel>
        {paramEntries.map(([name, value], index) => (
          <div key={index} className="flex items-center gap-1.5">
            <Input aria-label={`Setting name ${index + 1}`} value={name} onChange={(e) => renameParam(index, e.target.value)} className="h-8 w-32 text-xs" />
            <Input aria-label={`Setting value ${index + 1}`} value={String(value)} onChange={(e) => revalueParam(index, e.target.value)} className="h-8 min-w-0 flex-1 text-xs" />
            <button type="button" onClick={() => removeParam(index)} className="rounded px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={`Remove setting ${index + 1}`}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" onClick={addParam} className="rounded-md border border-dashed border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted/50">
          Add a setting
        </button>
        <p className="text-[10px] text-muted-foreground">Numbers and true/false keep their type. Changing a setting does not need the code to be trusted again.</p>
      </div>

      <div className={`space-y-1.5 rounded-md border p-2.5 ${trusted ? "border-hub-success/40 bg-hub-success/5" : "border-hub-warn/50 bg-hub-warn/5"}`}>
        <FieldLabel>Trust</FieldLabel>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {config.runtime === "python" && remoteAttached
            ? <>This code runs on the attached Jupyter kernel and can access everything available to that kernel. It is <strong>not a security boundary</strong>.</>
            : <>This code runs in a browser worker: separate from the page, but <strong>not a security boundary</strong>, it can make network requests and use as much CPU and memory as the browser allows.</>}
          {" "}
          It runs only after you trust this exact code; any edit to the script, its files or its packages asks again.
        </p>
        {trusted ? (
          <p className="text-[11px] font-medium text-hub-success">Trusted{config.trust ? ` on ${new Date(config.trust.trustedAt).toLocaleString()}` : ""}, this exact code will run.</p>
        ) : (
          <>
            <p className="text-[11px] font-medium text-hub-warn">Not trusted, the step will not run yet.</p>
            <button type="button" onClick={() => void trust()} disabled={!config.code.trim()} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
              I have read this code and trust it
            </button>
          </>
        )}
      </div>

      <OutputDatasetSection
        value={config.output}
        onChange={(output) => update({ ...config, output })}
        excludeDatasetIds={upstreamDatasetId ? [upstreamDatasetId] : []}
        defaultNameHint="<input dataset> (code)"
      />
    </>
  );
}
