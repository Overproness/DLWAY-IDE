// Runtime mirrors are configured by the worker URL, never by generated code. Without a mirror, `own=1` says this site serves its own
// pinned copies of some libraries (lib/net/ownCopies.ts); their CDN bases are read once from /runtime-assets/own-copies.js.
let studioOwnCopyBases = null;
function studioRuntimeAsset(url) {
  const params = typeof URL !== "undefined" && self.location?.href ? new URL(self.location.href).searchParams : null;
  const base = params ? params.get("assetBase") : null;
  if (!base) {
    if (!params || params.get("own") !== "1") return url;
    if (studioOwnCopyBases === null) {
      try {
        importScripts("/runtime-assets/own-copies.js");
        studioOwnCopyBases = Array.isArray(self.DLWAY_OWN_COPY_BASES) ? self.DLWAY_OWN_COPY_BASES : [];
      } catch {
        studioOwnCopyBases = [];
      }
    }
    if (!studioOwnCopyBases.some((b) => url.startsWith(b) || url + "/" === b)) return url;
    const own = new URL(url);
    return "/runtime-assets/" + own.hostname + own.pathname + own.search;
  }
  if (!base.startsWith("/") && !base.startsWith("https://")) throw new Error("Invalid runtime asset mirror.");
  const source = new URL(url);
  return base.replace(/\/$/, "") + "/" + source.hostname + source.pathname + source.search;
}
/* JS Sandbox Web Worker — executes arbitrary JS/TS code off the main thread */

let timeoutId = null;
const MAX_EXECUTION_TIME = 60000; // 60 seconds

self.onmessage = async (e) => {
  const { type, code, id, filename, hubData, dataHeaders, dataName, fileContents, packages, packageUrls } = e.data;

  if (type !== "run") return;

  // Build a custom console that posts messages back
  const makeConsole = () => ({
    log: (...args) => {
      const text = args.map(v => typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)).join(" ");
      self.postMessage({ type: "output", text, id });
    },
    error: (...args) => {
      self.postMessage({ type: "output", text: "[error] " + args.map(String).join(" "), id });
    },
    warn: (...args) => {
      self.postMessage({ type: "output", text: "[warn] " + args.map(String).join(" "), id });
    },
    info: (...args) => {
      self.postMessage({ type: "output", text: "[info] " + args.map(String).join(" "), id });
    },
    dir: (obj) => {
      self.postMessage({ type: "output", text: JSON.stringify(obj, null, 2), id });
    },
    table: (data) => {
      self.postMessage({ type: "output", text: JSON.stringify(data, null, 2), id });
    },
  });

  const customConsole = makeConsole();

  // npm packages a pipeline code step asked for ("name@1.2.3"), loaded as ES modules before the script runs. The name is
  // checked again here — this worker never builds a URL from anything else.
  const loadedPackages = {};
  const NPM_SPEC = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

  // Build require() that resolves from fileContents
  function buildRequire(currentFile) {
    return function customRequire(mod) {
      if (mod.startsWith("./") || mod.startsWith("../")) {
        const dir = currentFile.includes("/") ? currentFile.substring(0, currentFile.lastIndexOf("/")) : "";
        const rawPath = mod.replace(/^\.\//, "");
        const base = dir ? dir + "/" + rawPath : rawPath;
        const candidates = [base, base + ".js", base + ".ts", base + "/index.js", rawPath, rawPath + ".js", rawPath + ".ts"];

        for (const path of candidates) {
          if (fileContents && fileContents[path]) {
            try {
              const modExports = {};
              const modModule = { exports: modExports };
              const modFn = new Function("module", "exports", "require", "console", "process",
                fileContents[path]);
              modFn(modModule, modExports, buildRequire(path), customConsole, sandboxProcess);
              return modModule.exports;
            } catch (err) {
              throw new Error("Error in module '" + mod + "' (resolved: " + path + "): " + err);
            }
          }
        }
      }

      if (Object.prototype.hasOwnProperty.call(loadedPackages, mod)) return loadedPackages[mod];

      if (mod === "@tensorflow/tfjs" || mod === "@tensorflow/tfjs-core") {
        return self.tf || {};
      }

      throw new Error("Cannot require '" + mod + "' in browser sandbox." + (Array.isArray(packages) && packages.length ? " Add it to the step's packages (name@1.2.3) to load it." : " Use CDN imports for external packages."));
    };
  }

  const sandboxProcess = {
    env: { NODE_ENV: "development" },
    argv: ["node", filename || "script.js"],
    exit: (code) => { throw new Error("process.exit(" + code + ")"); },
    cwd: () => "/workspace",
  };

  // Set a timeout to kill runaway code
  let timedOut = false;
  timeoutId = setTimeout(() => {
    timedOut = true;
    self.postMessage({ type: "error", text: "Execution timed out after 60 seconds", id });
    self.postMessage({ type: "done", id });
  }, MAX_EXECUTION_TIME);

  try {
    if (Array.isArray(packages)) {
      for (const spec of packages) {
        if (typeof spec !== "string" || !NPM_SPEC.test(spec)) throw new Error("'" + spec + "' isn't an exact npm version (name@1.2.3).");
        const name = spec.slice(0, spec.lastIndexOf("@"));
        // A locked package arrives already verified, at an address of its own; the others load from the CDN.
        let ns;
        if (packageUrls && typeof packageUrls === "object") {
          const url = packageUrls[spec];
          if (typeof url !== "string" || !url.startsWith("blob:")) throw new Error("The locked package '" + spec + "' wasn't prepared.");
          try {
            ns = await import(url);
          } catch (err) {
            throw new Error("Couldn't load the locked package '" + spec + "': " + err);
          }
        } else {
          try {
            ns = await import(studioRuntimeAsset("https://cdn.jsdelivr.net/npm/" + spec + "/+esm"));
          } catch (err) {
            throw new Error("Couldn't load the package '" + spec + "' from the CDN: " + err);
          }
        }
        // require("name") gives the package's default export when it has one (what a CommonJS package's module.exports becomes).
        loadedPackages[name] = ns && ns.default !== undefined ? ns.default : ns;
      }
    }

    // Strip ES module import/export syntax
    const processedCode = code
      .replace(/^import\s+.*?from\s+['"][^'"]+['"]\s*;?\s*$/gm, (m) => "// " + m)
      .replace(/^export\s+(default\s+)?/gm, "");

    const fn = new Function(
      "console", "process", "require", "__filename", "__dirname",
      "setTimeout", "clearTimeout", "setInterval", "clearInterval",
      "Promise", "JSON", "Math", "Date", "Array", "Object", "String", "Number",
      "Boolean", "Error", "Map", "Set", "Symbol", "Proxy", "Reflect",
      "hubData", "dataHeaders", "dataName",
      processedCode
    );

    let result = fn(
      customConsole, sandboxProcess, buildRequire(filename || "script.js"),
      filename || "script.js", "/workspace",
      setTimeout, clearTimeout, setInterval, clearInterval,
      Promise, JSON, Math, Date, Array, Object, String, Number,
      Boolean, Error, Map, Set, Symbol, Proxy, Reflect,
      hubData || [], dataHeaders || [], dataName || ""
    );

    if (result instanceof Promise) {
      result = await result;
    }

    // Used by the preprocessing custom_code step (lib/ml/preprocessing/sandboxBridge.ts) to get
    // back the script's returned rows — other callers of this worker ignore this message type.
    if (result !== undefined) {
      try {
        self.postMessage({ type: "result", data: result, id });
      } catch {
        self.postMessage({ type: "error", text: "Script's return value isn't serializable across the worker boundary.", id });
      }
    }
  } catch (err) {
    if (!timedOut) {
      self.postMessage({ type: "error", text: String(err), id });
    }
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (!timedOut) {
      self.postMessage({ type: "done", id });
    }
  }
};

self.postMessage({ type: "ready" });
