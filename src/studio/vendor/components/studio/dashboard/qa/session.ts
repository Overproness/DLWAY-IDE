// dashboard/qa/session.ts
// One question asked of the rows of a dataset, from the reading to the answer: what the question was taken to mean, the SQL it comes to, the numbers, and the answer in words with its citations.
import { describeAnswer, type QaAnswer } from "./answer";
import { parseQuestion, type ParseOptions } from "./parse";
import { runOnRecords, toSql } from "./run";
import type { QaParse, QaQuery, QaResult, QaSchema } from "./types";

export interface QaOutcome {
  question: string;
  parse: QaParse;
  query: QaQuery | null;
  sql: string | null;
  result: QaResult | null;
  answer: QaAnswer | null;
}

export function askRecords(question: string, schema: QaSchema, records: readonly Record<string, unknown>[], options: ParseOptions = {}): QaOutcome {
  const parse = parseQuestion(question, schema, options);
  if (!parse.ok) return { question, parse, query: null, sql: null, result: null, answer: null };
  const now = options.now ?? new Date();
  const sql = toSql(parse.query, schema, now);
  const result = runOnRecords(parse.query, schema, records, now);
  return { question, parse, query: parse.query, sql, result, answer: describeAnswer(parse.query, result, sql) };
}
