// Every function the interpreter knows, by upper-case name.

import type { Fn } from "../interp";
import { AGGREGATE } from "./aggregate";
import { DATETIME } from "./datetime";
import { FILTER_FUNCTIONS } from "./filter";
import { HIERARCHY_FUNCTIONS } from "./hierarchy";
import { LOGICAL } from "./logical";
import { MATH } from "./math";
import { TABLE_FUNCS } from "./table";
import { TEXT_FUNCTIONS } from "./text";
import { TIME_FUNCTIONS } from "./time";
import { WINDOW_FUNCTIONS } from "./window";

export const FUNCTIONS: Record<string, Fn> = {
  ...LOGICAL,
  ...MATH,
  ...TEXT_FUNCTIONS,
  ...DATETIME,
  ...AGGREGATE,
  ...FILTER_FUNCTIONS,
  ...TABLE_FUNCS,
  ...TIME_FUNCTIONS,
  ...HIERARCHY_FUNCTIONS,
  ...WINDOW_FUNCTIONS,
};

/** Functions that give a table, which tells CALCULATE to read an argument as a filter table rather than a condition. */
export const TABLE_FUNCTIONS = new Set<string>([
  "ALL", "ALLEXCEPT", "ALLNOBLANKROW", "ALLSELECTED", "VALUES", "DISTINCT", "FILTER", "ADDCOLUMNS", "SELECTCOLUMNS", "SUMMARIZE", "SUMMARIZECOLUMNS", "GROUPBY", "TOPN", "SAMPLE", "UNION", "INTERSECT",
  "EXCEPT", "CROSSJOIN", "NATURALINNERJOIN", "NATURALLEFTOUTERJOIN", "GENERATE", "GENERATEALL", "GENERATESERIES", "ROW", "DATATABLE", "CALENDAR", "CALENDARAUTO", "RELATEDTABLE",
  "CALCULATETABLE", "TREATAS", "CURRENTGROUP", "ADDMISSINGITEMS", "OFFSET", "INDEX", "WINDOW",
  ...Object.keys(TIME_FUNCTIONS).filter((n) => !/^(TOTAL|CLOSINGBALANCE|OPENINGBALANCE|FIRSTNONBLANKVALUE|LASTNONBLANKVALUE)/.test(n)),
]);

/** Functions that only change the filter context and are read as such inside CALCULATE. */
export const MODIFIER_FUNCTIONS = new Set<string>(["REMOVEFILTERS", "USERELATIONSHIP", "CROSSFILTER", "KEEPFILTERS"]);
