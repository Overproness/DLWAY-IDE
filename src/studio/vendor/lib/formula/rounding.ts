// Rounding a number to some decimal places, done on the digits of the number as it prints (1.005 is 1.005, not 1.00499999999999989...), so 1.005 rounds to 1.01 the way a
// person expects and the answer is exact whatever the size. The database's decimal arithmetic and Python's decimal module give the same digits, which is what lets the
// SQL and pandas twins of the Round tool and of ROUND() agree with it. Dependency-free.

/** "nearest": half away from zero. "up" and "down" go toward larger and smaller numbers (2.1 up is 3, -2.1 up is -2). "away" and "toward" go away from and toward zero. */
export type RoundMode = "nearest" | "up" | "down" | "away" | "toward";

/** `x` rounded to `digits` decimal places (a negative number of digits rounds to tens, hundreds...). A number with no more decimals than asked for comes back as it is. */
export function roundDigits(x: number, digits: number, mode: RoundMode = "nearest"): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  const [mantissa, exponent] = Math.abs(x).toExponential().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const scale = fraction.length - Number(exponent); // |x| is the digits of whole + fraction divided by 10 ** scale
  if (scale <= digits) return x;
  const unit = BigInt("1" + "0".repeat(scale - digits));
  const all = BigInt(whole + fraction);
  let kept = all / unit;
  const rest = all % unit;
  const awayFromZero = mode === "away" || (mode === "up" && x > 0) || (mode === "down" && x < 0);
  if (mode === "nearest" ? rest * BigInt(2) >= unit : awayFromZero && rest > BigInt(0)) kept += BigInt(1);
  return Math.sign(x) * Number(`${kept}e${-digits}`);
}
