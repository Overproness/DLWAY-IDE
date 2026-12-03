// dashboard/qa/lexicon.ts
// The words a question is made of: how an aggregation is called, how a grain, a comparison or a superlative is said, and groups of words that mean the same field (revenue and sales).
import type { AggFn } from "../types";
import type { QaGrain } from "./types";

/** A word reduced to the form questions and field names are compared in: lower case, no possessive, singular. */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/’/g, "'").replace(/'s$/, "").replace(/^[^a-z0-9%#]+|[^a-z0-9%#]+$/g, "");
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) w = w.slice(0, -1);
  return w;
}

export const stems = (phrase: string): string[] => phrase.toLowerCase().replace(/[_\-./]+/g, " ").split(/\s+/).map(stem).filter(Boolean);

/** Words (as stems) that name an aggregation. A leading ! marks one that is only an aggregation when no dimension follows it (highest). */
export const AGG_WORDS: Record<string, AggFn> = {
  total: "sum", sum: "sum", overall: "sum", combined: "sum",
  average: "avg", avg: "avg", mean: "avg", typical: "avg",
  median: "median",
  maximum: "max", max: "max",
  minimum: "min", min: "min",
};

export const COUNT_PHRASES: string[][] = [["number", "of"], ["how", "many"], ["count", "of"], ["count"], ["#", "of"]];
export const DISTINCT_WORDS = new Set(["distinct", "unique", "different"]);

/** Superlatives: which end of a ranking they point at. */
export const HIGH_WORDS = new Set(["highest", "largest", "biggest", "most", "best", "greatest", "top"]);
export const LOW_WORDS = new Set(["lowest", "smallest", "least", "worst", "fewest", "bottom"]);

export const BY_PHRASES: string[][] = [["group", "by"], ["grouped", "by"], ["split", "by"], ["broken", "down", "by"], ["break", "down", "by"], ["for", "each"], ["by"], ["per"], ["across"], ["each"]];
export const COMPARE_WORDS = new Set(["vs", "vs.", "versus", "against"]);
export const COMPARE_PHRASES: string[][] = [["compared", "to"], ["compared", "with"], ["compare"]];

/** Comparison words before a number: the condition they make. */
export const OP_PHRASES: { words: string[]; op: "gt" | "gte" | "lt" | "lte" | "eq" }[] = [
  { words: ["greater", "than", "or", "equal", "to"], op: "gte" },
  { words: ["at", "least"], op: "gte" },
  { words: ["no", "less", "than"], op: "gte" },
  { words: ["less", "than", "or", "equal", "to"], op: "lte" },
  { words: ["at", "most"], op: "lte" },
  { words: ["no", "more", "than"], op: "lte" },
  { words: ["greater", "than"], op: "gt" },
  { words: ["more", "than"], op: "gt" },
  { words: ["larger", "than"], op: "gt" },
  { words: ["bigger", "than"], op: "gt" },
  { words: ["higher", "than"], op: "gt" },
  { words: ["less", "than"], op: "lt" },
  { words: ["fewer", "than"], op: "lt" },
  { words: ["smaller", "than"], op: "lt" },
  { words: ["lower", "than"], op: "lt" },
  { words: ["equal", "to"], op: "eq" },
  { words: ["equals"], op: "eq" },
  { words: ["over"], op: "gt" },
  { words: ["above"], op: "gt" },
  { words: ["exceeding"], op: "gt" },
  { words: ["under"], op: "lt" },
  { words: ["below"], op: "lt" },
];

export const NEGATION = new Set(["not", "excluding", "except", "without", "exclude", "other"]);

/** Words that carry no meaning of their own in a question. */
export const FILLER = new Set([
  "what", "whats", "what's", "which", "who", "is", "are", "was", "were", "the", "a", "an", "of", "in", "on", "for", "to", "show", "me", "give", "display", "list", "tell", "can", "you", "please", "and", "with",
  "has", "have", "had", "did", "do", "does", "get", "find", "from", "all", "our", "my", "their", "that", "by", "at", "as", "be", "been", "i", "we", "or", "where", "whose", "than", "only", "just", "there",
  "sold", "made", "generated", "ordered", "value", "values", "amount", "when", "how", "much", "then", "also", "it", "its", "this", "these", "those", "were", "make", "see", "want", "need", "like",
  "selling", "performing", "ranked", "ranking", "performed", "perform",
]);

export const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20, fifty: 50, hundred: 100, thousand: 1000 };

export const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
export const MONTH_SHORT = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export const GRAIN_WORDS: Record<string, QaGrain> = { year: "year", yearly: "year", annual: "year", annually: "year", quarter: "quarter", quarterly: "quarter", month: "month", monthly: "month", week: "week", weekly: "week", day: "day", daily: "day" };

/** Groups of words that mean the same: a question can use any of them for a field that has one of them as its name. */
export const SYNONYM_GROUPS: string[][] = [
  ["sales", "revenue", "turnover", "takings", "income"],
  ["profit", "earnings", "margin amount", "net income"],
  ["customer", "client", "buyer", "shopper", "account"],
  ["product", "item", "sku", "article"],
  ["quantity", "qty", "units", "pieces", "volume"],
  ["order", "purchase", "transaction"],
  ["region", "area", "territory", "zone"],
  ["country", "nation"],
  ["category", "department", "line"],
  ["segment", "tier"],
  ["store", "shop", "outlet", "branch", "location"],
  ["price", "unit price", "rate"],
  ["cost", "expense", "spend", "spending"],
  ["discount", "rebate", "markdown"],
  ["employee", "staff", "worker", "person"],
  ["date", "day", "time"],
  ["status", "state", "stage"],
  ["shipping", "delivery", "shipment"],
  ["refund", "return", "chargeback"],
  ["name", "title", "label"],
];

/** Common short forms of a word in a column name: cust → customer, qty → quantity. */
export const ABBREVIATIONS: Record<string, string> = { cust: "customer", qty: "quantity", amt: "amount", num: "number", no: "number", prod: "product", cat: "category", sub: "sub", avg: "average", pct: "percent", dept: "department", reg: "region", mgr: "manager", emp: "employee", addr: "address", dt: "date", yr: "year", mth: "month", cnt: "count", ord: "order", inv: "invoice", acct: "account" };
