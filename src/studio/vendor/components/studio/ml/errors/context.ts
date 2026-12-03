// What every part of an error analysis needs to know: the project (for what is saved from it) and the model that can answer "Why?".

import { createContext } from "react";

export interface ErrorsContextValue {
  projectId: string;
  /** The model whose answers are on show, when it is one that can be explained: its rows get a "Why?". */
  explainModelId: string | null;
  /** How it is explained: a table model by its columns, a head on a text encoder by its words. */
  explainKind: "table" | "text" | "image";
}

export const ErrorsContext = createContext<ErrorsContextValue>({ projectId: "", explainModelId: null, explainKind: "table" });
