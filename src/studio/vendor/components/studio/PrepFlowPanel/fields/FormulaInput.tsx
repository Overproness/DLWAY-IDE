"use client";
import { FormulaEditor } from "../../formula/FormulaEditor";
import { useSchemaColumnInfo, useSchemaSampleRows } from "../../schema/SchemaContext";

interface FormulaInputProps {
  value: string;
  onChange: (value: string) => void;
}

/** The derive-column formula box. Columns come from the step's input schema, so suggestions are
 *  the columns the formula can actually use. The syntax is the dashboard's calculated-field
 *  language, see lib/formula/catalog.ts for the functions. */
export function FormulaInput({ value, onChange }: FormulaInputProps) {
  const columns = useSchemaColumnInfo();
  const sampleRows = useSchemaSampleRows();
  return <FormulaEditor value={value ?? ""} onChange={onChange} columns={columns} sampleRows={sampleRows} placeholder="e.g. [price] * [quantity]" />;
}
