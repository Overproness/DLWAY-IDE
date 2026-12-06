//! The web's hand-written analytics in Rust (docs/native-port/05): one module per web folder, ported function by
//! function so the answers match the website's. Each is held to the web's own outputs by the golden test below
//! (fixture written by `scripts/parity/analytics-golden.mjs` from the vendored code).
//!
//! Not wired to the Studio yet: the web calls these functions synchronously from its screens, so an override cannot
//! swap in an IPC call without the web's callers changing (plan 05 step 7, which needs the web repository).

pub mod json;
pub mod stats;
pub mod text;
pub mod vision;

use serde_json::Value;

/// Runs a ported function by the web's module path under `lib/` (`stats/descriptive`) and its name.
pub fn call(module: &str, name: &str, args: &[Value]) -> Result<Value, String> {
    match module.split_once('/') {
        Some(("stats", file)) => stats::call(file, name, args),
        Some(("text", file)) => text::call(file, name, args),
        Some(("vision", file)) => vision::call(file, name, args),
        _ => Err(format!("lib/{module} is not ported")),
    }
}

#[cfg(test)]
mod golden {
    use super::json::number_of;
    use serde_json::Value;

    const FIXTURE: &str = include_str!("../../../tests/fixtures/analytics_golden.json");

    fn is_number(v: &Value) -> bool {
        v.is_number() || (v.is_object() && v.get("$f").is_some() && v.as_object().map_or(0, |o| o.len()) == 1)
    }

    /// Functions whose answer is where a numerical search stopped (Nelder–Mead under exponential smoothing and ARIMA):
    /// the last bit of a `ln` or `tanh` differs between V8's and the platform's maths library, and the search can stop
    /// a hair away. Held to 1e-6 instead of 1e-9 (on 5 December only one case needed it, at 1e-8).
    const SEARCHED: [&str; 6] = ["fitEts", "forecastSheet", "$etsForecast", "fitArima", "autoArima", "$arimaForecast"];

    /// Equal as the golden file means it: numbers to `tolerance` relative (NaN equals NaN), everything else exactly.
    fn same(expected: &Value, actual: &Value, at: &str, tolerance: f64, problems: &mut Vec<String>) {
        if is_number(expected) && is_number(actual) {
            let (e, a) = (number_of(expected).unwrap(), number_of(actual).unwrap());
            let ok = (e.is_nan() && a.is_nan()) || e == a || (e.is_finite() && a.is_finite() && (e - a).abs() <= tolerance * f64::max(1.0, e.abs().max(a.abs())));
            if !ok {
                problems.push(format!("{at}: {a} ≠ {e}"));
            }
            return;
        }
        match (expected, actual) {
            (Value::Array(e), Value::Array(a)) => {
                if e.len() != a.len() {
                    problems.push(format!("{at}: {} items ≠ {}", a.len(), e.len()));
                    return;
                }
                for (i, (x, y)) in e.iter().zip(a).enumerate() {
                    same(x, y, &format!("{at}[{i}]"), tolerance, problems);
                }
            }
            (Value::Object(e), Value::Object(a)) => {
                let mut keys: Vec<&String> = e.keys().chain(a.keys()).collect();
                keys.sort();
                keys.dedup();
                for k in keys {
                    match (e.get(k), a.get(k)) {
                        (Some(x), Some(y)) => same(x, y, &format!("{at}.{k}"), tolerance, problems),
                        (Some(_), None) => problems.push(format!("{at}.{k}: missing")),
                        (None, Some(_)) => problems.push(format!("{at}.{k}: not in the web's output")),
                        (None, None) => {}
                    }
                }
            }
            _ if expected == actual => {}
            _ => problems.push(format!("{at}: {actual} ≠ {expected}")),
        }
    }

    fn splits_words(module: &str, name: &str) -> bool {
        matches!((module, name), ("text/tokenize", "words" | "cleanTokens") | ("text/keywords", "topNgrams" | "chiSquareTerms") | ("text/similarity", _))
    }

    fn has_page_only_text(v: &Value) -> bool {
        match v {
            Value::String(s) => super::text::tokenize::page_only(s),
            Value::Array(items) => items.iter().any(has_page_only_text),
            Value::Object(o) => o.values().any(has_page_only_text),
            _ => false,
        }
    }

    #[test]
    fn ported_functions_give_the_webs_outputs() {
        let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
        let cases = fixture["cases"].as_array().unwrap();
        let mut problems = Vec::new();
        let mut ported = 0;
        for case in cases {
            let (module, name) = (case["module"].as_str().unwrap(), case["fn"].as_str().unwrap());
            let args = case["args"].as_array().unwrap();
            let label = format!("{module}.{name}({})", serde_json::to_string(args).unwrap().chars().take(80).collect::<String>());
            // Words of Chinese, Japanese, Thai… are split by ICU's dictionaries and models, which ICU4X follows only
            // in part: the desktop leaves such texts to the page (`text::tokenize::page_only`).
            if splits_words(module, name) && args.iter().any(has_page_only_text) {
                continue;
            }
            let outcome = std::panic::catch_unwind(|| super::call(module, name, args));
            let Ok(outcome) = outcome else {
                problems.push(format!("{label}: panicked"));
                continue;
            };
            match outcome {
                Ok(actual) => {
                    ported += 1;
                    match case.get("output") {
                        Some(expected) => same(expected, &actual, &label, if SEARCHED.contains(&name) { 1e-6 } else { 1e-9 }, &mut problems),
                        None => problems.push(format!("{label}: the web threw ({}), Rust did not", case["error"])),
                    }
                }
                Err(error) if error.ends_with("is not ported") => problems.push(format!("{label}: not ported")),
                Err(error) => match case.get("error").and_then(Value::as_str) {
                    Some(expected) if expected == error => {}
                    Some(expected) => problems.push(format!("{label}: threw \"{error}\", the web \"{expected}\"")),
                    None => problems.push(format!("{label}: {error}")),
                },
            }
        }
        assert!(problems.is_empty(), "{} of {} cases differ ({ported} ran):\n{}", problems.len(), cases.len(), problems.join("\n"));
    }
}
