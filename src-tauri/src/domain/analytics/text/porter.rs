//! Port of the web's `lib/text/porter.ts`: the Porter stemmer with Martin Porter's three later corrections (NLTK's
//! `MARTIN_EXTENSIONS`), step for step as the web writes it (the indices may go below zero there, read as "nothing").

use super::js;

struct Stem {
    b: Vec<u8>,
    /// Index of the last letter.
    k: isize,
    /// End of the stem left when a suffix is taken off.
    j: isize,
}

impl Stem {
    fn at(&self, i: isize) -> Option<u8> {
        if i < 0 {
            None
        } else {
            self.b.get(i as usize).copied()
        }
    }

    fn cons(&self, i: isize) -> bool {
        match self.at(i) {
            Some(b'a' | b'e' | b'i' | b'o' | b'u') => false,
            Some(b'y') => {
                if i == 0 {
                    true
                } else {
                    !self.cons(i - 1)
                }
            }
            _ => true,
        }
    }

    /// The measure of b[0..=j]: the number of consonant-run / vowel-run pairs.
    fn m(&self) -> usize {
        let (mut n, mut i) = (0, 0isize);
        loop {
            if i > self.j {
                return n;
            }
            if !self.cons(i) {
                break;
            }
            i += 1;
        }
        i += 1;
        loop {
            loop {
                if i > self.j {
                    return n;
                }
                if self.cons(i) {
                    break;
                }
                i += 1;
            }
            i += 1;
            n += 1;
            loop {
                if i > self.j {
                    return n;
                }
                if !self.cons(i) {
                    break;
                }
                i += 1;
            }
            i += 1;
        }
    }

    fn vowel_in_stem(&self) -> bool {
        (0..=self.j).any(|i| !self.cons(i))
    }

    fn double_c(&self, i: isize) -> bool {
        i >= 1 && self.at(i) == self.at(i - 1) && self.cons(i)
    }

    /// consonant–vowel–consonant ending at i, the last not w, x or y.
    fn cvc(&self, i: isize) -> bool {
        if i < 2 || !self.cons(i) || self.cons(i - 1) || !self.cons(i - 2) {
            return false;
        }
        !matches!(self.at(i), Some(b'w' | b'x' | b'y'))
    }

    fn ends(&mut self, s: &str) -> bool {
        let length = s.len() as isize;
        if length > self.k + 1 {
            return false;
        }
        for (i, c) in s.bytes().enumerate() {
            if self.at(self.k - length + 1 + i as isize) != Some(c) {
                return false;
            }
        }
        self.j = self.k - length;
        true
    }

    fn set_to(&mut self, s: &str) {
        self.b.truncate((self.j + 1).max(0) as usize);
        self.b.extend_from_slice(s.as_bytes());
        self.k = self.j + s.len() as isize;
    }

    fn r(&mut self, s: &str) {
        if self.m() > 0 {
            self.set_to(s);
        }
    }
}

/// `porterStem`: the word in lower case, cut back to its stem when it is all a–z and longer than two letters.
pub fn stem(input: &str) -> String {
    let word = js::lower(input);
    if js::length(&word) <= 2 || !word.bytes().all(|c| c.is_ascii_lowercase()) || word.is_empty() {
        return word;
    }
    let mut s = Stem { b: word.into_bytes(), k: 0, j: 0 };
    s.k = s.b.len() as isize - 1;

    // Step 1ab: plurals and -ed, -ing.
    if s.at(s.k) == Some(b's') {
        if s.ends("sses") {
            s.k -= 2;
        } else if s.ends("ies") {
            s.set_to("i");
        } else if s.at(s.k - 1) != Some(b's') {
            s.k -= 1;
        }
    }
    if s.ends("eed") {
        if s.m() > 0 {
            s.k -= 1;
        }
    } else if (s.ends("ed") || s.ends("ing")) && s.vowel_in_stem() {
        s.k = s.j;
        if s.ends("at") {
            s.set_to("ate");
        } else if s.ends("bl") {
            s.set_to("ble");
        } else if s.ends("iz") {
            s.set_to("ize");
        } else if s.double_c(s.k) {
            s.k -= 1;
            if matches!(s.at(s.k), Some(b'l' | b's' | b'z')) {
                s.k += 1;
            }
        } else {
            s.j = s.k;
            if s.m() == 1 && s.cvc(s.k) {
                s.set_to("e");
            }
        }
    }
    // Step 1c: terminal y to i when there is another vowel in the stem.
    if s.ends("y") && s.vowel_in_stem() {
        let k = s.k as usize;
        s.b[k] = b'i';
    }

    // Step 2: double suffixes to single ones.
    if s.k > 0 {
        match s.at(s.k - 1) {
            Some(b'a') => {
                if s.ends("ational") {
                    s.r("ate");
                } else if s.ends("tional") {
                    s.r("tion");
                }
            }
            Some(b'c') => {
                if s.ends("enci") {
                    s.r("ence");
                } else if s.ends("anci") {
                    s.r("ance");
                }
            }
            Some(b'e') => {
                if s.ends("izer") {
                    s.r("ize");
                }
            }
            Some(b'l') => {
                if s.ends("bli") {
                    s.r("ble");
                } else if s.ends("alli") {
                    s.r("al");
                } else if s.ends("entli") {
                    s.r("ent");
                } else if s.ends("eli") {
                    s.r("e");
                } else if s.ends("ousli") {
                    s.r("ous");
                }
            }
            Some(b'o') => {
                if s.ends("ization") {
                    s.r("ize");
                } else if s.ends("ation") {
                    s.r("ate");
                } else if s.ends("ator") {
                    s.r("ate");
                }
            }
            Some(b's') => {
                if s.ends("alism") {
                    s.r("al");
                } else if s.ends("iveness") {
                    s.r("ive");
                } else if s.ends("fulness") {
                    s.r("ful");
                } else if s.ends("ousness") {
                    s.r("ous");
                }
            }
            Some(b't') => {
                if s.ends("aliti") {
                    s.r("al");
                } else if s.ends("iviti") {
                    s.r("ive");
                } else if s.ends("biliti") {
                    s.r("ble");
                }
            }
            Some(b'g') => {
                if s.ends("logi") {
                    s.r("log");
                }
            }
            _ => {}
        }
    }

    // Step 3: -ic-, -full, -ness and the like.
    match s.at(s.k) {
        Some(b'e') => {
            if s.ends("icate") {
                s.r("ic");
            } else if s.ends("ative") {
                s.r("");
            } else if s.ends("alize") {
                s.r("al");
            }
        }
        Some(b'i') => {
            if s.ends("iciti") {
                s.r("ic");
            }
        }
        Some(b'l') => {
            if s.ends("ical") {
                s.r("ic");
            } else if s.ends("ful") {
                s.r("");
            }
        }
        Some(b's') => {
            if s.ends("ness") {
                s.r("");
            }
        }
        _ => {}
    }

    // Step 4: take off -ant, -ence and the like when the stem is long enough (measure above 1).
    if s.k > 0 {
        let matched = match s.at(s.k - 1) {
            Some(b'a') => s.ends("al"),
            Some(b'c') => s.ends("ance") || s.ends("ence"),
            Some(b'e') => s.ends("er"),
            Some(b'i') => s.ends("ic"),
            Some(b'l') => s.ends("able") || s.ends("ible"),
            Some(b'n') => s.ends("ant") || s.ends("ement") || s.ends("ment") || s.ends("ent"),
            Some(b'o') => (s.ends("ion") && s.j >= 0 && matches!(s.at(s.j), Some(b's' | b't'))) || s.ends("ou"),
            Some(b's') => s.ends("ism"),
            Some(b't') => s.ends("ate") || s.ends("iti"),
            Some(b'u') => s.ends("ous"),
            Some(b'v') => s.ends("ive"),
            Some(b'z') => s.ends("ize"),
            _ => false,
        };
        if matched && s.m() > 1 {
            s.k = s.j;
        }
    }

    // Step 5: a final -e when the stem is long enough, and a double l.
    s.j = s.k;
    if s.at(s.k) == Some(b'e') {
        let a = s.m();
        if a > 1 || (a == 1 && !s.cvc(s.k - 1)) {
            s.k -= 1;
        }
    }
    if s.at(s.k) == Some(b'l') && s.double_c(s.k) {
        s.j = s.k;
        if s.m() > 1 {
            s.k -= 1;
        }
    }
    let end = ((s.k + 1).max(0) as usize).min(s.b.len());
    String::from_utf8(s.b[..end].to_vec()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    #[test]
    fn stems_as_porter() {
        for (word, stem) in [("caresses", "caress"), ("ponies", "poni"), ("running", "run"), ("relational", "relat"), ("generalization", "gener"), ("happy", "happi"), ("controlling", "control"), ("Ab", "ab"), ("café", "café")] {
            assert_eq!(super::stem(word), stem, "{word}");
        }
    }
}
