// How an explanation reads one answer of a head: the chances of its classes, or, for a head that predicts a number, the number itself, so that effects are changes in it.

import { decodeClassification, rowMatchesClasses } from "../predictions";

export const NUMBER_TARGET = "the number";

export const formatNumber = (value: number): string => Number(value.toPrecision(4)).toLocaleString(undefined, { maximumSignificantDigits: 4 });

export function answerReader(classNames: string[], output?: "number") {
  if (output === "number") {
    return {
      classNames: [NUMBER_TARGET],
      fits: (row: number[]) => row.length >= 1 && Number.isFinite(row[0]),
      decode: (row: number[]) => ({ label: formatNumber(row[0]), probabilities: [row[0]] }),
    };
  }
  return {
    classNames,
    fits: (row: number[]) => rowMatchesClasses(row, classNames),
    decode: (row: number[]) => decodeClassification(row, classNames),
  };
}
