// The Porter stemmer: M. F. Porter, "An algorithm for suffix stripping" (1980), in the form of his reference implementation with the three corrections he published later (bli → ble, logi → log, fulli → ful), which is NLTK's
// PorterStemmer(mode="MARTIN_EXTENSIONS"). A word is cut back to a stem by stripping endings in five steps, each only if enough of the word is left (its "measure", the number of vowel–consonant runs).

export function porterStem(input: string): string {
  const word = input.toLowerCase();
  if (word.length <= 2 || !/^[a-z]+$/.test(word)) return word;
  let b = word.split("");
  let k = b.length - 1; // index of the last letter
  let j = 0; // end of the stem left when a suffix is taken off

  const cons = (i: number): boolean => {
    switch (b[i]) {
      case "a":
      case "e":
      case "i":
      case "o":
      case "u":
        return false;
      case "y":
        return i === 0 ? true : !cons(i - 1);
      default:
        return true;
    }
  };
  /** The measure of b[0..j]: the number of consonant-run / vowel-run pairs. */
  const m = (): number => {
    let n = 0;
    let i = 0;
    for (;;) {
      if (i > j) return n;
      if (!cons(i)) break;
      i++;
    }
    i++;
    for (;;) {
      for (;;) {
        if (i > j) return n;
        if (cons(i)) break;
        i++;
      }
      i++;
      n++;
      for (;;) {
        if (i > j) return n;
        if (!cons(i)) break;
        i++;
      }
      i++;
    }
  };
  const vowelInStem = (): boolean => {
    for (let i = 0; i <= j; i++) if (!cons(i)) return true;
    return false;
  };
  const doubleC = (i: number): boolean => i >= 1 && b[i] === b[i - 1] && cons(i);
  /** consonant–vowel–consonant ending at i, the last not w, x or y. */
  const cvc = (i: number): boolean => {
    if (i < 2 || !cons(i) || cons(i - 1) || !cons(i - 2)) return false;
    const ch = b[i];
    return ch !== "w" && ch !== "x" && ch !== "y";
  };
  const ends = (s: string): boolean => {
    const length = s.length;
    if (length > k + 1) return false;
    for (let i = 0; i < length; i++) if (b[k - length + 1 + i] !== s[i]) return false;
    j = k - length;
    return true;
  };
  const setTo = (s: string): void => {
    b = [...b.slice(0, j + 1), ...s.split("")];
    k = j + s.length;
  };
  const r = (s: string): void => {
    if (m() > 0) setTo(s);
  };

  // Step 1ab: plurals and -ed, -ing.
  if (b[k] === "s") {
    if (ends("sses")) k -= 2;
    else if (ends("ies")) setTo("i");
    else if (b[k - 1] !== "s") k--;
  }
  if (ends("eed")) {
    if (m() > 0) k--;
  } else if ((ends("ed") || ends("ing")) && vowelInStem()) {
    k = j;
    if (ends("at")) setTo("ate");
    else if (ends("bl")) setTo("ble");
    else if (ends("iz")) setTo("ize");
    else if (doubleC(k)) {
      k--;
      const ch = b[k];
      if (ch === "l" || ch === "s" || ch === "z") k++;
    } else if ((j = k, m() === 1 && cvc(k))) setTo("e");
  }
  // Step 1c: terminal y to i when there is another vowel in the stem.
  if (ends("y") && vowelInStem()) b[k] = "i";

  // Step 2: double suffixes to single ones.
  if (k > 0) {
    switch (b[k - 1]) {
      case "a":
        if (ends("ational")) r("ate");
        else if (ends("tional")) r("tion");
        break;
      case "c":
        if (ends("enci")) r("ence");
        else if (ends("anci")) r("ance");
        break;
      case "e":
        if (ends("izer")) r("ize");
        break;
      case "l":
        if (ends("bli")) r("ble");
        else if (ends("alli")) r("al");
        else if (ends("entli")) r("ent");
        else if (ends("eli")) r("e");
        else if (ends("ousli")) r("ous");
        break;
      case "o":
        if (ends("ization")) r("ize");
        else if (ends("ation")) r("ate");
        else if (ends("ator")) r("ate");
        break;
      case "s":
        if (ends("alism")) r("al");
        else if (ends("iveness")) r("ive");
        else if (ends("fulness")) r("ful");
        else if (ends("ousness")) r("ous");
        break;
      case "t":
        if (ends("aliti")) r("al");
        else if (ends("iviti")) r("ive");
        else if (ends("biliti")) r("ble");
        break;
      case "g":
        if (ends("logi")) r("log");
        break;
    }
  }

  // Step 3: -ic-, -full, -ness and the like.
  switch (b[k]) {
    case "e":
      if (ends("icate")) r("ic");
      else if (ends("ative")) r("");
      else if (ends("alize")) r("al");
      break;
    case "i":
      if (ends("iciti")) r("ic");
      break;
    case "l":
      if (ends("ical")) r("ic");
      else if (ends("ful")) r("");
      break;
    case "s":
      if (ends("ness")) r("");
      break;
  }

  // Step 4: take off -ant, -ence and the like when the stem is long enough (measure above 1).
  if (k > 0) {
    let matched = false;
    switch (b[k - 1]) {
      case "a":
        matched = ends("al");
        break;
      case "c":
        matched = ends("ance") || ends("ence");
        break;
      case "e":
        matched = ends("er");
        break;
      case "i":
        matched = ends("ic");
        break;
      case "l":
        matched = ends("able") || ends("ible");
        break;
      case "n":
        matched = ends("ant") || ends("ement") || ends("ment") || ends("ent");
        break;
      case "o":
        matched = (ends("ion") && j >= 0 && (b[j] === "s" || b[j] === "t")) || ends("ou");
        break;
      case "s":
        matched = ends("ism");
        break;
      case "t":
        matched = ends("ate") || ends("iti");
        break;
      case "u":
        matched = ends("ous");
        break;
      case "v":
        matched = ends("ive");
        break;
      case "z":
        matched = ends("ize");
        break;
    }
    if (matched && m() > 1) k = j;
  }

  // Step 5: a final -e when the stem is long enough, and a double l.
  j = k;
  if (b[k] === "e") {
    const a = m();
    if (a > 1 || (a === 1 && !cvc(k - 1))) k--;
  }
  if (b[k] === "l" && doubleC(k) && (j = k, m() > 1)) k--;
  return b.slice(0, k + 1).join("");
}
