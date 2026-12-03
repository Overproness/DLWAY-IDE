// A small bundler for the TF.js worker: the project files a script require()s with a relative path
// are inlined before the script, behind a require() that also hands out TensorFlow.js. The worker
// has no file system, and evaluates one string.

/** The script with every local module it requires (and those they require) inlined. */
export function bundleForWorker(entryCode: string, entryFile: string, files: Record<string, string>): string {
  const resolved = new Map<string, string>();

  function resolveModule(moduleId: string, fromFile: string): string | null {
    const dir = fromFile.includes("/") ? fromFile.substring(0, fromFile.lastIndexOf("/")) : "";
    const rawPath = moduleId.replace(/^\.\//, "").replace(/^\.\.\//, "../");
    const base = dir ? `${dir}/${rawPath}` : rawPath;
    for (const candidate of [base, `${base}.js`, `${base}.ts`, `${base}/index.js`]) if (files[candidate]) return candidate;
    return null;
  }

  function collect(code: string, currentFile: string) {
    const requireRegex = /require\(['"](\.[^'"]+)['"]\)/g;
    let match: RegExpExecArray | null;
    while ((match = requireRegex.exec(code)) !== null) {
      const moduleId = match[1];
      if (resolved.has(moduleId)) continue;
      const resolvedPath = resolveModule(moduleId, currentFile);
      if (resolvedPath && files[resolvedPath]) {
        resolved.set(moduleId, files[resolvedPath]);
        collect(files[resolvedPath], resolvedPath);
      }
    }
  }

  collect(entryCode, entryFile);
  if (resolved.size === 0) return entryCode;

  const out: string[] = [
    "// === Auto-bundled modules ===",
    "const __modules = {};",
    "const __moduleCache = {};",
    "function require(id) {",
    "  if (id === '@tensorflow/tfjs' || id === '@tensorflow/tfjs-core') return globalThis.tf;",
    "  if (__moduleCache[id]) return __moduleCache[id].exports;",
    "  if (!__modules[id]) throw new Error('Module not found: ' + id);",
    "  const mod = { exports: {} };",
    "  __moduleCache[id] = mod;",
    "  __modules[id](mod, mod.exports, require);",
    "  return mod.exports;",
    "}",
    // The file being run is `require.main`, so `if (require.main === module)` is true there and false
    // in every module it requires — the usual way to say "only when run directly".
    "require.main = typeof module !== 'undefined' ? module : undefined;",
    "",
  ];
  for (const [moduleId, moduleCode] of resolved) out.push(`__modules['${moduleId}'] = function(module, exports, require) {`, moduleCode, "};", "");
  out.push("// === Entry point ===", entryCode);
  return out.join("\n");
}

/** Whether a script uses TensorFlow.js, itself or in a module it requires — index.js requiring
 *  src/train.js, say. Such a script runs in the TF.js worker; anything else in the plain sandbox,
 *  where `tf` and `dlway` are not defined. */
export function needsTFJS(code: string, file: string, files: Record<string, string>): boolean {
  return /@tensorflow\/tfjs/.test(bundleForWorker(code, file, files));
}
