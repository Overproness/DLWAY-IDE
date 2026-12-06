//! Port of the web's `lib/text/sentiment.ts`: lexicon-based sentiment for English text in the way of VADER (negation,
//! intensifiers, capitals, exclamation marks, "but"), squashed to −1…+1. The tables are the web's (generated from it).
//!
//! One JavaScript quirk is kept: the web looks words up in plain objects, so "constructor" (and a token "__proto__")
//! finds a built-in of every object instead of a number, and the score of the text becomes NaN ("neutral").

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use super::js;

/// The lexicon, as the web adds it (a later list overrides an earlier one for a word in both).
const LEXICON_LISTS: [(f64, &str); 10] = [
    (3.4, "love loved loves loving amazing awesome fantastic superb outstanding perfect perfectly flawless brilliant wonderful excellent incredible delighted thrilled adore adored"),
    (2.8, "great terrific fabulous gorgeous beautiful lovely impressive recommend recommended happy pleased satisfied enjoy enjoyed enjoying favorite favourite best reliable"),
    (2.1, "good nice fine solid comfortable useful helpful friendly easy smooth fast quick works worked improved improvement thanks thank glad pleasant decent sturdy affordable"),
    (1.2, "ok okay fair acceptable adequate alright cool like liked"),
    (-1.2, "meh mediocre average slow lacking dull plain overpriced pricey noisy cheap flimsy"),
    (-2.1, "bad poor disappointing disappointed annoying annoyed unhappy slow broken difficult confusing late missing wrong useless rude unreliable uncomfortable faulty defective damaged waste stuck lag laggy"),
    (-2.8, "terrible awful horrible dreadful pathetic worthless garbage junk trash hate hated angry furious unacceptable ridiculous refund scam fraud"),
    (-3.4, "worst disgusting appalling atrocious horrendous abysmal nightmare disaster outrageous catastrophic"),
    (1.8, "refunded resolved fixed solved"),
    (-1.6, "complaint problem problems issue issues error errors fail failed fails failure crash crashed crashes bug bugs"),
];
const EMOTICONS: [(&str, f64); 21] = [
    (":)", 1.6),
    (":-)", 1.6),
    (":d", 2.3),
    (":-d", 2.3),
    ("<3", 2.7),
    (";)", 1.0),
    (":(", -1.9),
    (":-(", -1.9),
    (":/", -1.0),
    (":'(", -2.2),
    ("👍", 2.2),
    ("😀", 2.4),
    ("😍", 3.0),
    ("❤", 2.8),
    ("❤️", 2.8),
    ("😡", -2.8),
    ("👎", -2.2),
    ("😞", -2.0),
    ("😢", -2.2),
    ("🙂", 1.6),
    ("😊", 2.2),
];
const NEGATIONS: [&str; 30] = ["not", "no", "never", "none", "nobody", "nothing", "nowhere", "neither", "nor", "cannot", "hardly", "barely", "scarcely", "without", "n't", "isn't", "wasn't", "aren't", "weren't", "don't", "doesn't", "didn't", "can't", "couldn't", "won't", "wouldn't", "shouldn't", "hasn't", "haven't", "hadn't"];
const BOOSTERS: [(&str, f64); 23] = [
    ("very", 0.293),
    ("really", 0.293),
    ("extremely", 0.4),
    ("absolutely", 0.4),
    ("totally", 0.35),
    ("completely", 0.35),
    ("incredibly", 0.4),
    ("so", 0.25),
    ("highly", 0.3),
    ("super", 0.3),
    ("especially", 0.25),
    ("particularly", 0.2),
    ("quite", 0.15),
    ("truly", 0.3),
    ("utterly", 0.4),
    ("slightly", -0.25),
    ("somewhat", -0.2),
    ("kind of", -0.2),
    ("kinda", -0.2),
    ("barely", -0.3),
    ("marginally", -0.25),
    ("a bit", -0.2),
    ("little", -0.2),
];

struct Tables {
    lexicon: HashMap<&'static str, f64>,
    emoticons: HashMap<&'static str, f64>,
    negations: HashSet<&'static str>,
    boosters: HashMap<&'static str, f64>,
}

fn tables() -> &'static Tables {
    static TABLES: OnceLock<Tables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let mut lexicon = HashMap::new();
        for (value, words) in LEXICON_LISTS {
            for w in words.split_whitespace() {
                lexicon.insert(w, value);
            }
        }
        Tables { lexicon, emoticons: EMOTICONS.into_iter().collect(), negations: NEGATIONS.into_iter().collect(), boosters: BOOSTERS.into_iter().collect() }
    })
}

/// A key of every JavaScript object (what `{}[key]` finds when the table has no such word).
fn built_in(key: &str) -> bool {
    key == "constructor" || key == "__proto__"
}

/// `SentimentResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct Sentiment {
    pub compound: f64,
    pub positive: f64,
    pub negative: f64,
    pub neutral: f64,
    pub label: &'static str,
}

const EMOJI: [char; 10] = ['\u{1F44D}', '\u{1F44E}', '\u{1F600}', '\u{1F60D}', '\u{2764}', '\u{1F621}', '\u{1F61E}', '\u{1F622}', '\u{1F642}', '\u{1F60A}'];

/// Cuts punctuation stuck to a word, apart from the apostrophe of a contraction and the marks of an emoticon.
fn bare(token: &str) -> String {
    let lowered = js::lower(token);
    let keep_start = |c: char| js::is_letter_or_number(c) || matches!(c, '\'' | '<' | ':' | ';') || EMOJI.contains(&c);
    let keep_end = |c: char| js::is_letter_or_number(c) || matches!(c, '\'' | '>' | ')' | '(' | '\\' | '/' | 'd' | 'D' | '\u{FE0F}') || EMOJI.contains(&c);
    let s = lowered.trim_start_matches(|c: char| !keep_start(c));
    s.trim_end_matches(|c: char| !keep_end(c)).to_string()
}

fn has_ascii_letter(t: &str) -> bool {
    t.bytes().any(|b| b.is_ascii_alphabetic())
}

/// `scoreSentiment` with its thresholds (positive at or above, negative at or below).
pub fn score(text: &str, positive_at: f64, negative_at: f64) -> Sentiment {
    let t = tables();
    let raw = text.replace('\u{2019}', "'");
    // Tokens keep their case (for the capitals rule).
    let tokens = js::words_by_space(&raw);
    let shouting = |t: &str| has_ascii_letter(t) && t == js::upper(t) && js::length(t) > 1;
    let capitalised = tokens.iter().filter(|t| shouting(t)).count();
    let has_mixed_case = capitalised > 0 && capitalised < tokens.iter().filter(|t| has_ascii_letter(t)).count();
    let lowered: Vec<String> = tokens.iter().map(|t| bare(t)).collect();
    let mut values: Vec<f64> = Vec::with_capacity(tokens.len());
    for i in 0..tokens.len() {
        let w = lowered[i].as_str();
        let token_lower = js::lower(tokens[i]);
        let mut valence = if let Some(v) = t.lexicon.get(w) {
            *v
        } else if built_in(w) {
            f64::NAN
        } else if let Some(v) = t.emoticons.get(w) {
            *v
        } else if let Some(v) = t.emoticons.get(token_lower.as_str()) {
            *v
        } else if built_in(&token_lower) {
            f64::NAN
        } else {
            0.0
        };
        if valence == 0.0 {
            values.push(0.0);
            continue;
        }
        if has_mixed_case && shouting(tokens[i]) {
            valence += if valence > 0.0 { 0.733 } else { -0.733 };
        }
        // The three words before it: boosters (nearest counting most) and negations.
        let mut negated = false;
        for back in 1..=3usize {
            if back > i {
                break;
            }
            let prev = lowered[i - back].as_str();
            let boost = if built_in(prev) && prev == "constructor" { Some(f64::NAN) } else { t.boosters.get(prev).copied() };
            if let Some(boost) = boost {
                let weight = 1.0 - (back as f64 - 1.0) * 0.05 - if back > 1 { 0.05 } else { 0.0 };
                valence += (if valence > 0.0 { boost } else { -boost }) * weight;
            }
            if t.negations.contains(prev) || prev.ends_with("n't") {
                negated = true;
            }
        }
        if negated {
            valence *= -0.74;
        }
        values.push(valence);
    }
    // "but": what is said before it counts half, what comes after it one and a half times as much.
    if let Some(but) = lowered.iter().position(|w| w == "but") {
        for (i, v) in values.iter_mut().enumerate() {
            *v *= if i < but { 0.5 } else if i > but { 1.5 } else { 1.0 };
        }
    }
    let mut sum = values.iter().fold(0.0, |s, v| s + v);
    // Emphasis: exclamation marks (up to four) and question-mark runs add to whichever side already leads.
    let exclaims = raw.matches('!').count().min(4) as f64;
    let emphasis = exclaims * 0.292 + if raw.contains("??") { 0.18 } else { 0.0 };
    if sum > 0.0 {
        sum += emphasis;
    } else if sum < 0.0 {
        sum -= emphasis;
    }
    let compound = js::max(-1.0, js::min(1.0, sum / (sum * sum + 15.0).sqrt()));
    let pos = values.iter().filter(|v| **v > 0.0).fold(0.0, |s, v| s + v + 1.0);
    let neg = values.iter().filter(|v| **v < 0.0).fold(0.0, |s, v| s + v.abs() - 1.0);
    let neu = values.iter().filter(|v| **v == 0.0).count() as f64;
    let total = pos + neg + neu;
    let total = if total == 0.0 || total.is_nan() { 1.0 } else { total };
    let label = if compound >= positive_at {
        "positive"
    } else if compound <= negative_at {
        "negative"
    } else {
        "neutral"
    };
    Sentiment { compound, positive: pos / total, negative: neg / total, neutral: neu / total, label }
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_negation_emphasis_and_but() {
        assert!(super::score("This is great!", 0.05, -0.05).compound > 0.5);
        assert!(super::score("This is not good", 0.05, -0.05).compound < 0.0);
        assert_eq!(super::score("It was ok", 0.05, -0.05).label, "positive");
        assert!(super::score("the constructor was great", 0.05, -0.05).compound.is_nan());
    }
}
