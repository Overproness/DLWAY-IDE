// What a bundle says about itself: `dlway.json`, at the root of every bundle. The runtime reads it to find the model and
// its signature; the check engine reads it to find the test cases. Deliberately free of timestamps and run ids, so the
// same model built the same way always has the same manifest, and so the same hash.
//
// Types only: the runtime that ships in a bundle imports this file.

import type { ModelSignature } from "../signature/types";

export const BUNDLE_FORMAT_VERSION = 1 as const;

/** The file at the root of a bundle that holds this manifest. */
export const MANIFEST_PATH = "dlway.json";

export interface BundleFileEntry {
  /** Path inside the bundle, with forward slashes. */
  path: string;
  size: number;
  /** "sha256-<hex>" of the file's bytes. */
  hash: string;
}

/** One input or output of an ONNX model, as the file declares it. */
export interface OnnxPortInfo {
  name: string;
  /** "float" is a 32-bit float, "int32" and "int64" whole numbers (what a text model's ids are). */
  type: "float" | "int32" | "int64";
  /** The shape in the Keras model; null is a size left open (the batch). */
  shape: (number | null)[];
}

/** The model of a bundle: TF.js layers files, one ONNX file, or a classical model as JSON. */
export type BundleModel =
  | {
      /** A classical model, as the Studio saves it; the runtime scores it with no library. */
      format: "classical";
      /** Path of the model file inside the bundle. */
      url: string;
      name: string;
      algorithm: string;
    }
  | {
      /** Standard TF.js layers format: loadable with `tf.loadLayersModel` without DLWAY. */
      format: "tfjs-layers";
      /** Path of the model's `model.json` inside the bundle. */
      url: string;
      /** The model's own name. */
      name: string;
    }
  | {
      /** An ONNX file, written by DLWAY's exporter from the same layers and weights, and held to TF.js's numbers before it was offered. */
      format: "onnx";
      /** Path of the `.onnx` file inside the bundle. */
      url: string;
      name: string;
      onnx: {
        opset: number;
        /** Which version of DLWAY's exporter wrote the file. */
        exporter: string;
        /** How many numbers the model holds, which is what the TF.js model counts too. */
        parameters: number;
        inputs: OnnxPortInfo[];
        outputs: OnnxPortInfo[];
      };
    };

/** A WebGPU build of the model's library: a page that was published with WebGPU loads it where the visitor's browser has WebGPU, and keeps the usual library everywhere else. */
export interface GpuEngine {
  url: string;
  integrity: string;
}

/** What runs the model: which library the page loads, and the hash its script tag is held to. */
export type BundleRuntime =
  | {
      version: string;
      /** A classical model: scored by the runtime itself. */
      backend: "classical";
    }
  | {
      /** Which build of the DLWAY runtime the bundle carries. */
      version: string;
      backend: "tfjs";
      /** The TF.js the bundle's page loads, and the hash its script tag is held to. */
      tfjs: { version: string; url: string; integrity: string };
      /** Present when the deployment asked for WebGPU: TF.js's WebGPU back end, loaded beside TF.js where the browser has WebGPU. */
      webgpu?: GpuEngine;
    }
  | {
      version: string;
      backend: "onnx";
      /** The ONNX Runtime Web the bundle's page loads, and the hash its script tag is held to. (The library fetches its own engine, the WebAssembly, from the folder the script is in.) */
      onnx: { version: string; url: string; integrity: string };
      /** Present when the deployment asked for WebGPU: ONNX Runtime's WebGPU build, loaded in place of the WebAssembly one where the browser has WebGPU. */
      webgpu?: GpuEngine;
    };

export interface BundleManifest {
  formatVersion: typeof BUNDLE_FORMAT_VERSION;
  kind: "dlway-bundle";
  /** What the bundle is called (a page title, a file name stem). */
  name: string;
  model: BundleModel;
  signature: ModelSignature;
  runtime: BundleRuntime;
  /** The sample inputs, with the outputs the Studio got for them, that any copy of the bundle must reproduce. */
  tests?: { url: string; count: number };
  /** Every file but this one. */
  files: BundleFileEntry[];
}

/** One sample the Studio ran, for a copy of the bundle to run again. */
export type BundleTestCase =
  /** A table row, by field name. */
  | { kind: "values"; label: string; values: Record<string, number | string | boolean>; expected: number[][] }
  /** A text. */
  | { kind: "text"; label: string; text: string; expected: number[][] }
  /** A small picture, as the bytes of its red, green, blue and alpha values (base64), which a picture model scales to its own size. */
  | { kind: "pixels"; label: string; width: number; height: number; data: string; expected: number[][] }
  /** Zeros through the model's own input, for a model a person cannot make a sample for (encoded inputs). */
  | { kind: "zeros"; label: string; shape: number[]; expected: number[][] };

export interface BundleTestFile {
  formatVersion: 1;
  /** How far a copy's answer may be from the expected one: `abs + rel × |expected|`. A GPU may round differently from a CPU. */
  tolerance: { abs: number; rel: number };
  cases: BundleTestCase[];
}
