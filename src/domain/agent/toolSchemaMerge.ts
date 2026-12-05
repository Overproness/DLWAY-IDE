// A tool's input schema from the component that runs it (exact, but often without descriptions), with the
// descriptions the IDE wrote for the same fields filled in (docs/native-port/14 step 4: the Studio's tools).

export interface JsonSchemaObject {
    type: 'object';
    properties: Record<string, { description?: string; [key: string]: unknown }>;
    required?: string[];
    [key: string]: unknown;
}

/** `exact` without its `$schema`, each property described as in `hints` where it says nothing itself. */
export function mergeToolSchema(exact: Record<string, unknown>, hints: JsonSchemaObject): JsonSchemaObject {
    const { $schema: _ignored, ...rest } = exact;
    const properties: JsonSchemaObject['properties'] = { ...((rest.properties as JsonSchemaObject['properties'] | undefined) ?? {}) };
    for (const [key, value] of Object.entries(properties)) {
        const hint = hints.properties[key]?.description;
        if (hint && !value.description) properties[key] = { ...value, description: hint };
    }
    return { ...rest, type: 'object', properties };
}
