// The Deployment screen's preview: a page that runs a bundle for the Studio, given the bundle's files by message.
//
// This file is not part of the runtime and is not built. It is the thin part that lives in the Studio's sandboxed frame (see the policy for
// this page in proxy.ts: an opaque origin, no storage, a few allowed connections). It loads TensorFlow.js from the Studio's own origin, runs
// the bundle's OWN runtime from the files it was given (so what is previewed is what ships), and answers the Studio's messages.
//
// Messages from the Studio (all carry the `dlway-preview` channel):
//   load     { id, files, tfFile }   load TensorFlow.js, then draw the bundle's page from `files` (path → string or ArrayBuffer)
//   load     { id, files, ort }      a bundle whose model is an ONNX file: load ONNX Runtime (its script from our own origin, its engine from the two files in `ort`) in place of TensorFlow.js
//   load     { id, files, library: "none" }   a classical model: the bundle's runtime scores it, with no library
//   remote-open  { id, files, ort }          load an ONNX bundle's model without drawing a page, to be asked questions (the Studio checks a model this way, in a frame of its own)
//   remote-call  { id, method, args }        ask the model that was opened: predictRaw, predictZeros, predictTensor, predict, runTests
//   remote-close { id }                      let it go
//   tensors  { id, cases }           the raw rows the loaded model gives for the numbers of some inputs
//   load     { id, kind: "hub", files }   draw the page of a Hugging Face model: its script and worker come from `files`, and transformers.js from its CDN
//   spec     { spec }                draw the page again from a new app description; the model is not loaded again
//   selftest { id }                  a Hugging Face model: load it if it is not loaded, and ask it a question of its own
//   measure  { id }                  how long the model takes to load and to answer, on each back end
//   tests    { id }                  run the bundle's own sample inputs
//   entered  { id }                  what is typed into the page's form now
//   captured { id, blob, error }     the photo the Studio took when this page asked for one
// Messages to the Studio:
//   ready, mounted { id } (a Hugging Face page is drawn; its model may still be loading), loaded { id, backend, loadMs, parameterCount },
//   error { id?, message }, predicted { ms, backend }, measured { id, results }, tests { id, report }, selftest { id, report },
//   tensors { id, rows }, remote-opened { id, backend, parameterCount }, remote-result { id, value }, remote-closed { id },
//   entered { id, entered }, capture { id, kind }
(function () {
  "use strict";

  var CHANNEL = "dlway-preview";
  var root = document.getElementById("app");

  // This page must only ever run sandboxed, inside the Studio. Its response is sandboxed by a header, so a page opened on its own has an opaque
  // origin too; this is the second lock, and it also stops a page that is not framed from acting on a message.
  if (window.origin !== "null" || window.parent === window) {
    root.textContent = "This page is the preview frame of the Studio's Deployment screen.";
    return;
  }

  function send(message) {
    message.channel = CHANNEL;
    window.parent.postMessage(message, "*");
  }

  var handle = null;
  // A model opened to be asked about, with no page: what the Studio checks an ONNX model with.
  var remote = null;
  var REMOTE_METHODS = ["predictRaw", "predictZeros", "predictTensor", "predict", "runTests"];
  var hubMode = false;
  var files = null;
  var tfLoading = null;
  var captures = {};
  var captureCount = 0;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = src;
      script.onload = function () { resolve(script); };
      script.onerror = function () { reject(new Error("Could not load " + src.slice(0, 80))); };
      document.head.appendChild(script);
    });
  }

  // TensorFlow.js, from our own origin and only from the folder the Studio vendors it into. Its script wraps a "regenerator" shim in code that
  // falls back to evaluating a string when the first try fails, and a page that forbids eval (this one) makes that fallback throw. Naming the
  // global first keeps the first try from failing.
  function loadTensorFlow(file) {
    if (!/^tf-[0-9.]+\.min\.js$/.test(file)) return Promise.reject(new Error("The preview was asked for a TensorFlow.js file it does not serve."));
    if (window.tf) return Promise.resolve();
    if (!tfLoading) {
      window.regeneratorRuntime = undefined;
      tfLoading = loadScript(location.origin + "/deploy-runtime/vendor/" + file).catch(function (error) {
        tfLoading = null;
        throw error;
      });
    }
    return tfLoading;
  }

  // ONNX Runtime Web, the same way: its script from our own origin, and its engine (a loader module and the WebAssembly) from the two files the Studio hands over, because this frame
  // may not open a connection to the Studio. They are given to the library as blob addresses, which the policy of this page allows.
  var ortLoading = null;
  var ortSettings = null;
  function loadOrt(info) {
    if (!info || !/^ort-[0-9a-z.\-]+\.wasm\.min\.js$/.test(info.file)) return Promise.reject(new Error("The preview was asked for an ONNX Runtime file it does not serve."));
    if (!ortLoading) {
      ortLoading = loadScript(location.origin + "/deploy-runtime/vendor/" + info.file).catch(function (error) {
        ortLoading = null;
        throw error;
      });
    }
    return ortLoading.then(function () {
      if (!ortSettings && info.mjs && info.wasm) {
        ortSettings = {
          wasmPaths: {
            mjs: URL.createObjectURL(new Blob([info.mjs], { type: "text/javascript" })),
            wasm: URL.createObjectURL(new Blob([info.wasm], { type: "application/wasm" })),
          },
        };
      }
      if (!ortSettings) throw new Error("The preview was not given ONNX Runtime's engine files.");
      return ortSettings;
    });
  }

  function bytesOf(file) {
    if (typeof file === "string") return new TextEncoder().encode(file);
    return file instanceof Uint8Array ? file : new Uint8Array(file);
  }

  // The bundle's own runtime, as a script made from the files it was handed. A Hugging Face model's page has its own.
  function loadRuntime(path) {
    path = path || "runtime/dlway-runtime.js";
    var source = files[path];
    if (source === undefined) return Promise.reject(new Error("The bundle has no " + path + "."));
    var url = URL.createObjectURL(new Blob([bytesOf(source)], { type: "text/javascript" }));
    return loadScript(url).then(function (script) {
      URL.revokeObjectURL(url);
      script.remove();
    });
  }

  // The camera is not available to this frame (the browser withholds it from a sandboxed frame), so the Studio takes the photo and hands it over.
  function capture(kind) {
    return new Promise(function (resolve, reject) {
      var id = "c" + ++captureCount;
      captures[id] = { resolve: resolve, reject: reject };
      send({ type: "capture", id: id, kind: kind || "image" });
    });
  }

  // A Hugging Face model's page. Its model runs in a worker made from the bundle's own file, which imports transformers.js from its CDN; the frame has no browser cache,
  // and no microphone or camera, so those two are asked of the Studio.
  function loadHub(message) {
    files = message.files;
    hubMode = true;
    return loadRuntime("runtime/dlway-hub.js")
      .then(function () {
        if (handle) handle.destroy();
        handle = null;
        root.textContent = "";
        return window.DLWAYHub.mountHub(root, {
          files: files,
          capture: function (kind) { return capture(kind); },
          browserCache: false,
          reportHeight: false,
          onLoaded: function (info) { send({ type: "loaded", id: message.id, backend: info.backend, loadMs: info.loadMs, parameterCount: info.parameterCount }); },
          onPredict: function (info) { send({ type: "predicted", ms: info.ms, backend: info.backend }); },
        });
      })
      .then(function (app) {
        handle = app;
        send({ type: "mounted", id: message.id });
      });
  }

  function load(message) {
    if (message.kind === "hub") return loadHub(message);
    files = message.files;
    hubMode = false;
    var onnx = null;
    // The library the bundle's model runs on: ONNX Runtime for an ONNX file, TensorFlow.js otherwise.
    var library = message.library === "none" ? Promise.resolve() : message.ort ? loadOrt(message.ort).then(function (settings) { onnx = settings; }) : loadTensorFlow(message.tfFile);
    return library
      .then(function () { return loadRuntime(); })
      .then(function () {
        if (handle) handle.destroy();
        handle = null;
        root.textContent = "";
        return window.DLWAY.mountApp(root, {
          files: files,
          tf: message.ort ? undefined : window.tf,
          ort: message.ort ? window.ort : undefined,
          onnx: onnx || undefined,
          // The preview shows the usual engine: a page published with WebGPU tries it on the visitor's device, not here.
          webgpu: false,
          capture: function () { return capture("image"); },
          reportHeight: false,
          onLoaded: function (info) { send({ type: "loaded", id: message.id, backend: info.backend, loadMs: info.loadMs, parameterCount: info.parameterCount }); },
          onPredict: function (info) { send({ type: "predicted", ms: info.ms, backend: info.backend }); },
        });
      })
      .then(function (app) { handle = app; });
  }

  window.addEventListener("message", function (event) {
    // Only the Studio, which framed this page, may talk to it.
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.channel !== CHANNEL) return;
    var id = message.id;
    var fail = function (error) { send({ type: "error", id: id, message: error && error.message ? error.message : String(error) }); };

    switch (message.type) {
      case "load":
        load(message).catch(fail);
        break;
      case "spec":
        if (handle) handle.update(message.spec);
        break;
      case "measure":
        Promise.resolve()
          .then(function () {
            if (hubMode) throw new Error("A Hugging Face model is measured by asking it a question: use the check that runs it.");
            return window.DLWAY.measureBackends({ tf: window.tf, ort: window.ort, onnx: ortSettings || undefined, source: window.DLWAY.memorySource(files) });
          })
          .then(function (results) { send({ type: "measured", id: id, results: results }); })
          .catch(fail);
        break;
      case "selftest":
        Promise.resolve()
          .then(function () {
            if (!handle || !handle.selfTest) throw new Error("The page has not loaded yet.");
            return handle.selfTest();
          })
          .then(function (report) { send({ type: "selftest", id: id, report: report }); })
          .catch(fail);
        break;
      case "tests":
        Promise.resolve()
          .then(function () { return handle.model.runTests(); })
          .then(function (report) { send({ type: "tests", id: id, report: report }); })
          .catch(fail);
        break;
      case "tensors":
        Promise.resolve()
          .then(function () {
            if (!handle || !handle.model) throw new Error("The page has not loaded yet.");
            var rows = [];
            return message.cases.reduce(function (chain, one) {
              return chain.then(function () { return handle.model.predictTensor(one); }).then(function (row) { rows.push(row); });
            }, Promise.resolve()).then(function () { return rows; });
          })
          .then(function (rows) { send({ type: "tensors", id: id, rows: rows }); })
          .catch(fail);
        break;
      case "remote-open":
        // A bundle's ONNX model on ONNX Runtime Web, loaded to be asked about and not drawn.
        Promise.resolve()
          .then(function () {
            files = message.files;
            return loadOrt(message.ort).then(function (settings) { return loadRuntime().then(function () { return settings; }); });
          })
          .then(function (settings) {
            if (remote) remote.dispose();
            remote = null;
            return window.DLWAY.loadModel({ ort: window.ort, onnx: settings, source: window.DLWAY.memorySource(message.files) });
          })
          .then(function (model) {
            remote = model;
            send({ type: "remote-opened", id: id, backend: model.backend, parameterCount: model.parameterCount });
          })
          .catch(fail);
        break;
      case "remote-call":
        Promise.resolve()
          .then(function () {
            if (!remote) throw new Error("No model is open in this frame.");
            if (REMOTE_METHODS.indexOf(message.method) < 0) throw new Error("The frame was asked for something it does not do: " + message.method);
            return remote[message.method].apply(remote, message.args || []);
          })
          .then(function (value) { send({ type: "remote-result", id: id, value: value === undefined ? null : value }); })
          .catch(fail);
        break;
      case "remote-close":
        if (remote) remote.dispose();
        remote = null;
        send({ type: "remote-closed", id: id });
        break;
      case "entered":
        if (handle) send({ type: "entered", id: id, entered: handle.entered() });
        else fail(new Error("The page has not loaded yet."));
        break;
      case "captured": {
        var waiting = captures[id];
        delete captures[id];
        if (waiting && message.error) waiting.reject(new Error(message.error));
        else if (waiting) waiting.resolve(message.blob || null);
        break;
      }
    }
  });

  window.addEventListener("error", function (event) { send({ type: "error", message: event.message || "An error in the preview." }); });
  window.addEventListener("unhandledrejection", function (event) { send({ type: "error", message: event.reason && event.reason.message ? event.reason.message : String(event.reason) }); });

  send({ type: "ready" });
})();
