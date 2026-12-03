// The names of the project's pipelines, remembered so a "Run Pipeline" step can say WHICH pipeline it runs on the canvas —
// a step's settings hold only the other pipeline's id, and looking a name up is asynchronous while a node's summary is
// drawn synchronously. Filled whenever the editor or the step's settings load the project's pipelines.

const names = new Map<string, string>();

export function rememberPipelineNames(definitions: { id: string; name: string }[]): void {
  for (const definition of definitions) names.set(definition.id, definition.name);
}

export function pipelineNameOf(definitionId: string | undefined): string | undefined {
  return definitionId ? names.get(definitionId) : undefined;
}
