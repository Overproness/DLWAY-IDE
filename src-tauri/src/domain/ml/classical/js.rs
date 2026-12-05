//! The JavaScript semantics the web's classical training scripts rely on, so a model trained here equals the one the
//! website trains on the same rows (docs/native-port/02 section C): `Number()` and `String()` of a cell, the order an
//! object's keys come back in, `Math.round`, and the scripts' seeded random generator (mulberry32).

use std::collections::HashMap;

/// A cell as the scripts receive it in `hubData` (a parsed record).
#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
}

impl Cell {
    pub fn from_json(value: &serde_json::Value) -> Cell {
        match value {
            serde_json::Value::Null => Cell::Null,
            serde_json::Value::Bool(b) => Cell::Bool(*b),
            serde_json::Value::Number(n) => Cell::Num(n.as_f64().unwrap_or(f64::NAN)),
            serde_json::Value::String(s) => Cell::Str(s.clone()),
            other => Cell::Str(other.to_string()),
        }
    }

    /// `Number(v)`.
    pub fn to_number(&self) -> f64 {
        match self {
            Cell::Undefined => f64::NAN,
            Cell::Null => 0.0,
            Cell::Bool(b) => f64::from(u8::from(*b)),
            Cell::Num(n) => *n,
            Cell::Str(s) => string_to_number(s),
        }
    }

    /// `Number(v) || 0`.
    pub fn to_number_or_zero(&self) -> f64 {
        let n = self.to_number();
        if n.is_nan() || n == 0.0 { 0.0 } else { n }
    }

    /// `String(v)`.
    pub fn to_js_string(&self) -> String {
        match self {
            Cell::Undefined => "undefined".to_string(),
            Cell::Null => "null".to_string(),
            Cell::Bool(b) => b.to_string(),
            Cell::Num(n) => number_to_string(*n),
            Cell::Str(s) => s.clone(),
        }
    }

    /// The scripts' `__isBlank`: null, undefined, or text that is only white space.
    pub fn is_blank(&self) -> bool {
        match self {
            Cell::Undefined | Cell::Null => true,
            other => trim_js(&other.to_js_string()).is_empty(),
        }
    }
}

fn is_js_space(c: char) -> bool {
    matches!(c, '\u{9}' | '\u{a}' | '\u{b}' | '\u{c}' | '\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `String.prototype.trim`.
pub fn trim_js(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// ECMAScript StringToNumber.
pub fn string_to_number(text: &str) -> f64 {
    let s = trim_js(text);
    if s.is_empty() {
        return 0.0;
    }
    let radix = |prefix: &str, base: u32| -> Option<f64> {
        let rest = s.strip_prefix(prefix).or_else(|| s.strip_prefix(&prefix.to_uppercase()))?;
        if rest.is_empty() || !rest.chars().all(|c| c.is_digit(base)) {
            return Some(f64::NAN);
        }
        Some(rest.chars().fold(0f64, |acc, c| acc * f64::from(base) + f64::from(c.to_digit(base).unwrap_or(0))))
    };
    if let Some(n) = radix("0x", 16).or_else(|| radix("0o", 8)).or_else(|| radix("0b", 2)) {
        return n;
    }
    let unsigned = s.strip_prefix(['+', '-']).unwrap_or(s);
    if unsigned == "Infinity" {
        return if s.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    // StrDecimalLiteral: digits, an optional point, optional exponent; at least one digit before the exponent.
    let bytes = unsigned.as_bytes();
    let mut i = 0;
    let mut digits = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
        digits += 1;
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
            digits += 1;
        }
    }
    if digits == 0 {
        return f64::NAN;
    }
    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return f64::NAN;
        }
    }
    if i != bytes.len() {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

/// ECMAScript Number::toString(10): the shortest digits that read back as the same number.
pub fn number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x < 0.0 {
        return format!("-{}", number_to_string(-x));
    }
    let sci = format!("{x:e}");
    let (mantissa, exponent) = sci.split_once('e').unwrap_or((&sci, "0"));
    let digits: String = mantissa.chars().filter(|c| c.is_ascii_digit()).collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().unwrap_or(0) + 1;
    if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let sign = if e >= 0 { "+" } else { "-" };
        if k == 1 {
            format!("{digits}e{sign}{}", e.abs())
        } else {
            format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], e.abs())
        }
    }
}

/// `Math.round`: halves go up (towards +∞).
pub fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x.fract() == 0.0 {
        return x;
    }
    (x + 0.5).floor()
}

/// `Math.sign`.
pub fn js_sign(x: f64) -> f64 {
    if x.is_nan() {
        f64::NAN
    } else if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

/// `x ** y` / `Math.pow` as the browser computes it: correctly rounded (V8 uses LLVM libc's pow). An exponent of 1,
/// 2 or ½ is exact here too; another small whole exponent is multiplied out in double-double arithmetic, which rounds
/// to the same result; anything else uses the platform's pow (accurate to well under a unit in the last place).
pub fn js_pow(x: f64, y: f64) -> f64 {
    if y == 1.0 {
        return x;
    }
    if y == 2.0 {
        return x * x;
    }
    if y == 0.5 && x >= 0.0 && x.is_finite() {
        return x.sqrt();
    }
    if y.fract() == 0.0 && y.abs() <= 64.0 && x.is_finite() && x != 0.0 {
        let n = y.abs() as u32;
        // (hi, lo): a double-double product; two_product with a fused multiply-add keeps the exact error.
        let mul = |(ah, al): (f64, f64), (bh, bl): (f64, f64)| -> (f64, f64) {
            let p = ah * bh;
            let e = ah.mul_add(bh, -p) + (ah * bl + al * bh);
            let s = p + e;
            (s, e - (s - p))
        };
        let mut result = (1.0, 0.0);
        let mut base = (x, 0.0);
        let mut k = n;
        while k > 0 {
            if k & 1 == 1 {
                result = mul(result, base);
            }
            base = mul(base, base);
            k >>= 1;
        }
        let value = result.0 + result.1;
        if value.is_finite() && value != 0.0 {
            return if y < 0.0 { 1.0 / value } else { value };
        }
    }
    x.powf(y)
}

/// The scripts' seeded generator (`seededRandomSnippet` in classicalCodeGenerator.ts): mulberry32.
#[derive(Debug, Clone)]
pub struct Rng {
    state: u32,
}

impl Rng {
    pub fn new(seed: u32) -> Rng {
        Rng { state: seed }
    }

    pub fn next(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6D2B_79F5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

/// The seed a script is given: `Math.trunc(seed) >>> 0`.
pub fn seed_of(seed: f64) -> u32 {
    if !seed.is_finite() {
        return 0;
    }
    let t = seed.trunc();
    (t.rem_euclid(4_294_967_296.0)) as u32
}

fn array_index(key: &str) -> Option<u32> {
    if key == "0" {
        return Some(0);
    }
    if key.is_empty() || key.starts_with('0') || !key.bytes().all(|b| b.is_ascii_digit()) || key.len() > 10 {
        return None;
    }
    key.parse::<u64>().ok().filter(|n| *n < u64::from(u32::MAX)).map(|n| n as u32)
}

/// A plain JavaScript object used as a map from strings: keys that are array indices come back first, in numeric
/// order, then the others in the order they were first set. Sums over `Object.values` depend on this order.
#[derive(Debug, Clone, PartialEq)]
pub struct JsMap<V> {
    entries: Vec<(String, V)>,
    index: HashMap<String, usize>,
}

impl<V> Default for JsMap<V> {
    fn default() -> Self {
        JsMap { entries: Vec::new(), index: HashMap::new() }
    }
}

impl<V> JsMap<V> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, key: &str) -> Option<&V> {
        self.index.get(key).map(|i| &self.entries[*i].1)
    }

    pub fn get_mut(&mut self, key: &str) -> Option<&mut V> {
        match self.index.get(key) {
            Some(i) => Some(&mut self.entries[*i].1),
            None => None,
        }
    }

    pub fn insert(&mut self, key: String, value: V) {
        if let Some(i) = self.index.get(&key) {
            self.entries[*i].1 = value;
        } else {
            self.index.insert(key.clone(), self.entries.len());
            self.entries.push((key, value));
        }
    }

    /// `obj[key] = obj[key] || default` then a mutable reference.
    pub fn entry_or(&mut self, key: &str, default: impl FnOnce() -> V) -> &mut V {
        if !self.index.contains_key(key) {
            self.insert(key.to_string(), default());
        }
        let i = self.index[key];
        &mut self.entries[i].1
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The keys in JavaScript's order.
    fn order(&self) -> Vec<usize> {
        let mut ints: Vec<(u32, usize)> = Vec::new();
        let mut others: Vec<usize> = Vec::new();
        for (i, (key, _)) in self.entries.iter().enumerate() {
            match array_index(key) {
                Some(n) => ints.push((n, i)),
                None => others.push(i),
            }
        }
        ints.sort_by_key(|(n, _)| *n);
        ints.into_iter().map(|(_, i)| i).chain(others).collect()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.order().into_iter().map(move |i| (&self.entries[i].0, &self.entries[i].1))
    }

    pub fn keys(&self) -> Vec<String> {
        self.iter().map(|(k, _)| k.clone()).collect()
    }

    pub fn values(&self) -> Vec<&V> {
        self.iter().map(|(_, v)| v).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_read_and_print_as_javascript_does() {
        for (text, expected) in [("", 0.0), ("  12 ", 12.0), ("1e3", 1000.0), (".5", 0.5), ("5.", 5.0), ("0x10", 16.0), ("-Infinity", f64::NEG_INFINITY), ("+3", 3.0)] {
            assert_eq!(string_to_number(text), expected, "{text:?}");
        }
        for text in ["abc", "inf", "NaN", "1e", "1_000", "0x", "-0x10", "1 2", "infinity"] {
            assert!(string_to_number(text).is_nan(), "{text:?}");
        }
        for (x, expected) in [(5.0, "5"), (5.1, "5.1"), (0.1 + 0.2, "0.30000000000000004"), (1e21, "1e+21"), (1e-7, "1e-7"), (123456789012345680000.0, "123456789012345680000"), (0.000001, "0.000001"), (-2.5, "-2.5"), (1.5e-10, "1.5e-10")] {
            assert_eq!(number_to_string(x), expected);
        }
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(Cell::Str(" ".into()).to_number_or_zero(), 0.0);
        assert!(Cell::Str(" \t".into()).is_blank());
        assert_eq!(Cell::Num(3.0).to_js_string(), "3");
    }

    #[test]
    fn mulberry32_matches_the_scripts() {
        // Values from the JavaScript snippet with seed 42.
        let mut rng = Rng::new(42);
        let first: Vec<f64> = (0..3).map(|_| rng.next()).collect();
        assert_eq!(first, [0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
        assert_eq!(seed_of(-1.0), u32::MAX);
        assert_eq!(seed_of(42.9), 42);
    }

    #[test]
    fn object_keys_come_back_in_javascripts_order() {
        let mut map = JsMap::new();
        for key in ["setosa", "10", "2", "versicolor", "01", "2"] {
            *map.entry_or(key, || 0) += 1;
        }
        assert_eq!(map.keys(), ["2", "10", "setosa", "versicolor", "01"]);
        assert_eq!(*map.get("2").unwrap(), 2);
    }
}
