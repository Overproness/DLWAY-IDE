// Lexicon-based sentiment for English text, in the way of VADER (Hutto & Gilbert 2014): each word of a lexicon has a valence from −4 to +4; a negation within the three words before flips and weakens it, intensifiers
// ("very", "extremely") and dampeners ("slightly") scale it, ALL CAPS and exclamation marks emphasise, "but" shifts the weight to what follows, and the sum is squashed to −1…+1 as compound = s / √(s² + 15).
// The lexicon is a few hundred words chosen for product reviews and support messages; it does not know sarcasm, other languages, or product-specific words.

const LEXICON: Record<string, number> = {};
const add = (value: number, words: string): void => {
  for (const w of words.split(/\s+/).filter(Boolean)) LEXICON[w] = value;
};
add(3.4, "love loved loves loving amazing awesome fantastic superb outstanding perfect perfectly flawless brilliant wonderful excellent incredible delighted thrilled adore adored");
add(2.8, "great terrific fabulous gorgeous beautiful lovely impressive recommend recommended happy pleased satisfied enjoy enjoyed enjoying favorite favourite best reliable");
add(2.1, "good nice fine solid comfortable useful helpful friendly easy smooth fast quick works worked improved improvement thanks thank glad pleasant decent sturdy affordable");
add(1.2, "ok okay fair acceptable adequate alright cool like liked");
add(-1.2, "meh mediocre average slow lacking dull plain overpriced pricey noisy cheap flimsy");
add(-2.1, "bad poor disappointing disappointed annoying annoyed unhappy slow broken difficult confusing late missing wrong useless rude unreliable uncomfortable faulty defective damaged waste stuck lag laggy");
add(-2.8, "terrible awful horrible dreadful pathetic worthless garbage junk trash hate hated angry furious unacceptable ridiculous refund scam fraud");
add(-3.4, "worst disgusting appalling atrocious horrendous abysmal nightmare disaster outrageous catastrophic");
add(1.8, "refunded resolved fixed solved");
add(-1.6, "complaint problem problems issue issues error errors fail failed fails failure crash crashed crashes bug bugs");
// Phrases of one word that are negations handled below, plus emoticons and a few symbols.
const EMOTICONS: Record<string, number> = { ":)": 1.6, ":-)": 1.6, ":d": 2.3, ":-d": 2.3, "<3": 2.7, ";)": 1.0, ":(": -1.9, ":-(": -1.9, ":/": -1.0, ":'(": -2.2, "👍": 2.2, "😀": 2.4, "😍": 3.0, "❤": 2.8, "❤️": 2.8, "😡": -2.8, "👎": -2.2, "😞": -2.0, "😢": -2.2, "🙂": 1.6, "😊": 2.2 };
const NEGATIONS = new Set(["not", "no", "never", "none", "nobody", "nothing", "nowhere", "neither", "nor", "cannot", "hardly", "barely", "scarcely", "without", "n't", "isn't", "wasn't", "aren't", "weren't", "don't", "doesn't", "didn't", "can't", "couldn't", "won't", "wouldn't", "shouldn't", "hasn't", "haven't", "hadn't"]);
const BOOSTERS: Record<string, number> = { very: 0.293, really: 0.293, extremely: 0.4, absolutely: 0.4, totally: 0.35, completely: 0.35, incredibly: 0.4, so: 0.25, highly: 0.3, super: 0.3, especially: 0.25, particularly: 0.2, quite: 0.15, truly: 0.3, utterly: 0.4, slightly: -0.25, somewhat: -0.2, "kind of": -0.2, kinda: -0.2, barely: -0.3, marginally: -0.25, "a bit": -0.2, little: -0.2 };

export interface SentimentResult {
  /** −1 (as negative as it gets) to +1; 0 is neutral. */
  compound: number;
  positive: number;
  negative: number;
  neutral: number;
  label: "positive" | "negative" | "neutral";
}

const squash = (sum: number): number => {
  const v = sum / Math.sqrt(sum * sum + 15);
  return Math.max(-1, Math.min(1, v));
};

export function scoreSentiment(text: string, thresholds = { positive: 0.05, negative: -0.05 }): SentimentResult {
  const raw = text.replace(/’/g, "'");
  // Tokens keep their case (for the capitals rule); punctuation stuck to a word is cut off, apart from the apostrophe of a contraction.
  const tokens = raw.split(/\s+/).filter(Boolean);
  const values: number[] = [];
  const capitalised = tokens.filter((t) => /[A-Za-z]/.test(t) && t === t.toUpperCase() && t.length > 1).length;
  const hasMixedCase = capitalised > 0 && capitalised < tokens.filter((t) => /[A-Za-z]/.test(t)).length;
  const lowered = tokens.map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}'<:;👍👎😀😍❤😡😞😢🙂😊]+|[^\p{L}\p{N}'>)(\\/dD👍👎😀😍❤😡😞😢🙂😊️]+$/gu, ""));
  for (let i = 0; i < tokens.length; i++) {
    const w = lowered[i];
    let valence = LEXICON[w] ?? EMOTICONS[w] ?? EMOTICONS[tokens[i].toLowerCase()] ?? 0;
    if (valence === 0) {
      values.push(0);
      continue;
    }
    if (hasMixedCase && tokens[i] === tokens[i].toUpperCase() && /[A-Za-z]/.test(tokens[i]) && tokens[i].length > 1) valence += valence > 0 ? 0.733 : -0.733;
    // The three words before it: boosters (nearest counting most) and negations.
    let negated = false;
    for (let back = 1; back <= 3 && i - back >= 0; back++) {
      const prev = lowered[i - back];
      const boost = BOOSTERS[prev];
      if (boost !== undefined) valence += (valence > 0 ? boost : -boost) * (1 - (back - 1) * 0.05 - (back > 1 ? 0.05 : 0));
      if (NEGATIONS.has(prev) || prev.endsWith("n't")) negated = true;
    }
    if (negated) valence *= -0.74;
    values.push(valence);
  }
  // "but": what is said before it counts half, what comes after it one and a half times as much.
  const butAt = lowered.indexOf("but");
  if (butAt >= 0) for (let i = 0; i < values.length; i++) values[i] *= i < butAt ? 0.5 : i > butAt ? 1.5 : 1;
  let sum = values.reduce((s, v) => s + v, 0);
  // Emphasis: exclamation marks (up to four) and question-mark runs add to whichever side already leads.
  const exclaims = Math.min(4, (raw.match(/!/g) ?? []).length);
  const emphasis = exclaims * 0.292 + ((raw.match(/\?{2,}/g) ?? []).length ? 0.18 : 0);
  if (sum > 0) sum += emphasis;
  else if (sum < 0) sum -= emphasis;
  const compound = squash(sum);
  const pos = values.filter((v) => v > 0).reduce((s, v) => s + v + 1, 0);
  const neg = values.filter((v) => v < 0).reduce((s, v) => s + Math.abs(v) - 1, 0);
  const neu = values.filter((v) => v === 0).length;
  const total = pos + neg + neu || 1;
  return { compound, positive: pos / total, negative: neg / total, neutral: neu / total, label: compound >= thresholds.positive ? "positive" : compound <= thresholds.negative ? "negative" : "neutral" };
}
