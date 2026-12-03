// The Python targets: a Streamlit app, a Gradio app, a REST API with a Dockerfile, and a notebook. Each is the bundle's model with the Python runtime beside it and one thin file
// that reads the model's signature and the page's description, so what a visitor sees in Python is what a visitor sees on the web page.

import type { BuiltBundle } from "../../bundle/build";
import type { BundleFile } from "../../bundle/files";
import type { PythonRuntimeFiles } from "../../bundle/runtimeFiles";
import { apiFiles } from "./api";
import { PYTHON_TARGETS, pythonSupport, type PythonTargetId } from "./common";
import { gradioFiles } from "./gradio";
import { notebookFiles } from "./notebook";
import { readmeFor } from "./readme";
import { streamlitFiles } from "./streamlit";
import { pyFile } from "./common";

export { PYTHON_TARGETS, pythonSupport, type PythonSupport, type PythonTargetId } from "./common";
export { PYTHON_PINS } from "./pins";

/** The files of one Python target. Throws when the model cannot run in Python, saying why. */
export function pythonTargetFiles(id: PythonTargetId, bundle: BuiltBundle, runtime: PythonRuntimeFiles): BundleFile[] {
  const support = pythonSupport(bundle.manifest.signature);
  if (!support.ok) throw new Error(support.reason);
  switch (id) {
    case "streamlit":
      return streamlitFiles(bundle, runtime);
    case "gradio":
      return gradioFiles(bundle, runtime);
    case "api":
      return apiFiles(bundle, runtime);
    case "notebook": {
      const files = notebookFiles(bundle, runtime);
      return [...files, pyFile("README.md", readmeFor("notebook", bundle))].sort((a, b) => (a.path < b.path ? -1 : 1));
    }
  }
}

export const isPythonTarget = (id: string): id is PythonTargetId => PYTHON_TARGETS.some((t) => t.id === id);
