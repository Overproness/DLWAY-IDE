// Re-exports the surface-agnostic schema hooks (see components/studio/schema/SchemaContext.tsx)
// under their original path so the 6 field components that import from "./useSchemaColumns"
// don't need to change. The hooks themselves no longer touch usePrepFlowStore directly —
// PrepFlowSchemaBridge.tsx supplies the SchemaContext value from the store instead.
export { useSchemaColumnNames, useSchemaRightColumnNames } from "../../schema/SchemaContext";
