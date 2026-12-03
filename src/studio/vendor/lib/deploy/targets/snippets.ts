// Code a developer can paste: the model loaded and asked a question, in plain JavaScript and in React, Vue and Svelte. Each uses the input
// the model itself starts with, so the snippet runs as it is.

import type { BundleManifest } from "../bundle/manifest";
import type { SignatureInput } from "../signature/types";
import { libraryOfManifest } from "./library";

export interface Snippet {
  id: "js" | "react" | "vue" | "svelte";
  label: string;
  language: string;
  code: string;
}

/** A JavaScript expression for an input the model accepts: the starting row of a table, a short text, or a placeholder. */
export function exampleInputCode(input: SignatureInput): string {
  switch (input.kind) {
    case "tabular": {
      const entries = input.fields.map((f) => {
        const value = f.default ?? (f.min !== undefined && f.max !== undefined ? Math.round(((f.min + f.max) / 2) * 1e4) / 1e4 : f.type === "boolean" ? false : (f.options?.[0] ?? 0));
        return `${JSON.stringify(f.name)}: ${JSON.stringify(value)}`;
      });
      return `{ ${entries.join(", ")} }`;
    }
    case "text":
      return '"a sentence to read"';
    case "encoded":
      return input.source === "text" ? '"a sentence to read"' : "pictureBlob";
    case "image":
      return "pictureBlob /* a Blob from an <input type=file>, or an <img> or <canvas> */";
    case "tensor":
      return `{ tensor: [/* ${input.shape.reduce((a, b) => a * b, 1)} numbers */], shape: ${JSON.stringify(input.shape)} }`;
    case "audio":
      return "audio";
  }
}

/** How the first answer is read, by what the first output is. */
function readAnswer(manifest: BundleManifest, variable: string): string {
  const output = manifest.signature.outputs[0];
  const key = JSON.stringify(output?.name ?? "output");
  if (output?.kind === "classes" || output?.kind === "binary") return `${variable}[${key}].label + " (" + (${variable}[${key}].confidence * 100).toFixed(1) + "%)"`;
  if (output?.kind === "number") return `${variable}[${key}].value`;
  return `${variable}[${key}]`;
}

/** The snippets for a bundle published at `url` (a folder address, or "./" for the folder itself). */
export function snippets(manifest: BundleManifest, url = "./"): Snippet[] {
  const input = exampleInputCode(manifest.signature.input);
  const library = libraryOfManifest(manifest);
  const load = library.id === "none" ? `load(${JSON.stringify(url)})` : `load(${JSON.stringify(url)}, { ${library.global} })`;
  const imports = [library.importLine, 'import { load } from "./runtime/dlway-runtime.mjs";'].filter(Boolean);
  return [
    {
      id: "js",
      label: "JavaScript",
      language: "javascript",
      code: [...imports, "", `const model = await ${load};`, `const answer = await model.predict(${input});`, `console.log(${readAnswer(manifest, "answer")});`, ""].join("\n"),
    },
    {
      id: "react",
      label: "React",
      language: "jsx",
      code: [
        'import { useEffect, useState } from "react";',
        ...imports,
        "",
        "export function Prediction() {",
        '  const [text, setText] = useState("Loading the model…");',
        "  useEffect(() => {",
        `    ${load}`,
        `      .then((model) => model.predict(${input}))`,
        `      .then((answer) => setText(String(${readAnswer(manifest, "answer")})))`,
        "      .catch((error) => setText(error.message));",
        "  }, []);",
        "  return <p>{text}</p>;",
        "}",
        "",
      ].join("\n"),
    },
    {
      id: "vue",
      label: "Vue",
      language: "vue",
      code: [
        '<script setup lang="ts">',
        'import { ref, onMounted } from "vue";',
        ...imports,
        "",
        'const text = ref("Loading the model…");',
        "onMounted(async () => {",
        "  try {",
        `    const model = await ${load};`,
        `    const answer = await model.predict(${input});`,
        `    text.value = String(${readAnswer(manifest, "answer")});`,
        "  } catch (error) {",
        "    text.value = (error as Error).message;",
        "  }",
        "});",
        "</script>",
        "",
        "<template><p>{{ text }}</p></template>",
        "",
      ].join("\n"),
    },
    {
      id: "svelte",
      label: "Svelte",
      language: "svelte",
      code: [
        '<script lang="ts">',
        '  import { onMount } from "svelte";',
        ...imports.map((line) => `  ${line}`),
        "",
        '  let text = "Loading the model…";',
        "  onMount(async () => {",
        "    try {",
        `      const model = await ${load};`,
        `      const answer = await model.predict(${input});`,
        `      text = String(${readAnswer(manifest, "answer")});`,
        "    } catch (error) {",
        "      text = (error as Error).message;",
        "    }",
        "  });",
        "</script>",
        "",
        "<p>{text}</p>",
        "",
      ].join("\n"),
    },
  ];
}
