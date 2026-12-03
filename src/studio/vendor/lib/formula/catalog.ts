// The functions a formula can call, described for people: what each one is for, what it takes and
// an example. The formula editor's suggestions, the signature hint and the Formulas window all read
// from this one list. components/studio/dashboard/calculatedFields.ts is the engine that runs them,
// and a test keeps the two in step.
import { canonicalFunctionName } from "@/lib/formula/engine";
import { EXTRA_CATALOG } from "./catalogExtra";

export type FormulaCategory = "math" | "text" | "date" | "logic" | "column" | "rows" | "stats" | "finance";

export const FORMULA_CATEGORIES: { id: FormulaCategory; label: string; hint: string }[] = [
  { id: "math", label: "Math", hint: "Work out a number from other numbers, one row at a time." },
  { id: "text", label: "Text", hint: "Cut, join and compare text." },
  { id: "date", label: "Date and time", hint: "Take a date apart, move it, or count the time between two." },
  { id: "logic", label: "Logic", hint: "Choose a value by a condition, or deal with empty cells." },
  { id: "column", label: "Whole column", hint: "Summarise every row of a column into one number." },
  { id: "rows", label: "Across rows", hint: "Compare a row with the others: rank it, add up to it, look at the row before. Add OVER ([column]) to do it within each group." },
  { id: "stats", label: "Statistics", hint: "Distributions and probabilities: the normal, t, chi-square, F, binomial and more, with their inverses." },
  { id: "finance", label: "Financial", hint: "Loans, annuities, depreciation and cash flows: PMT, FV, NPV, IRR and the like." },
];

export type ArgKind =
  /** A column in the dataset, written [Column]. */
  | "column"
  /** Anything: a column, a number, a piece of text or another formula. */
  | "any"
  | "number"
  | "text"
  | "condition";

export interface FormulaArg {
  name: string;
  kind: ArgKind;
  optional?: boolean;
  /** The last argument can be repeated: CONCAT(a, b, c, ...). */
  repeat?: boolean;
  hint?: string;
}

export interface FormulaFunction {
  name: string;
  category: FormulaCategory;
  args: FormulaArg[];
  summary: string;
  /** A complete formula using this function, shown in the Formulas window. */
  example: string;
  /** What the example gives, for the first row of an imagined table. */
  exampleResult?: string;
  /** Other names people look for it by. */
  aliases?: string[];
}

const a = (name: string, kind: ArgKind = "any", extra: Partial<FormulaArg> = {}): FormulaArg => ({ name, kind, ...extra });

export const FORMULA_FUNCTIONS: FormulaFunction[] = [
  // Math
  { name: "ABS", category: "math", args: [a("number", "number")], summary: "The number without its sign, so -5 becomes 5.", example: "ABS([change])", exampleResult: "ABS(-5) is 5" },
  { name: "ROUND", category: "math", args: [a("number", "number"), a("decimals", "number", { optional: true, hint: "Decimal places. Leave out for a whole number." })], summary: "Round a number to a number of decimal places.", example: "ROUND([price] * 1.2, 2)", exampleResult: "ROUND(3.14159, 2) is 3.14" },
  { name: "FLOOR", category: "math", args: [a("number", "number")], summary: "Round down to the nearest whole number.", example: "FLOOR([age])", exampleResult: "FLOOR(4.9) is 4" },
  { name: "CEIL", category: "math", args: [a("number", "number")], summary: "Round up to the nearest whole number.", example: "CEIL([hours])", exampleResult: "CEIL(4.1) is 5", aliases: ["CEILING"] },
  { name: "SQRT", category: "math", args: [a("number", "number")], summary: "The square root of a number.", example: "SQRT([area])", exampleResult: "SQRT(16) is 4" },
  { name: "POWER", category: "math", args: [a("base", "number"), a("exponent", "number")], summary: "Raise a number to a power.", example: "POWER([side], 2)", exampleResult: "POWER(3, 2) is 9", aliases: ["POW", "EXPONENT"] },
  { name: "EXP", category: "math", args: [a("number", "number")], summary: "e raised to a power.", example: "EXP([rate])", exampleResult: "EXP(0) is 1" },
  { name: "LN", category: "math", args: [a("number", "number")], summary: "The natural logarithm. Empty for zero or negative numbers.", example: "LN([income])", exampleResult: "LN(1) is 0" },
  { name: "RAND", category: "math", args: [], summary: "A number from 0 up to (not including) 1. The same row gives the same number every time, so a preview matches what is saved.", example: "RAND()", exampleResult: "0.4217 on one row, 0.9031 on the next", aliases: ["RANDOM"] },
  { name: "RANDBETWEEN", category: "math", args: [a("low", "number"), a("high", "number")], summary: "A whole number from low to high, both included. Repeatable like RAND.", example: "RANDBETWEEN(1, 6)", exampleResult: "A die roll for each row" },
  { name: "SIGN", category: "math", args: [a("number", "number")], summary: "-1 for a negative number, 0 for zero, 1 for a positive number.", example: "SIGN([profit])", exampleResult: "SIGN(-8) is -1" },
  { name: "MIN", category: "math", args: [a("a", "number"), a("b", "number", { repeat: true })], summary: "The smallest of several values in the same row. With one column, the smallest value in that whole column.", example: "MIN([price], [cap])", exampleResult: "MIN(4, 9) is 4", aliases: ["SMALLEST", "LEAST"] },
  { name: "MAX", category: "math", args: [a("a", "number"), a("b", "number", { repeat: true })], summary: "The largest of several values in the same row. With one column, the largest value in that whole column.", example: "MAX([score], 0)", exampleResult: "MAX(4, 9) is 9", aliases: ["LARGEST", "GREATEST"] },

  { name: "ADD", category: "math", args: [a("a", "number"), a("b", "number")], summary: "Add two numbers, the same as a + b. An empty cell gives an empty result.", example: "ADD([price], [discount])", exampleResult: "ADD(2, 3) is 5" },
  { name: "SUBTRACT", category: "math", args: [a("a", "number"), a("b", "number")], summary: "Take the second number from the first, the same as a - b.", example: "SUBTRACT([sales], [profit])", exampleResult: "SUBTRACT(2, 3) is -1" },
  { name: "MULTIPLY", category: "math", args: [a("a", "number"), a("b", "number")], summary: "Multiply two numbers, the same as a * b.", example: "MULTIPLY([price], [quantity])", exampleResult: "MULTIPLY(4, 2.5) is 10", aliases: ["TIMES"] },
  { name: "DIVIDE", category: "math", args: [a("number", "number"), a("divisor", "number"), a("if zero", "any", { optional: true, hint: "What to give when the divisor is 0 or empty. Leave out for an empty cell." })], summary: "Divide, without the error: an empty cell (or the value you choose) when the divisor is 0 or empty. Safer than a / b for a rate.", example: "DIVIDE([profit], [sales], 0)", exampleResult: "DIVIDE(10, 0, 0) is 0", aliases: ["RATIO", "SAFE DIVIDE"] },
  { name: "MOD", category: "math", args: [a("number", "number"), a("divisor", "number")], summary: "The remainder after dividing. The result has the sign of the divisor.", example: "MOD([age], 2)", exampleResult: "MOD(7, 3) is 1", aliases: ["REMAINDER", "MODULO"] },
  { name: "QUOTIENT", category: "math", args: [a("number", "number"), a("divisor", "number")], summary: "The whole-number part of a division, dropping the remainder.", example: "QUOTIENT([hours], 24)", exampleResult: "QUOTIENT(7, 2) is 3" },
  { name: "INT", category: "math", args: [a("number", "number")], summary: "Round down to the nearest whole number, so -4.2 becomes -5.", example: "INT([age])", exampleResult: "INT(4.9) is 4" },
  { name: "TRUNC", category: "math", args: [a("number", "number"), a("decimals", "number", { optional: true })], summary: "Cut a number off after some decimal places, without rounding.", example: "TRUNC([price], 1)", exampleResult: "TRUNC(-3.9) is -3", aliases: ["TRUNCATE"] },
  { name: "ROUNDUP", category: "math", args: [a("number", "number"), a("decimals", "number", { optional: true })], summary: "Round away from zero to a number of decimal places.", example: "ROUNDUP([price], 2)", exampleResult: "ROUNDUP(3.141, 2) is 3.15" },
  { name: "ROUNDDOWN", category: "math", args: [a("number", "number"), a("decimals", "number", { optional: true })], summary: "Round toward zero to a number of decimal places.", example: "ROUNDDOWN([price], 2)", exampleResult: "ROUNDDOWN(3.149, 2) is 3.14" },
  { name: "MROUND", category: "math", args: [a("number", "number"), a("multiple", "number")], summary: "Round to the nearest multiple, such as 5 or 0.25.", example: "MROUND([price], 5)", exampleResult: "MROUND(10, 3) is 9" },
  { name: "LOG", category: "math", args: [a("number", "number"), a("base", "number", { optional: true, hint: "Leave out for base 10." })], summary: "The logarithm of a number. Base 10 unless you give a base. Empty for zero or negative numbers.", example: "LOG([income], 2)", exampleResult: "LOG(8, 2) is 3" },
  { name: "LOG10", category: "math", args: [a("number", "number")], summary: "The base 10 logarithm.", example: "LOG10([income])", exampleResult: "LOG10(1000) is 3" },
  { name: "LOG2", category: "math", args: [a("number", "number")], summary: "The base 2 logarithm.", example: "LOG2([income])", exampleResult: "LOG2(8) is 3" },
  { name: "PI", category: "math", args: [], summary: "The number pi, 3.14159...", example: "PI() * POWER([side], 2)", exampleResult: "PI() is 3.14159" },
  { name: "SIN", category: "math", args: [a("angle", "number", { hint: "In radians." })], summary: "The sine of an angle in radians.", example: "SIN([change])", exampleResult: "SIN(0) is 0" },
  { name: "COS", category: "math", args: [a("angle", "number", { hint: "In radians." })], summary: "The cosine of an angle in radians.", example: "COS([change])", exampleResult: "COS(0) is 1" },
  { name: "TAN", category: "math", args: [a("angle", "number", { hint: "In radians." })], summary: "The tangent of an angle in radians.", example: "TAN([change])", exampleResult: "TAN(0) is 0" },
  { name: "BIN", category: "math", args: [a("number", "number"), a("size", "number", { hint: "How wide each bin is: 6 gives 0–5, 6–11, 12–17." }), a("start", "number", { optional: true, hint: "Where the first bin begins. Leave out for 0." }), a("label", "text", { optional: true, hint: "\"range\" (0–5), \"to\" (0 to <6) or \"start\" (0). Leave out to choose by the numbers." }), a("last", "number", { optional: true, hint: "The largest value there is, which belongs in the last bin instead of one of its own. Used by bins made by number of bins." })], summary: "The name of the group of equal width a number falls in, so tenures become 0–5, 6–11, 12–17. Use it as a chart's category. Bins sort in their own order.", example: "BIN([age], 10)", exampleResult: "BIN(14, 6) is 12–17", aliases: ["BUCKET", "GROUP", "HISTOGRAM"] },
  { name: "CLAMP", category: "math", args: [a("number", "number"), a("lowest", "number"), a("highest", "number")], summary: "Keep a number between a lowest and a highest value.", example: "CLAMP([score], 0, 100)", exampleResult: "CLAMP(15, 0, 10) is 10", aliases: ["LIMIT"] },

  // Text
  { name: "LEN", category: "text", args: [a("text", "text")], summary: "How many characters a piece of text has.", example: "LEN([name])", exampleResult: "LEN(\"hello\") is 5", aliases: ["LENGTH"] },
  { name: "UPPER", category: "text", args: [a("text", "text")], summary: "Make text capital letters.", example: "UPPER([country])", exampleResult: "UPPER(\"pk\") is PK" },
  { name: "LOWER", category: "text", args: [a("text", "text")], summary: "Make text small letters.", example: "LOWER([email])", exampleResult: "LOWER(\"AB\") is ab" },
  { name: "TRIM", category: "text", args: [a("text", "text"), a("mode", "text", { optional: true, hint: "all (the default) also turns a run of spaces inside into one, as Excel does; ends takes only the spaces at the start and end, as SQL and pandas do." })], summary: "Remove spaces from the start and end of text, and make a run of spaces inside one.", example: "TRIM([city])", exampleResult: "TRIM(\"  Lahore \") is Lahore; TRIM(\"a  b\", \"ends\") keeps both spaces" },
  { name: "LEFT", category: "text", args: [a("text", "text"), a("count", "number")], summary: "The first characters of text.", example: "LEFT([code], 3)", exampleResult: "LEFT(\"PAK-12\", 3) is PAK" },
  { name: "RIGHT", category: "text", args: [a("text", "text"), a("count", "number")], summary: "The last characters of text.", example: "RIGHT([code], 2)", exampleResult: "RIGHT(\"PAK-12\", 2) is 12" },
  { name: "SUBSTRING", category: "text", args: [a("text", "text"), a("start", "number", { hint: "The first character is 1." }), a("length", "number", { optional: true })], summary: "Part of a text, from a position, for a number of characters.", example: "SUBSTRING([code], 5, 2)", exampleResult: "SUBSTRING(\"PAK-12\", 5, 2) is 12", aliases: ["MID", "SUBSTR"] },
  { name: "REPLACE", category: "text", args: [a("text", "text"), a("find", "text"), a("replacement", "text")], summary: "Replace every occurrence of some text with other text.", example: "REPLACE([phone], \"-\", \"\")", exampleResult: "REPLACE(\"1-2-3\", \"-\", \"\") is 123", aliases: [] },
  { name: "CONCAT", category: "text", args: [a("a", "any"), a("b", "any", { repeat: true })], summary: "Join values into one piece of text. You can also join with +.", example: "CONCAT([first], \" \", [last])", exampleResult: "CONCAT(\"Ada\", \" \", \"Lovelace\") is Ada Lovelace", aliases: ["JOIN", "CONCATENATE"] },
  { name: "CONTAINS", category: "text", args: [a("text", "text"), a("search", "text")], summary: "True when the text includes the search text. Ignores capitals.", example: "CONTAINS([notes], \"urgent\")", exampleResult: "CONTAINS(\"Urgent fix\", \"urgent\") is true", aliases: ["INCLUDES"] },
  { name: "STARTSWITH", category: "text", args: [a("text", "text"), a("prefix", "text")], summary: "True when the text begins with the given text.", example: "STARTSWITH([sku], \"AB\")", exampleResult: "STARTSWITH(\"AB12\", \"AB\") is true" },
  { name: "ENDSWITH", category: "text", args: [a("text", "text"), a("suffix", "text")], summary: "True when the text ends with the given text.", example: "ENDSWITH([file], \".csv\")", exampleResult: "ENDSWITH(\"a.csv\", \".csv\") is true" },

  // Logic
  { name: "IIF", category: "logic", args: [a("condition", "condition"), a("if true", "any"), a("if false", "any")], summary: "One value when a condition is true, another when it is not. The short form of IF ... THEN ... ELSE ... END.", example: "IIF([score] >= 50, \"Pass\", \"Fail\")", exampleResult: "IIF(70 >= 50, \"Pass\", \"Fail\") is Pass" },
  { name: "ISNULL", category: "logic", args: [a("value", "any")], summary: "True when a cell is empty.", example: "ISNULL([email])", exampleResult: "ISNULL(\"\") is true", aliases: ["ISBLANK", "ISEMPTY"] },
  { name: "IFNULL", category: "logic", args: [a("value", "any"), a("fallback", "any")], summary: "The value, or a fallback when the cell is empty.", example: "IFNULL([discount], 0)", exampleResult: "IFNULL(\"\", 0) is 0", aliases: ["NVL", "FILLNA", "DEFAULT"] },
  { name: "COALESCE", category: "logic", args: [a("a", "any"), a("b", "any", { repeat: true })], summary: "The first value that is not empty.", example: "COALESCE([mobile], [home], \"none\")", exampleResult: "COALESCE(\"\", \"x\", \"y\") is x" },

  { name: "IF", category: "logic", args: [a("condition", "condition"), a("if true", "any"), a("if false", "any", { optional: true, hint: "Leave out for an empty cell." })], summary: "One value when a condition is true, another when it is not. Also written IF ... THEN ... ELSE ... END.", example: "IF([score] >= 50, \"Pass\", \"Fail\")", exampleResult: "IF(70 >= 50, \"Pass\", \"Fail\") is Pass", aliases: ["CASE WHEN"] },
  { name: "IFS", category: "logic", args: [a("condition", "condition"), a("value", "any"), a("more", "any", { repeat: true, hint: "More condition, value pairs. The first true condition wins." })], summary: "Test conditions in order and give the value after the first one that is true. End with TRUE for everything else.", example: "IFS([score] >= 90, \"A\", [score] >= 80, \"B\", TRUE, \"C\")", exampleResult: "A score of 85 gives B", aliases: ["ELSEIF"] },
  { name: "SWITCH", category: "logic", args: [a("value", "any"), a("match", "any"), a("result", "any"), a("more", "any", { repeat: true, hint: "More match, result pairs, then an optional value for everything else." })], summary: "Compare a value with several matches and give the result of the one that fits. A last value alone is used when none fit.", example: "SWITCH([country], \"PK\", \"Pakistan\", \"IN\", \"India\", \"Other\")", exampleResult: "A country of IN gives India", aliases: ["CASE", "LOOKUP", "MAP"] },
  { name: "AND", category: "logic", args: [a("a", "condition"), a("b", "condition", { repeat: true })], summary: "True when every condition is true. You can also write a AND b.", example: "AND([age] >= 18, [score] > 50)", exampleResult: "AND(TRUE, FALSE) is false", aliases: ["ALL"] },
  { name: "OR", category: "logic", args: [a("a", "condition"), a("b", "condition", { repeat: true })], summary: "True when at least one condition is true. You can also write a OR b.", example: "OR([country] = \"PK\", [city] = \"Lahore\")", exampleResult: "OR(FALSE, TRUE) is true", aliases: ["ANY"] },
  { name: "XOR", category: "logic", args: [a("a", "condition"), a("b", "condition", { repeat: true })], summary: "True when an odd number of the conditions are true, so exactly one of two.", example: "XOR([age] > 30, [score] > 50)", exampleResult: "XOR(TRUE, TRUE) is false" },
  { name: "IFERROR", category: "logic", args: [a("value", "any"), a("fallback", "any")], summary: "The value, or a fallback when it could not be worked out (a divide by zero, or text where a number was needed).", example: "IFERROR([profit] / [sales], 0)", exampleResult: "IFERROR(1 / 0, 0) is 0", aliases: ["ISERROR", "TRY"] },
  { name: "ISNUMBER", category: "logic", args: [a("value", "any")], summary: "True when a cell holds a number, or text written as one.", example: "ISNUMBER([code])", exampleResult: "ISNUMBER(\"12\") is true" },
  { name: "ISTEXT", category: "logic", args: [a("value", "any")], summary: "True when a cell holds text that is not a number.", example: "ISTEXT([code])", exampleResult: "ISTEXT(\"x\") is true" },
  { name: "IN", category: "logic", args: [a("value", "any"), a("option", "any"), a("more", "any", { repeat: true })], summary: "True when a value equals any of the options listed.", example: "IN([country], \"PK\", \"IN\", \"US\")", exampleResult: "IN(\"IN\", \"PK\", \"IN\") is true", aliases: ["ONEOF", "ANYOF"] },
  { name: "BETWEEN", category: "logic", args: [a("value", "any"), a("lowest", "any"), a("highest", "any")], summary: "True when a value is from the lowest up to and including the highest.", example: "BETWEEN([age], 18, 65)", exampleResult: "BETWEEN(5, 1, 10) is true", aliases: ["RANGE"] },
  { name: "BLANK", category: "logic", args: [], summary: "An empty cell. Use it as the answer when there is nothing to show.", example: "IF([age] < 0, BLANK(), [age])", exampleResult: "BLANK() is empty", aliases: ["NULL", "EMPTY"] },

  // Whole column
  { name: "SUM", category: "column", args: [a("column", "column")], summary: "The total of a column. In a calculated column it is the same on every row, so [sales] / SUM([sales]) is each row's share; in a measure it covers the rows of each bar or card.", example: "[sales] / SUM([sales])", exampleResult: "SUM of 2, 3, 5 is 10", aliases: ["TOTAL"] },
  { name: "AVG", category: "column", args: [a("column", "column")], summary: "The average of a column, leaving out empty cells. The same on every row of a calculated column; in a measure, worked out per bar or card.", example: "[price] - AVG([price])", exampleResult: "AVG of 2, 3, 7 is 4", aliases: ["AVERAGE", "MEAN"] },
  { name: "COUNT", category: "column", args: [a("column", "column")], summary: "How many rows of a column are not empty.", example: "COUNT([email])", exampleResult: "COUNT of 4 cells, 1 empty, is 3" },
  { name: "MEDIAN", category: "column", args: [a("column", "column")], summary: "The middle value of a column, the same on every row.", example: "[income] - MEDIAN([income])", exampleResult: "MEDIAN of 1, 9, 4 is 4" },
  { name: "STDEV", category: "column", args: [a("column", "column")], summary: "The standard deviation of a column, the same on every row.", example: "([score] - AVG([score])) / STDEV([score])", exampleResult: "A z-score for each row", aliases: ["STD", "STDDEV", "STDEV.S"] },
  { name: "COUNTROWS", category: "column", args: [], summary: "How many rows there are. In a measure, the rows of each bar or card.", example: "COUNTROWS()", exampleResult: "A table of 4 rows gives 4", aliases: ["ROWS", "COUNTALL", "NUMBER OF ROWS"] },
  { name: "DISTINCTCOUNT", category: "column", args: [a("column", "column")], summary: "How many different values a column has, leaving out empty cells. Counts each customer once however many rows they have.", example: "DISTINCTCOUNT([city])", exampleResult: "a, b, a, c gives 3", aliases: ["COUNTD", "NUNIQUE", "UNIQUE", "COUNT DISTINCT"] },
  { name: "COUNTBLANK", category: "column", args: [a("column", "column")], summary: "How many rows of a column are empty.", example: "COUNTBLANK([email])", exampleResult: "COUNTBLANK of 4 cells, 1 empty, is 1", aliases: ["COUNTEMPTY", "MISSING"] },
  { name: "MODE", category: "column", args: [a("column", "column")], summary: "The value that appears most often in a column. The smaller one when two tie.", example: "MODE([age])", exampleResult: "MODE of 1, 2, 2, 3 is 2", aliases: ["MOST COMMON"] },
  { name: "VAR", category: "column", args: [a("column", "column")], summary: "The variance of a column, from a sample of the population.", example: "VAR([score])", exampleResult: "VAR of 1, 2, 3 is 1", aliases: ["VARIANCE", "VAR.S"] },
  { name: "VARP", category: "column", args: [a("column", "column")], summary: "The variance of a column that holds the whole population.", example: "VARP([score])", exampleResult: "VARP of 1, 2, 3 is 0.667", aliases: ["VAR.P"] },
  { name: "STDEVP", category: "column", args: [a("column", "column")], summary: "The standard deviation of a column that holds the whole population.", example: "STDEVP([score])", exampleResult: "STDEVP of 1, 2, 3 is 0.816", aliases: ["STDEV.P"] },
  { name: "PRODUCT", category: "column", args: [a("column", "column")], summary: "Every number in a column multiplied together.", example: "PRODUCT([rate])", exampleResult: "PRODUCT of 2, 3, 4 is 24" },
  { name: "PERCENTILE", category: "column", args: [a("column", "column"), a("fraction", "number", { hint: "0 to 1: 0.5 is the median, 0.9 is the 90th percentile." })], summary: "The value a given share of a column falls below.", example: "PERCENTILE([income], 0.9)", exampleResult: "PERCENTILE of 1 to 5 at 0.5 is 3", aliases: ["QUANTILE", "PERCENTILE.INC"] },
  { name: "COUNTIF", category: "column", args: [a("condition", "condition", { hint: "Written like a row's test: [churn] = \"Yes\". Join several with AND." })], summary: "How many rows meet a condition. In a measure, the rows of each bar or card that do.", example: "COUNTIF([churn] = \"Yes\")", exampleResult: "3 of 5 customers churned gives 3", aliases: ["COUNT IF", "COUNTIFS", "COUNTWHERE"] },
  { name: "SUMIF", category: "column", args: [a("column", "column"), a("condition", "condition")], summary: "The total of a column over the rows that meet a condition.", example: "SUMIF([sales], [country] = \"PK\")", exampleResult: "The sales made in Pakistan", aliases: ["SUM IF", "SUMIFS", "SUMWHERE"] },
  { name: "AVERAGEIF", category: "column", args: [a("column", "column"), a("condition", "condition")], summary: "The average of a column over the rows that meet a condition.", example: "AVERAGEIF([score], [country] = \"PK\")", exampleResult: "The average score in Pakistan", aliases: ["AVGIF", "AVERAGEIFS", "AVERAGEWHERE"] },
  { name: "MINIF", category: "column", args: [a("column", "column"), a("condition", "condition")], summary: "The smallest value of a column over the rows that meet a condition.", example: "MINIF([price], [country] = \"PK\")", exampleResult: "The lowest price in Pakistan", aliases: ["MINIFS"] },
  { name: "MAXIF", category: "column", args: [a("column", "column"), a("condition", "condition")], summary: "The largest value of a column over the rows that meet a condition.", example: "MAXIF([price], [country] = \"PK\")", exampleResult: "The highest price in Pakistan", aliases: ["MAXIFS"] },
  { name: "FIRST", category: "column", args: [a("column", "column")], summary: "The first value in a column that is not empty, in the order the rows are in. Works for text and dates as well as numbers.", example: "FIRST([signup])", exampleResult: "The earliest row's signup date, if the rows are in date order" },
  { name: "LAST", category: "column", args: [a("column", "column")], summary: "The last value in a column that is not empty, in the order the rows are in.", example: "LAST([plan])", exampleResult: "The plan on the final row that has one" },
  { name: "CORREL", category: "column", args: [a("x", "column"), a("y", "column")], summary: "How closely two columns move together, from -1 to 1. Uses the rows where both have a number; empty when fewer than three do.", example: "CORREL([price], [sales])", exampleResult: "0.92 when sales rise with price", aliases: ["CORR", "CORRELATION"] },
  { name: "ALLEXCEPT", category: "column", args: [a("column", "column", { repeat: true })], summary: "Inside CALCULATE: use every row of the table that shares a value with the rows in view in the columns named, so the filters on those columns stay.", example: "CALCULATE(COUNT([city]), ALLEXCEPT([country]))", exampleResult: "The count for the whole country, whichever city's bar it is in" },
  { name: "CALCULATE", category: "column", args: [a("measure", "any", { hint: "A whole-column formula, like COUNT([id]) or another measure." }), a("filter", "condition", { optional: true, repeat: true, hint: "A condition, or ALL() to ignore the chart's filters and groups." })], summary: "Work a measure out on other rows: only those that meet a condition, or every row of the table with ALL(). The way to a share of the total.", example: "DIVIDE(COUNT([city]), CALCULATE(COUNT([city]), ALL()))", exampleResult: "Each bar's share of all rows", aliases: ["CALCULATE MEASURE", "FILTERED MEASURE"] },
  { name: "ALL", category: "column", args: [], summary: "Inside CALCULATE: use every row of the table, before the chart's filters and slicers and before it is split into bars.", example: "CALCULATE(COUNT([city]), ALL())", exampleResult: "The count of the whole table on every bar", aliases: ["TOTAL OF ALL", "REMOVEFILTERS"] },
  { name: "DISTINCTCOUNTIF", category: "column", args: [a("column", "column"), a("condition", "condition")], summary: "How many different values a column has among the rows that meet a condition, such as the customers who churned.", example: "DISTINCTCOUNTIF([city], [churn] = \"Yes\")", exampleResult: "Each city of churned customers counted once", aliases: ["COUNTDIF", "UNIQUEIF"] },

  // Across rows
  { name: "ROWNUMBER", category: "rows", args: [], summary: "The row's place in the table, counting from 1, in the order the rows are in now.", example: "ROWNUMBER()", exampleResult: "1 on the first row, 2 on the next", aliases: ["ROW"] },
  { name: "RANK", category: "rows", args: [a("column", "column"), a("descending", "any", { optional: true, hint: "TRUE (the default) gives 1 to the largest; FALSE gives 1 to the smallest." })], summary: "The row's rank by a number column. Equal values share a rank and leave a gap: 1, 2, 2, 4.", example: "RANK([score])", exampleResult: "The highest score is 1" },
  { name: "PERCENTRANK", category: "rows", args: [a("column", "column")], summary: "The share of the other values that this one is above, from 0 (the smallest) to 1 (the largest).", example: "PERCENTRANK([income])", exampleResult: "0.5 for the middle value", aliases: ["PERCENT_RANK"] },
  { name: "NTILE", category: "rows", args: [a("column", "column"), a("groups", "number", { hint: "4 for quartiles, 10 for deciles." })], summary: "Which of a number of equal-sized groups the row falls in when the column is put in order: 1 is the lowest group.", example: "NTILE([income], 4)", exampleResult: "1 to 4: the quartile of the income" },
  { name: "RUNNINGTOTAL", category: "rows", args: [a("column", "column")], summary: "The total of a column up to and including this row, in the order the rows are in. An empty cell stays empty and adds nothing.", example: "RUNNINGTOTAL([sales])", exampleResult: "10, 25, 40 for sales of 10, 15, 15", aliases: ["CUMSUM", "RUNNING_TOTAL"] },
  { name: "PERCENTOFTOTAL", category: "rows", args: [a("column", "column")], summary: "This row's number as a share of the column's total, as a fraction (0.25 is 25%). Format it as a percentage.", example: "PERCENTOFTOTAL([sales])", exampleResult: "0.25 for 25 of a total of 100", aliases: ["SHARE"] },
  { name: "MOVINGAVERAGE", category: "rows", args: [a("column", "column"), a("rows", "number", { hint: "How many rows back to average, this one included." })], summary: "The average of this row and the rows before it. Near the top it averages the rows there are.", example: "MOVINGAVERAGE([sales], 3)", exampleResult: "A smoothed line of the last 3 rows", aliases: ["MOVAVG"] },
  { name: "PREVIOUS", category: "rows", args: [a("column", "column"), a("rows_back", "number", { optional: true, hint: "1 by default." })], summary: "The value of a column in the row before this one (or some rows back). Empty on the first row.", example: "[sales] - PREVIOUS([sales])", exampleResult: "The change since the last row", aliases: ["LAG"] },
  { name: "PREVIOUS_VALUE", category: "rows", args: [a("first", "any", { hint: "The value for the first row, where there is no row before." })], summary: "This formula's own result for the row before, so a result can build on the last one: PREVIOUS_VALUE(0) + [sales] is a running total, PREVIOUS_VALUE([price]) * 1.02 grows 2% a row. Works down a column, in the order the rows are in; not inside a summary.", example: "PREVIOUS_VALUE(0) + [sales]", exampleResult: "10, 25, 40 for sales of 10, 15, 15" },
  { name: "NEXT", category: "rows", args: [a("column", "column"), a("rows_ahead", "number", { optional: true, hint: "1 by default." })], summary: "The value of a column in the row after this one (or some rows ahead). Empty on the last row.", example: "NEXT([sales]) - [sales]", exampleResult: "The change to the next row", aliases: ["LEAD"] },
  { name: "ZSCORE", category: "rows", args: [a("column", "column")], summary: "How many standard deviations this value is from the column's average. Empty when the column never changes.", example: "ZSCORE([price])", exampleResult: "2 is two deviations above average", aliases: ["STANDARDIZE"] },

  // Text, more
  { name: "PROPER", category: "text", args: [a("text", "text")], summary: "Capitalise the first letter of each word and lower-case the rest.", example: "PROPER([name])", exampleResult: "PROPER(\"mARY smith\") is Mary Smith" },
  { name: "CLEAN", category: "text", args: [a("text", "text")], summary: "Remove characters that do not print, such as the hidden ones that arrive with pasted text.", example: "CLEAN([notes])", exampleResult: "Text with stray control characters taken out" },
  { name: "TEXT", category: "text", args: [a("value", "any"), a("format", "text", { hint: "Numbers: 0.00, #,##0, 0%. Dates: yyyy-mm-dd, mmm yyyy, dddd." })], summary: "Write a number or a date as text in a format you choose.", example: "TEXT([price], \"#,##0.00\")", exampleResult: "TEXT(1234.5, \"#,##0.00\") is 1,234.50" },
  { name: "VALUE", category: "text", args: [a("text", "text")], summary: "Turn text that looks like a number into a number. Commas, a currency sign and a trailing % are allowed. Empty when it is not a number.", example: "VALUE([total])", exampleResult: "VALUE(\"$1,200\") is 1200" },
  { name: "FIND", category: "text", args: [a("find", "text"), a("within", "text"), a("start", "number", { optional: true })], summary: "Where one piece of text first appears inside another, counting from 1. Capitals count. Empty when it is not there.", example: "FIND(\"@\", [email])", exampleResult: "FIND(\"@\", \"a@b.com\") is 2" },
  { name: "SEARCH", category: "text", args: [a("find", "text"), a("within", "text"), a("start", "number", { optional: true })], summary: "Like FIND, but capitals do not matter.", example: "SEARCH(\"gold\", [plan])", exampleResult: "SEARCH(\"gold\", \"Gold Plus\") is 1" },
  { name: "TEXTBEFORE", category: "text", args: [a("text", "text"), a("delimiter", "text"), a("instance", "number", { optional: true, hint: "Which occurrence. Negative counts from the end." })], summary: "The part of the text before a delimiter.", example: "TEXTBEFORE([email], \"@\")", exampleResult: "TEXTBEFORE(\"a@b.com\", \"@\") is a" },
  { name: "TEXTAFTER", category: "text", args: [a("text", "text"), a("delimiter", "text"), a("instance", "number", { optional: true, hint: "Which occurrence. Negative counts from the end." })], summary: "The part of the text after a delimiter.", example: "TEXTAFTER([email], \"@\")", exampleResult: "TEXTAFTER(\"a@b.com\", \"@\") is b.com" },
  { name: "TEXTBETWEEN", category: "text", args: [a("text", "text"), a("start", "text"), a("end", "text")], summary: "The part of the text between two delimiters.", example: "TEXTBETWEEN([tag], \"(\", \")\")", exampleResult: "TEXTBETWEEN(\"id (42)\", \"(\", \")\") is 42" },
  { name: "SPLIT", category: "text", args: [a("text", "text"), a("delimiter", "text"), a("n", "number", { hint: "Which piece, counting from 1." })], summary: "One piece of text that has been cut at every delimiter.", example: "SPLIT([name], \" \", 2)", exampleResult: "SPLIT(\"Ada Lovelace\", \" \", 2) is Lovelace" },
  { name: "TEXTJOIN", category: "text", args: [a("delimiter", "text"), a("ignore_empty", "any", { hint: "TRUE to skip empty cells." }), a("text", "any", { repeat: true })], summary: "Join several values with a delimiter between them.", example: "TEXTJOIN(\", \", TRUE, [city], [state], [country])", exampleResult: "Lahore, Punjab, Pakistan" },
  { name: "REPT", category: "text", args: [a("text", "text"), a("times", "number")], summary: "Repeat text a number of times.", example: "REPT(\"*\", [rating])", exampleResult: "REPT(\"ab\", 3) is ababab" },
  { name: "PADLEFT", category: "text", args: [a("text", "text"), a("length", "number"), a("pad", "text", { optional: true, hint: "What to fill with. A space by default." })], summary: "Add characters on the left until the text is a given length, such as zeros in front of a code.", example: "PADLEFT([code], 5, \"0\")", exampleResult: "PADLEFT(\"42\", 5, \"0\") is 00042" },
  { name: "PADRIGHT", category: "text", args: [a("text", "text"), a("length", "number"), a("pad", "text", { optional: true })], summary: "Add characters on the right until the text is a given length.", example: "PADRIGHT([code], 8, \"-\")", exampleResult: "PADRIGHT(\"42\", 5, \"-\") is 42---" },
  { name: "EXACT", category: "text", args: [a("a", "text"), a("b", "text")], summary: "True when two pieces of text are identical, capitals included.", example: "EXACT([first], [last])", exampleResult: "EXACT(\"Yes\", \"yes\") is false" },
  { name: "REGEXMATCH", category: "text", args: [a("text", "text"), a("pattern", "text", { hint: "A regular expression." })], summary: "True when the text matches a regular expression.", example: "REGEXMATCH([phone], \"^\\\\+92\")", exampleResult: "True for numbers that start with +92" },
  { name: "REGEXEXTRACT", category: "text", args: [a("text", "text"), a("pattern", "text")], summary: "The first piece of text that matches a regular expression, or its first group in brackets. Empty when nothing matches.", example: "REGEXEXTRACT([order], \"(\\\\d+)\")", exampleResult: "REGEXEXTRACT(\"A-1042\", \"(\\\\d+)\") is 1042" },
  { name: "REGEXREPLACE", category: "text", args: [a("text", "text"), a("pattern", "text"), a("replacement", "text")], summary: "Replace every match of a regular expression.", example: "REGEXREPLACE([phone], \"[^0-9]\", \"\")", exampleResult: "REGEXREPLACE(\"(042) 12\", \"[^0-9]\", \"\") is 04212" },

  // Date and time
  { name: "TODAY", category: "date", args: [], summary: "Today's date.", example: "DATEDIFF([signup], TODAY(), \"day\")", exampleResult: "The days since signup" },
  { name: "NOW", category: "date", args: [], summary: "The date and time right now.", example: "NOW()", exampleResult: "2026-10-11 14:30:00" },
  { name: "DATE", category: "date", args: [a("year", "number"), a("month", "number"), a("day", "number")], summary: "Make a date from a year, a month and a day. A month above 12 rolls into the next year.", example: "DATE([year], [month], 1)", exampleResult: "DATE(2024, 2, 29) is 2024-02-29" },
  { name: "DATEVALUE", category: "date", args: [a("text", "text")], summary: "Read a date written as text. Empty when it is not a date.", example: "DATEVALUE([signup_text])", exampleResult: "DATEVALUE(\"3/5/2021\") is 2021-03-05" },
  { name: "YEAR", category: "date", args: [a("date", "any")], summary: "The year of a date.", example: "YEAR([signup])", exampleResult: "YEAR(\"2021-03-05\") is 2021" },
  { name: "QUARTER", category: "date", args: [a("date", "any")], summary: "The quarter of the year, 1 to 4.", example: "QUARTER([signup])", exampleResult: "QUARTER(\"2021-03-05\") is 1" },
  { name: "MONTH", category: "date", args: [a("date", "any")], summary: "The month of a date, 1 to 12.", example: "MONTH([signup])", exampleResult: "MONTH(\"2021-03-05\") is 3" },
  { name: "MONTHNAME", category: "date", args: [a("date", "any")], summary: "The name of the month.", example: "MONTHNAME([signup])", exampleResult: "MONTHNAME(\"2021-03-05\") is March" },
  { name: "WEEKNUM", category: "date", args: [a("date", "any"), a("type", "number", { optional: true, hint: "Leave out for the ISO week. 1: weeks start on Sunday (Excel's default), 2: Monday, 11 to 17: another day, 21: ISO." })], summary: "The week of the year, 1 to 53. Without a type it is the ISO week (weeks start on Monday and week 1 holds the first Thursday); with one it is Excel's: week 1 is the week that has 1 January in it.", example: "WEEKNUM([signup], 1)", exampleResult: "WEEKNUM(\"2021-03-05\") is 9" },
  { name: "WEEKDAY", category: "date", args: [a("date", "any"), a("type", "number", { optional: true, hint: "1 counts Sunday as 1 (the default); 2 counts Monday as 1." })], summary: "The day of the week as a number.", example: "WEEKDAY([signup], 2)", exampleResult: "WEEKDAY(\"2021-03-05\") is 6, a Friday" },
  { name: "DAYNAME", category: "date", args: [a("date", "any")], summary: "The name of the day of the week.", example: "DAYNAME([signup])", exampleResult: "DAYNAME(\"2021-03-05\") is Friday" },
  { name: "DAY", category: "date", args: [a("date", "any")], summary: "The day of the month.", example: "DAY([signup])", exampleResult: "DAY(\"2021-03-05\") is 5" },
  { name: "HOUR", category: "date", args: [a("date", "any")], summary: "The hour of a time, 0 to 23.", example: "HOUR([ordered_at])", exampleResult: "HOUR(\"2021-03-05 14:30:00\") is 14" },
  { name: "MINUTE", category: "date", args: [a("date", "any")], summary: "The minute of a time.", example: "MINUTE([ordered_at])", exampleResult: "MINUTE(\"2021-03-05 14:30:00\") is 30" },
  { name: "SECOND", category: "date", args: [a("date", "any")], summary: "The second of a time.", example: "SECOND([ordered_at])", exampleResult: "SECOND(\"2021-03-05 14:30:15\") is 15" },
  { name: "DATEADD", category: "date", args: [a("date", "any"), a("amount", "number", { hint: "Negative moves back." }), a("unit", "text", { optional: true, hint: "day (the default), week, month, quarter, year, hour, minute or second." })], summary: "Move a date forward or back. A month that is too short ends on its last day.", example: "DATEADD([signup], 30, \"day\")", exampleResult: "DATEADD(\"2021-01-31\", 1, \"month\") is 2021-02-28", aliases: ["ADDDAYS", "ADDMONTHS"] },
  { name: "DATEDIFF", category: "date", args: [a("start", "any"), a("end", "any"), a("unit", "text", { optional: true, hint: "day (the default), week, month, quarter, year, hour, minute or second. \"month\", \"quarter\" and \"year\" count the whole ones that have passed (31 Jan to 1 Feb is 0 months); \"calendar month\", \"calendar quarter\" and \"calendar year\" count the calendar boundaries crossed instead (31 Jan to 1 Feb is 1), as DAX, SQL and Tableau do." })], summary: "How many whole units there are from one date to another. Negative when the end is before the start.", example: "DATEDIFF([signup], [cancelled], \"month\")", exampleResult: "DATEDIFF(\"2021-01-15\", \"2021-03-14\", \"month\") is 1" },
  { name: "EOMONTH", category: "date", args: [a("date", "any"), a("months", "number", { optional: true, hint: "Months to move first. 0 by default." })], summary: "The last day of the month, optionally some months away.", example: "EOMONTH([invoice], 0)", exampleResult: "EOMONTH(\"2024-02-10\") is 2024-02-29" },
  { name: "DATETRUNC", category: "date", args: [a("date", "any"), a("unit", "text", { hint: "year, quarter, month, week (starts Monday), day, hour or minute." })], summary: "Cut a date back to the start of its year, month, week or day, so rows can be grouped.", example: "DATETRUNC([signup], \"month\")", exampleResult: "DATETRUNC(\"2021-03-17\", \"month\") is 2021-03-01", aliases: ["START OF MONTH", "FLOORDATE"] },

  // Added beyond the base set: see catalogExtra.ts
  ...EXTRA_CATALOG,
];

/** MIN and MAX are both a per-row function and a whole-column one. The Formulas window lists them
 *  once, under Math, and the text says both. These names also work as whole-column functions. */
export const WHOLE_COLUMN_NAMES = new Set(["SUM", "AVG", "COUNT", "MEDIAN", "STDEV", "MIN", "MAX"]);

const byName = new Map(FORMULA_FUNCTIONS.map((f) => [f.name, f]));

export function getFormulaFunction(name: string): FormulaFunction | undefined {
  const upper = name.toUpperCase();
  return byName.get(canonicalFunctionName(upper));
}

/** `ROUND(number, [decimals])`. */
export function signatureOf(fn: FormulaFunction): string {
  const parts = fn.args.map((arg) => {
    const label = arg.repeat ? `${arg.name}, ...` : arg.name;
    return arg.optional ? `[${label}]` : label;
  });
  return `${fn.name}(${parts.join(", ")})`;
}

/** The fewest and most arguments a call may have. Infinity when the last argument repeats. */
export function arityOf(fn: FormulaFunction): { min: number; max: number } {
  const required = fn.args.filter((arg) => !arg.optional && !arg.repeat).length;
  // a value that may be repeated needs one more (CONCAT(a, b, ...)), unless it may also be left out ([...holidays])
  const min = fn.args.some((arg) => arg.repeat && !arg.optional) ? required + 1 : required;
  return { min, max: fn.args.some((arg) => arg.repeat) ? Infinity : fn.args.length };
}

function matchScore(fn: FormulaFunction, query: string): number {
  const name = fn.name.toLowerCase();
  if (name === query) return 100;
  if (name.startsWith(query)) return 80;
  // An exact alias beats a longer name that merely starts with the word: "average" is AVG, not AVERAGEIF.
  if (fn.aliases?.some((alias) => alias.toLowerCase() === query)) return 90;
  if (fn.aliases?.some((alias) => alias.toLowerCase().startsWith(query))) return 60;
  if (name.includes(query)) return 50;
  if (fn.summary.toLowerCase().includes(query)) return 20;
  return 0;
}

/** Functions matching a search, best match first. Every word must match somewhere in the name,
 *  an alias or the description, so "total column" finds SUM. All functions for an empty search. */
export function searchFormulaFunctions(query: string, category?: FormulaCategory | "all"): FormulaFunction[] {
  const pool = FORMULA_FUNCTIONS.filter((fn) => !category || category === "all" || fn.category === category);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return pool;
  return pool
    .map((fn) => {
      const scores = words.map((word) => matchScore(fn, word));
      return { fn, score: scores.every((s) => s > 0) ? scores.reduce((sum, s) => sum + s, 0) : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((x, y) => y.score - x.score || x.fn.name.localeCompare(y.fn.name))
    .map((entry) => entry.fn);
}

/** Writes `NAME(arg, arg)` from the arguments a person filled in. Empty trailing optional
 *  arguments are dropped, so ROUND with no decimals is ROUND(x) rather than ROUND(x, ). */
export function buildCall(fn: FormulaFunction, values: string[]): string {
  const filled = [...values];
  while (filled.length > 0 && filled[filled.length - 1].trim() === "") filled.pop();
  const kept = Math.max(filled.length, fn.args.filter((arg) => !arg.optional && !arg.repeat).length);
  const args = Array.from({ length: kept }, (_, i) => (values[i] ?? "").trim());
  return `${fn.name}(${args.join(", ")})`;
}
