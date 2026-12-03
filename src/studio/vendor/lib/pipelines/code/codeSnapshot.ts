// What a code step is made of, and what "trusted" means for it. A step keeps its own COPY of the
// script (and the local files it requires), so a later edit to the file in the Code editor never
// changes what an already-published pipeline runs; and it will only run code whose exact content the
// user has explicitly trusted — any change to the script, its files, its runtime or its packages
// makes the recorded trust stale.

import { hashBlob } from "@/lib/dataHub/storage/hash";
import { stableStringify } from "@/lib/stableStringify";
import type { CodeRuntime } from "../ml/codeRun";

export interface CodeStepSource {
  /** Written in the step itself, or copied from a file saved in the project. */
  origin: "inline" | "project-file";
  /** The project file it was copied from. */
  path?: string;
  importedAt?: number;
}

export interface CodeTrust {
  /** The hash of the exact code the user trusted. */
  codeHash: string;
  trustedAt: number;
}

export interface CodeContent {
  runtime: CodeRuntime;
  code: string;
  files?: Record<string, string>;
  packages?: string[];
  /** Extra inputs and outputs, by name: they change how the script is called, so they are part of what was trusted. */
  inputNames?: string[];
  outputNames?: string[];
}

/** Identifies everything that decides what runs. Parameters are not part of it: they are visible
 *  settings, not code. */
export async function codeContentHash(content: CodeContent): Promise<string> {
  const canonical = stableStringify({
    v: 1,
    runtime: content.runtime,
    code: content.code,
    files: content.files ?? {},
    packages: [...(content.packages ?? [])].sort(),
    // Only when present, so a step without them keeps the hash it was trusted under.
    ...(content.inputNames?.length ? { inputs: [...content.inputNames] } : {}),
    ...(content.outputNames?.length ? { outputs: [...content.outputNames] } : {}),
  });
  return hashBlob(new Blob([canonical], { type: "application/json" }));
}

export async function isCodeTrusted(content: CodeContent, trust: CodeTrust | undefined): Promise<boolean> {
  return !!trust && trust.codeHash === (await codeContentHash(content));
}

export const UNTRUSTED_MESSAGE = "Review this code and trust it in the step's settings before running. It has not been trusted yet, or it changed since it was.";

// ── Local dependencies of a JavaScript script ────────────────────────────────────────────────

function dirname(path: string): string {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/** The relative specifiers a script passes to require(). The JS sandbox strips `import` lines, so
 *  `require` is the only way a script reaches another file. */
export function relativeRequires(source: string): string[] {
  const found = new Set<string>();
  const pattern = /\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g;
  for (const match of source.matchAll(pattern)) found.add(match[2]);
  return [...found];
}

/** The file a specifier resolves to — the same candidate order the JS sandbox's require() uses. */
export function resolveRequire(fromPath: string, specifier: string, contents: Record<string, string>): string | null {
  const dir = dirname(fromPath);
  const raw = specifier.replace(/^\.\//, "");
  const base = dir ? `${dir}/${raw}` : raw;
  for (const candidate of [base, `${base}.js`, `${base}.ts`, `${base}/index.js`, raw, `${raw}.js`, `${raw}.ts`]) {
    if (contents[candidate] !== undefined) return candidate;
  }
  return null;
}

export interface CollectedDependencies {
  /** Every local file the entry script needs, directly or through another, by project path. The entry itself is not in it. */
  files: Record<string, string>;
  /** Specifiers no file matched — the script would fail on them at run time. */
  unresolved: string[];
}

export function collectLocalDependencies(entryPath: string, contents: Record<string, string>): CollectedDependencies {
  const files: Record<string, string> = {};
  const unresolved: string[] = [];
  const visited = new Set<string>([entryPath]);
  const queue = [entryPath];
  while (queue.length > 0) {
    const path = queue.shift()!;
    for (const specifier of relativeRequires(contents[path] ?? "")) {
      const resolved = resolveRequire(path, specifier, contents);
      if (resolved === null) {
        unresolved.push(`${specifier} (from ${path})`);
        continue;
      }
      if (visited.has(resolved)) continue;
      visited.add(resolved);
      files[resolved] = contents[resolved];
      queue.push(resolved);
    }
  }
  return { files, unresolved };
}

// ── The script the worker actually runs ──────────────────────────────────────────────────────

type ParamValue = string | number | boolean;

/** The user's script with the step's settings made available to it. JavaScript sees `data` (the
 *  rows) and `params`; Python sees `df` (the rows, set by the worker) and `params`. The preamble is a
 *  single line so error line numbers stay close to the user's own. */
export function withPreamble(runtime: CodeRuntime, code: string, params: Record<string, ParamValue>, packages: string[] = [], extraInputs = false): string {
  // With extra inputs the worker is handed ONE object keyed by input name; `data` / `df` stay the primary input's rows.
  if (runtime === "javascript") return extraInputs ? `const inputs = hubData, data = inputs.data, params = ${JSON.stringify(params)};\n${code}` : `const data = hubData, params = ${JSON.stringify(params)};\n${code}`;
  const lines = ["import json as _json"];
  if (extraInputs) lines.push('inputs = df', 'df = inputs["data"]');
  if (packages.length > 0) {
    // Keep the richer local behavior from the package/offline feature while remaining portable:
    // Pyodide loads built-ins and pinned wheels with its native loaders; ordinary CPython kernels
    // do not expose pyodide_js, so the same trusted package list is installed with pip instead.
    const bundled = packages.filter((p) => !p.includes("=="));
    const pinned = packages.filter((p) => p.includes("=="));
    lines.push("try:");
    lines.push("    import pyodide_js as _pyodide_js");
    lines.push("except ModuleNotFoundError:");
    lines.push("    import subprocess as _subprocess, sys as _sys");
    lines.push(`    _subprocess.check_call([_sys.executable, "-m", "pip", "install", *_json.loads(${JSON.stringify(JSON.stringify(packages))})])`);
    lines.push("else:");
    if (bundled.length > 0) lines.push(`    await _pyodide_js.loadPackage(_json.loads(${JSON.stringify(JSON.stringify(bundled))}))`);
    if (pinned.length > 0) {
      lines.push('    await _pyodide_js.loadPackage("micropip")', "    import micropip as _micropip");
      lines.push(`    await _micropip.install(_json.loads(${JSON.stringify(JSON.stringify(pinned))}))`);
    }
  }
  lines.push(`params = _json.loads(${JSON.stringify(JSON.stringify(params))})`);
  return `${lines.join("\n")}\n${code}`;
}

export const JS_TEMPLATE = `// \`data\` is the rows as objects; \`params\` are this step's settings.
// Return the rows this step should output (an array of objects).
return data.map((row) => ({ ...row }));
`;

export const PYTHON_TEMPLATE = `# \`df\` is the rows as a list of dicts; \`params\` are this step's settings.
# Assign the rows this step should output (a list of dicts) back to \`df\`.
df = [dict(row) for row in df]
`;
