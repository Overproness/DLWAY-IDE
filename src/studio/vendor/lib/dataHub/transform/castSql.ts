// The SQL for a Data type change to true/false, shared by the recipe folder (compileSql.ts) and the schema editor's "what would this convert"
// preview (schema/typeConversion.ts) so the two can't drift from each other or from the JavaScript tool (castType.ts, through
// ml/preprocessing/booleanWords.ts, the same word lists). Heavy-import-free.

import { FALSE_WORDS, TRUE_WORDS } from "../../ml/preprocessing/booleanWords";
import { quoteLiteral } from "../engine/sql";

/** TRUE for yes / y / t / 1 / on / true (any case, spaces ignored, "1.0" too), FALSE for the opposites, and NULL for anything else, which is what
 *  the tool counts as a value that couldn't be converted. A cell that is already NULL stays NULL. */
export function booleanCastSql(identSql: string): string {
  const text = `lower(trim(CAST(${identSql} AS VARCHAR)))`;
  const list = (words: readonly string[]) => words.map(quoteLiteral).join(", ");
  return (
    `(CASE WHEN ${text} IN (${list(TRUE_WORDS)}) THEN TRUE ` +
    `WHEN ${text} IN (${list(FALSE_WORDS)}) THEN FALSE ` +
    `WHEN TRY_CAST(${text} AS DOUBLE) = 1 THEN TRUE ` +
    `WHEN TRY_CAST(${text} AS DOUBLE) = 0 THEN FALSE ` +
    `ELSE NULL END)`
  );
}
