//! The JavaScript and SheetJS behaviour a workbook's table depends on, so the native reader gives the web parser's
//! table (`lib/dataHub/parse/xlsx.ts`: SheetJS 0.20.3 `XLSX.read(…, { cellDates: true })`, then
//! `sheet_to_json(…, { header: 1, raw: true, defval: "" })`, dates written with `toISOString()`).
//!
//! - [`number_to_string`] is JavaScript's `String(n)`: a number in a column that also holds text becomes that text.
//! - [`format_is_date`] is SheetJS's `fmt_is_date`, which decides whether a number cell of an `.xlsx` is a date.
//! - [`numdate`] (`.xlsx`, `.ods`) and [`parse_date_code`] (`.xls`, `.xlsb`) turn a serial date into the date's face
//!   value, as SheetJS does for each format (they round differently).
//! - [`Dates::iso`] then does what `sheet_to_json` and `toISOString` do with it: the face value is read as the
//!   computer's local time (`utc_to_local`) and written as UTC. So the text depends on the time zone, with its full
//!   history (a time-only cell is a date in 1899, when most zones kept local mean time), exactly as in the page.

use chrono::{DateTime, Datelike, NaiveDate, NaiveDateTime, Offset, TimeDelta, TimeZone, Timelike};
use chrono_tz::Tz;

/// `String(n)` in JavaScript (ECMA-262 `Number::toString`, radix 10).
pub fn number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value == 0.0 {
        return "0".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    // Whole numbers JavaScript holds exactly are written as integers (the common case, and quick).
    if value.fract() == 0.0 && value.abs() < 9_007_199_254_740_992.0 {
        return (value as i64).to_string();
    }
    if value < 0.0 {
        return format!("-{}", number_to_string(-value));
    }
    // Rust's `{:e}` writes the shortest digits that read back as the same number, as JavaScript does.
    let scientific = format!("{value:e}");
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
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
        let sign = if e < 0 { '-' } else { '+' };
        if k == 1 {
            format!("{digits}e{sign}{}", e.abs())
        } else {
            format!("{}.{}e{sign}{}", &digits[..1], &digits[1..], e.abs())
        }
    }
}

/// `n.toPrecision(precision)` in JavaScript, for finite `n`.
fn to_precision(value: f64, precision: usize) -> String {
    if value == 0.0 {
        return if precision > 1 { format!("0.{}", "0".repeat(precision - 1)) } else { "0".into() };
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let scientific = format!("{:.*e}", precision - 1, value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let e = exponent.parse::<i32>().unwrap_or(0);
    let body = if e < -6 || e >= precision as i32 {
        let rest = if digits.len() > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        format!("{}{rest}e{}{}", &digits[..1], if e < 0 { '-' } else { '+' }, e.abs())
    } else if e >= 0 {
        let whole = (e + 1) as usize;
        if whole >= digits.len() { digits } else { format!("{}.{}", &digits[..whole], &digits[whole..]) }
    } else {
        format!("0.{}{digits}", "0".repeat((-e - 1) as usize))
    };
    format!("{sign}{body}")
}

/// SheetJS's `SSF_normalize_xl_unsafe`: the number cut to the digits Excel keeps.
fn normalize_xl(value: f64) -> f64 {
    fn cut(text: &str) -> String {
        if text.contains('.') {
            let keep = if text.starts_with("0.") { 17 } else { 16 };
            text.chars().take(keep).collect()
        } else {
            let length = text.chars().count();
            let kept: String = text.chars().take(15).collect();
            format!("{kept}{}", "0".repeat(length.saturating_sub(15)))
        }
    }
    let text = to_precision(value, 16);
    let normalized = match text.find('e') {
        Some(at) => format!("{}{}", cut(&text[..at]), &text[at..]),
        None => cut(&text),
    };
    normalized.parse().unwrap_or(value)
}

/// SheetJS's `fmt_is_date`: whether a number format shows a date or a time. Ported character for character
/// (including its quirks: any `e`, `g` or `b` outside quotes counts as a date part).
pub fn format_is_date(format: &str) -> bool {
    let s: Vec<char> = format.chars().collect();
    let n = s.len();
    // `charAt` past the end is the empty string; '\0' stands for it and matches no case below.
    let at = |i: usize| s.get(i).copied().unwrap_or('\0');
    let upper = |from: usize, count: usize| -> String { s.iter().skip(from).take(count).collect::<String>().to_uppercase() };
    let mut i = 0usize;
    while i < n {
        let c = s[i];
        match c {
            'G' => {
                if is_general(&s, i) {
                    i += 6;
                }
                i += 1;
            }
            '"' => {
                loop {
                    i += 1;
                    if !(at(i) != '"' && i < n) {
                        break;
                    }
                }
                i += 1;
            }
            '\\' | '_' => i += 2,
            '@' => i += 1,
            'B' | 'b' | 'M' | 'D' | 'Y' | 'H' | 'S' | 'E' | 'm' | 'd' | 'y' | 'h' | 's' | 'e' | 'g' => return true,
            'A' | 'a' | '上' => {
                if upper(i, 3) == "A/P" || upper(i, 5) == "AM/PM" || upper(i, 5) == "上午/下午" {
                    return true;
                }
                i += 1;
            }
            '[' => {
                let mut group = String::from('[');
                loop {
                    let ch = at(i);
                    i += 1;
                    if ch == ']' || i >= n {
                        break;
                    }
                    group.push(at(i));
                }
                if is_abstime(&group) {
                    return true;
                }
            }
            '.' | '0' | '#' => loop {
                if i >= n {
                    break;
                }
                i += 1;
                // Past the end `charAt` gives "", which `indexOf` finds at 0: the loop goes on and stops at the test above.
                let ch = at(i);
                let digit_like = i >= n
                    || "0#?.,E+-%".contains(ch)
                    || (ch == '\\' && at(i + 1) == '-' && (i + 2 >= n || at(i + 2) == '0' || at(i + 2) == '#'));
                if !digit_like {
                    break;
                }
            },
            '?' => loop {
                i += 1;
                if at(i) != '?' || i >= n {
                    break;
                }
            },
            '*' => {
                i += 1;
                if at(i) == ' ' || at(i) == '*' {
                    i += 1;
                }
            }
            '1'..='9' => loop {
                if i >= n {
                    break;
                }
                i += 1;
                if i < n && !at(i).is_ascii_digit() {
                    break;
                }
            },
            _ => i += 1,
        }
    }
    false
}

fn is_general(s: &[char], i: usize) -> bool {
    s.len() >= i + 7 && s[i..i + 7].iter().map(|c| c.to_ascii_lowercase()).eq("general".chars())
}

/// SheetJS's `SSF_abstime` (`/\[[HhMmSsชนท]*\]/`), searched anywhere in `group`.
fn is_abstime(group: &str) -> bool {
    let chars: Vec<char> = group.chars().collect();
    (0..chars.len()).any(|start| {
        if chars[start] != '[' {
            return false;
        }
        let mut j = start + 1;
        while j < chars.len() && matches!(chars[j], 'H' | 'h' | 'M' | 'm' | 'S' | 's' | '\u{0E0A}' | '\u{0E19}' | '\u{0E17}') {
            j += 1;
        }
        j < chars.len() && chars[j] == ']'
    })
}

/// The format SheetJS uses for a built-in number format id that the workbook does not define (`table_fmt`,
/// `SSFImplicit`), when it is one the reader did not name. Only the ids whose answer to [`format_is_date`] could differ
/// from "General" matter.
pub fn implicit_format(id: u32) -> Option<&'static str> {
    match id {
        14 | 27..=31 | 36 | 50..=58 | 71 | 72 => Some("m/d/yy"),
        15 | 73 => Some("d-mmm-yy"),
        16 | 74 => Some("d-mmm"),
        17 | 75 => Some("mmm-yy"),
        18 => Some("h:mm AM/PM"),
        19 => Some("h:mm:ss AM/PM"),
        20 | 76 => Some("h:mm"),
        21 | 32..=35 | 77 => Some("h:mm:ss"),
        22 | 78 => Some("m/d/yy h:mm"),
        45 | 79 => Some("mm:ss"),
        46 | 80 => Some("[h]:mm:ss"),
        47 | 81 => Some("mmss.0"),
        _ => None,
    }
}

/// `Date.UTC(1899, 11, 30)`.
const DNTHRESH: f64 = -2_209_161_600_000.0;
/// `Date.UTC(1899, 11, 31)` and `Date.UTC(1904, 0, 1)`.
const DNTHRESH1: i64 = -2_209_075_200_000;
const DNTHRESH2: i64 = -2_082_844_800_000;
/// The largest time a JavaScript `Date` holds (ECMA-262 TimeClip).
const MAX_TIME: f64 = 8.64e15;

/// SheetJS's `numdate`: the date's face value in milliseconds (as a UTC time), or `None` where SheetJS keeps the
/// number (serials 60 to 61, the 29 February 1900 Excel invented) or the date would be invalid.
pub fn numdate(serial: f64) -> Option<i64> {
    if (60.0..61.0).contains(&serial) {
        return None;
    }
    let days = if serial > 60.0 { serial } else { serial + 1.0 };
    // The same operations in the same order as `(v>60 ? v : (v+1)) * 24 * 60 * 60 * 1000 + dnthresh`, then
    // `setTime`, which drops the fraction of a millisecond.
    let time = days * 24.0 * 60.0 * 60.0 * 1000.0 + DNTHRESH;
    (time.is_finite() && time.abs() <= MAX_TIME).then(|| time.trunc() as i64)
}

/// SheetJS's `SSF_parse_date_code` followed by `new Date(Date.UTC(y, m-1, d, H, M, S, u))`, as its `.xls` and `.xlsb`
/// readers do: whole seconds, rounded up from 0.9999 of one. `None` outside 0 to 2958465 (SheetJS keeps the number).
pub fn parse_date_code(serial: f64) -> Option<i64> {
    if !(0.0..=2_958_465.0).contains(&serial) {
        return None;
    }
    let v = normalize_xl(serial);
    let mut date = v.trunc() as i64;
    let mut time = (86400.0 * (v - date as f64)).floor() as i64;
    let mut fraction = 86400.0 * (v - date as f64) - time as f64;
    if fraction.abs() < 1e-6 {
        fraction = 0.0;
    }
    if fraction > 0.9999 {
        time += 1;
        if time == 86400 {
            time = 0;
            date += 1;
        }
    }
    let (year, month, day) = if date == 60 {
        (1900, 2, 29)
    } else if date == 0 {
        (1900, 1, 0)
    } else {
        let day = if date > 60 { date - 1 } else { date };
        let d = NaiveDate::from_ymd_opt(1900, 1, 1)? + TimeDelta::days(day - 1);
        (d.year(), d.month(), d.day() as i64)
    };
    let (seconds, minutes, hours) = (time % 60, (time / 60) % 60, time / 3600);
    // `Date.UTC` lets the day run past the month (29 February 1900 is 1 March) or be 0 (the last day before).
    let midnight = NaiveDate::from_ymd_opt(year, month, 1)?.and_hms_opt(0, 0, 0)? + TimeDelta::days(day - 1);
    Some((midnight + TimeDelta::seconds(hours * 3600 + minutes * 60 + seconds)).and_utc().timestamp_millis())
}

/// SheetJS's `parseDate` for the text of an `.ods` date or an `.xlsx` `t="d"` cell: the face value in milliseconds.
pub fn parse_date(text: &str, date1904: bool) -> Option<i64> {
    let text = text.trim();
    let number = |s: &str| s.parse::<i64>().ok();
    let millis = |s: Option<&str>| s.map(|f| format!("{f}000")[..3].parse::<i64>().unwrap_or(0)).unwrap_or(0);
    // HH:MM[:SS[.UUU]]: a time on 31 December 1899 (1 January 1904).
    if let Some((h, rest)) = text.split_once(':') {
        if !text.contains('-') {
            let (m, rest) = rest.split_once(':').map(|(m, r)| (m, Some(r))).unwrap_or((rest, None));
            let (s, f) = match rest {
                Some(r) => r.split_once('.').map(|(s, f)| (Some(s), Some(f))).unwrap_or((Some(r), None)),
                None => (None, None),
            };
            let all_digits = |x: &str| !x.is_empty() && x.chars().all(|c| c.is_ascii_digit());
            if all_digits(h) && all_digits(m) && s.is_none_or(all_digits) && f.is_none_or(all_digits) {
                let base = if date1904 { DNTHRESH2 } else { DNTHRESH1 };
                let seconds = (number(h)? * 60 + number(m)?) * 60 + s.map(number).unwrap_or(Some(0))?;
                return Some(base + seconds * 1000 + millis(f));
            }
        }
    }
    // YYYY-mm-dd and YYYY-mm-dd(T or space)HH:MM[:SS[.UUU]], read as UTC.
    let (day, clock) = match text.find(['T', ' ']) {
        Some(at) => (&text[..at], Some(&text[at + 1..])),
        None => (text, None),
    };
    let parts: Vec<&str> = day.split('-').collect();
    let digits = |x: &str| !x.is_empty() && x.chars().all(|c| c.is_ascii_digit());
    if parts.len() == 3 && parts.iter().all(|p| digits(p)) {
        let (y, m, d) = (number(parts[0])?, number(parts[1])?, number(parts[2])?);
        let midnight = NaiveDate::from_ymd_opt(y as i32, 1, 1)?.checked_add_months(chrono::Months::new((m - 1).max(0) as u32))?.and_hms_opt(0, 0, 0)?
            + TimeDelta::days(d - 1);
        match clock {
            None => return Some(midnight.and_utc().timestamp_millis()),
            Some(clock) if !clock.ends_with('Z') && !clock.contains('+') && !clock.contains('-') => {
                let (hms, f) = clock.split_once('.').map(|(a, b)| (a, Some(b))).unwrap_or((clock, None));
                let fields: Vec<&str> = hms.split(':').collect();
                if (2..=3).contains(&fields.len()) && fields.iter().all(|p| digits(p)) && f.is_none_or(digits) {
                    let seconds = number(fields[0])? * 3600 + number(fields[1])? * 60 + fields.get(2).and_then(|s| number(s)).unwrap_or(0);
                    return Some(midnight.and_utc().timestamp_millis() + seconds * 1000 + millis(f));
                }
            }
            _ => {}
        }
    }
    // Anything else goes to `new Date(text)`; an instant with its zone is what it says, also with a six-digit year
    // (`+010113-09-19T00:00:00.000Z`, as `toISOString` writes years past 9999).
    if let Ok(t) = DateTime::parse_from_rfc3339(text) {
        return Some(t.timestamp_millis());
    }
    let sign = text.chars().next()?;
    let year: i32 = text.get(1..7)?.parse().ok()?;
    let year = match sign {
        '+' => year,
        '-' => -year,
        _ => return None,
    };
    let t = DateTime::parse_from_rfc3339(&format!("2000{}", text.get(7..)?)).ok()?;
    Some(t.naive_utc().with_year(year)?.and_utc().timestamp_millis())
}

/// SheetJS's `parse_isodur` divided by a day, as its `.ods` reader does with a time cell. `None` where SheetJS throws.
pub fn iso_duration_days(text: &str) -> Option<f64> {
    let rest = text.trim().strip_prefix('P')?;
    let (date_part, time_part) = rest.split_once('T')?;
    let mut seconds = 0i64;
    let mut take = |part: &str, units: &[(char, i64)]| -> Option<()> {
        let mut number = String::new();
        let mut last = 0usize;
        for c in part.chars() {
            if c.is_ascii_digit() || c == '.' {
                number.push(c);
                continue;
            }
            let position = units.iter().position(|(unit, _)| *unit == c)?;
            if position < last {
                return None;
            }
            last = position + 1;
            // parseInt: the whole part.
            let whole: i64 = number.split('.').next().unwrap_or("").parse().ok()?;
            seconds += whole * units[position].1;
            number.clear();
        }
        number.is_empty().then_some(())
    };
    // Years and months before the time are refused by SheetJS; days count.
    take(date_part, &[('D', 86400)])?;
    take(time_part, &[('H', 3600), ('M', 60), ('S', 1)])?;
    Some(seconds as f64 / 86400.0)
}

/// The computer's time zone, or the one the page named. Dates repeat down a column, so each is written once.
#[derive(Debug)]
pub struct Dates {
    zone: Tz,
    written: std::cell::RefCell<std::collections::HashMap<i64, Option<String>>>,
}

impl Dates {
    /// `zone` is an IANA name (the page's `Intl.DateTimeFormat().resolvedOptions().timeZone`); without one, or with one
    /// not known, the computer's zone, and UTC when that cannot be found.
    pub fn new(zone: Option<&str>) -> Self {
        let named = zone.and_then(|z| z.parse::<Tz>().ok());
        let zone = named.or_else(|| iana_time_zone::get_timezone().ok().and_then(|z| z.parse::<Tz>().ok())).unwrap_or(Tz::UTC);
        Dates { zone, written: Default::default() }
    }

    pub fn zone(&self) -> &str {
        self.zone.name()
    }

    /// `utc_to_local(new Date(face)).toISOString()`: the face value read as local time, written as UTC. `None` where
    /// JavaScript's `Date` would be invalid (`toISOString` throws).
    pub fn iso(&self, face: i64) -> Option<String> {
        if let Some(text) = self.written.borrow().get(&face) {
            return text.clone();
        }
        let text = self.write(face);
        let mut written = self.written.borrow_mut();
        if written.len() > 200_000 {
            written.clear();
        }
        written.insert(face, text.clone());
        text
    }

    fn write(&self, face: i64) -> Option<String> {
        let local: NaiveDateTime = DateTime::from_timestamp_millis(face)?.naive_utc();
        let instant = match self.zone.from_local_datetime(&local) {
            chrono::LocalResult::Single(t) => t.timestamp_millis(),
            // A time that happens twice: the earlier.
            chrono::LocalResult::Ambiguous(a, b) => a.timestamp_millis().min(b.timestamp_millis()),
            // A time the clocks skipped: read with the offset in force before the change.
            chrono::LocalResult::None => {
                let before = self.zone.offset_from_utc_datetime(&(local - TimeDelta::days(1))).fix().local_minus_utc() as i64;
                face - before * 1000
            }
        };
        if (instant as f64).abs() > MAX_TIME {
            return None;
        }
        Some(iso_string(instant))
    }
}

/// `Date.prototype.toISOString`.
fn iso_string(millis: i64) -> String {
    let Some(t) = DateTime::from_timestamp_millis(millis) else { return String::new() };
    let year = t.year();
    let year = if (0..=9999).contains(&year) { format!("{year:04}") } else { format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs()) };
    format!("{year}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", t.month(), t.day(), t.hour(), t.minute(), t.second(), t.timestamp_subsec_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        let cases: &[(f64, &str)] = &[
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e21, "1e+21"),
            (1.5e21, "1.5e+21"),
            (0.000001, "0.000001"),
            (0.0000001, "1e-7"),
            (1.2345e-7, "1.2345e-7"),
            (45000.5, "45000.5"),
            (100.0, "100"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (2.5e-5, "0.000025"),
        ];
        for (value, text) in cases {
            assert_eq!(number_to_string(*value), *text, "{value:e}");
        }
    }

    #[test]
    fn to_precision_matches_javascript() {
        assert_eq!(to_precision(45000.5, 16), "45000.50000000000");
        assert_eq!(to_precision(0.5, 16), "0.5000000000000000");
        assert_eq!(to_precision(0.05, 16), "0.05000000000000000");
        assert_eq!(to_precision(1e-7, 16), "1.000000000000000e-7");
        assert_eq!(to_precision(1234567890123456.0, 16), "1234567890123456");
        assert_eq!(to_precision(12345678901234567.0, 16), "1.234567890123457e+16");
    }

    #[test]
    fn date_formats_are_recognised_as_sheetjs_recognises_them() {
        for format in ["m/d/yy", "yyyy-mm-dd", "h:mm AM/PM", "[h]:mm:ss", "mm:ss", "dd/mm/yyyy hh:mm", "[$-409]mmmm d, yyyy", "B1yyyy", "general", "0.00E+00e", "A/P"] {
            assert!(format_is_date(format), "{format}");
        }
        for format in ["General", "0", "0.00", "#,##0.00", "0%", "0.00E+00", "# ?/?", "\"Date\" 0", "[Red]0.00", "_(* #,##0_)", "@", "\\d0", "#,##0 ;(#,##0)", "[$€-2] #,##0.00", ""] {
            assert!(!format_is_date(format), "{format}");
        }
    }

    #[test]
    fn serial_dates_give_sheetjs_face_values() {
        // 1 January 2024, noon.
        assert_eq!(iso_string(numdate(45292.5).unwrap()), "2024-01-01T12:00:00.000Z");
        // Before 1 March 1900 SheetJS adds the day Excel invented.
        assert_eq!(iso_string(numdate(1.0).unwrap()), "1900-01-01T00:00:00.000Z");
        assert_eq!(numdate(60.5), None);
        // A time on its own: 30 December 1899 plus one day.
        assert_eq!(iso_string(numdate(0.395833333333333).unwrap()), "1899-12-31T09:30:00.000Z");
        assert_eq!(iso_string(numdate(45000.123456789).unwrap()), "2023-03-15T02:57:46.666Z");
        assert_eq!(iso_string(parse_date_code(0.395833333333333).unwrap()), "1899-12-31T09:30:00.000Z");
        assert_eq!(iso_string(parse_date_code(45000.123456789).unwrap()), "2023-03-15T02:57:46.000Z");
        assert_eq!(iso_string(parse_date_code(0.0).unwrap()), "1899-12-31T00:00:00.000Z");
        assert_eq!(iso_string(parse_date_code(45292.5).unwrap()), "2024-01-01T12:00:00.000Z");
        assert_eq!(iso_string(parse_date_code(60.0).unwrap()), "1900-03-01T00:00:00.000Z");
        assert_eq!(parse_date_code(-1.0), None);
        assert_eq!(iso_string(parse_date("2024-02-03", false).unwrap()), "2024-02-03T00:00:00.000Z");
        assert_eq!(iso_string(parse_date("2024-02-03T04:05:06.789", false).unwrap()), "2024-02-03T04:05:06.789Z");
        assert_eq!(iso_string(parse_date("09:30:00", false).unwrap()), "1899-12-31T09:30:00.000Z");
        assert_eq!(iso_string(parse_date("+010113-09-19T00:00:00.000Z", false).unwrap()), "+010113-09-19T00:00:00.000Z");
        assert_eq!(iso_duration_days("PT09H30M00S"), Some(9.5 / 24.0));
        assert_eq!(iso_duration_days("P1Y"), None);
    }

    #[test]
    fn local_time_is_written_as_utc_with_the_zones_history() {
        let karachi = Dates::new(Some("Asia/Karachi"));
        assert_eq!(karachi.iso(numdate(45292.5).unwrap()).unwrap(), "2024-01-01T07:00:00.000Z");
        // In 1899 Karachi kept local mean time, +4:28:12.
        assert_eq!(karachi.iso(parse_date_code(0.375).unwrap()).unwrap(), "1899-12-31T04:31:48.000Z");
        let utc = Dates::new(Some("UTC"));
        assert_eq!(utc.iso(numdate(45292.5).unwrap()).unwrap(), "2024-01-01T12:00:00.000Z");
        // New York: 02:30 on 10 March 2024 did not happen (read with the offset before, -5); 01:30 on 3 November
        // happened twice (the earlier, -4).
        let new_york = Dates::new(Some("America/New_York"));
        assert_eq!(new_york.iso(parse_date("2024-03-10T02:30:00", false).unwrap()).unwrap(), "2024-03-10T07:30:00.000Z");
        assert_eq!(new_york.iso(parse_date("2024-11-03T01:30:00", false).unwrap()).unwrap(), "2024-11-03T05:30:00.000Z");
    }
}
