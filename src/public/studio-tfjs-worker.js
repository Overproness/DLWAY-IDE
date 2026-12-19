// The desktop's TF.js worker: the web's own worker (tfjs-worker.js, loaded unchanged below), reading the project's
// stored files where the desktop keeps them.
//
// The web worker reads an image dataset's pictures from the origin-private file system (`dlway/projects/<id>/blobs`).
// The desktop keeps a project's blobs in its folder (`<project>/.dlway/store/projects/<id>/blobs`, see
// src/studio/desktop/overrides/lib/desktop/storageRoot.ts), which a worker cannot reach through Tauri; without this,
// training on an image dataset with TF.js stopped at "NotFoundError: A requested file or directory could not be
// found". Here the worker's `dlway` folder of the origin-private file system is the project's store instead, read
// through Tauri's asset protocol (read-only). The Studio frame says where the store is on a BroadcastChannel
// (src/studio/desktop/host/workerStore.ts), asked again each time, so a worker outlives a change of project.
// Everything else (the worker's own files) stays in the origin-private file system.
(() => {
  const CHANNEL = "dlway-studio-store";
  const ASK_TIMEOUT_MS = 3000;

  /** The store's path and the asset protocol's base, from the Studio frame; null without an open project. */
  function askStore() {
    return new Promise((resolve) => {
      let channel;
      try {
        channel = new BroadcastChannel(CHANNEL);
      } catch {
        resolve(null);
        return;
      }
      const done = (value) => {
        clearTimeout(timer);
        channel.close();
        resolve(value);
      };
      const timer = setTimeout(() => done(null), ASK_TIMEOUT_MS);
      channel.onmessage = (event) => {
        if (event.data && event.data.kind === "store") done(event.data.store ? event.data : null);
      };
      channel.postMessage({ kind: "ask" });
    });
  }

  const notFound = (name) => new DOMException(`${name} was not found in the project's store.`, "NotFoundError");
  const readOnly = () => new DOMException("The project's store is read-only in this worker.", "NoModificationAllowedError");

  function storeFile(where, path, name) {
    return {
      kind: "file",
      name,
      async getFile() {
        const response = await fetch(where.assetBase + encodeURIComponent(path));
        if (!response.ok) throw notFound(name);
        const blob = await response.blob();
        return new File([blob], name, { type: blob.type });
      },
      async createWritable() {
        throw readOnly();
      },
    };
  }

  function storeFolder(where, path, name) {
    return {
      kind: "directory",
      name,
      async getDirectoryHandle(child, options) {
        if (options && options.create) throw readOnly();
        return storeFolder(where, `${path}/${child}`, child);
      },
      async getFileHandle(child, options) {
        if (options && options.create) throw readOnly();
        return storeFile(where, `${path}/${child}`, child);
      },
    };
  }

  const storage = self.navigator && self.navigator.storage;
  if (!storage || typeof storage.getDirectory !== "function") return;
  const ownRoot = storage.getDirectory.bind(storage);
  storage.getDirectory = async () => {
    const root = await ownRoot();
    return new Proxy(root, {
      get(target, property) {
        if (property === "getDirectoryHandle") {
          return async (name, options) => {
            if (name === "dlway") {
              const where = await askStore();
              if (where) return storeFolder(where, where.store, name);
            }
            return target.getDirectoryHandle(name, options);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
})();

// The web worker words a few messages for the desktop app when it knows it runs in one ("this browser" is DLWAY here).
self.__dlwayDesktop = true;
importScripts(`/tfjs-worker.js${self.location.search}`);
