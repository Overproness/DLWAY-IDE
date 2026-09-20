//! Accessibility Checker — static WCAG 2.1/2.2 scanning over JSX/TSX (via
//! the already-vendored tree-sitter grammars) and HTML/Vue/Svelte
//! templates (via `tl`), plus CSS/inline color-contrast math and an
//! optional runtime axe-core report parser. Findings flow into the shared
//! findings store (`crate::findings_store`) — this is its first heavy
//! consumer. See catalog/plans/16-accessibility-checker.md.
//!
//! JSX and HTML have different tree shapes, but the actual WCAG rules
//! (missing alt, no accessible name, invalid ARIA, positive tabindex, …)
//! are identical — both parsers normalize an element down to
//! `(tag, attrs, has_meaningful_content)` and hand it to one shared rule
//! function (`check_element_rules`) so the rules are never duplicated.

use crate::domain::extensions::module_registry;
use crate::findings_store::{self, Finding};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const MODULE_ID: &str = "accessibility-checker";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct A11yScanSummary {
    pub total: i64,
    pub by_severity: HashMap<String, i64>,
    pub by_rule: HashMap<String, i64>,
    pub files_scanned: i64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContrastPair {
    pub fg: String,
    pub bg: String,
    pub ratio: f64,
    pub required_aa: f64,
    pub required_aaa: f64,
    pub file: String,
    pub line: i64,
    pub pass_aa: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct A11yConfig {
    pub level: String,       // "A" | "AA" | "AAA"
    pub wcag_version: String, // "2.1" | "2.2"
    #[serde(default)]
    pub ignore_globs: Vec<String>,
    #[serde(default)]
    pub disabled_rules: Vec<String>,
}

impl Default for A11yConfig {
    fn default() -> Self {
        A11yConfig { level: "AA".to_string(), wcag_version: "2.2".to_string(), ignore_globs: vec![], disabled_rules: vec![] }
    }
}

const MAX_FILES: usize = 5000;
const SCANNED_EXTENSIONS: &[&str] = &["html", "htm", "jsx", "tsx", "vue", "svelte", "css"];

// --- WCAG contrast math (relative luminance / WCAG 2.x formula) --------

fn srgb_channel_to_linear(c: u8) -> f64 {
    let c = c as f64 / 255.0;
    if c <= 0.03928 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn relative_luminance(rgb: (u8, u8, u8)) -> f64 {
    0.2126 * srgb_channel_to_linear(rgb.0) + 0.7152 * srgb_channel_to_linear(rgb.1) + 0.0722 * srgb_channel_to_linear(rgb.2)
}

/// WCAG 2.x contrast ratio between two colors, always >= 1.0 (order of fg/bg
/// doesn't matter — the lighter one is always the numerator).
pub fn contrast_ratio(a: (u8, u8, u8), b: (u8, u8, u8)) -> f64 {
    let la = relative_luminance(a);
    let lb = relative_luminance(b);
    let (lighter, darker) = if la > lb { (la, lb) } else { (lb, la) };
    (lighter + 0.05) / (darker + 0.05)
}

/// Normal-text thresholds (we can't statically know font-size/weight to
/// apply the large-text exemption, so this is the conservative default).
pub fn aa_threshold() -> f64 {
    4.5
}
pub fn aaa_threshold() -> f64 {
    7.0
}

fn parse_hex_color(hex: &str) -> Option<(u8, u8, u8)> {
    let hex = hex.trim_start_matches('#');
    match hex.len() {
        3 => {
            let r = u8::from_str_radix(&hex[0..1].repeat(2), 16).ok()?;
            let g = u8::from_str_radix(&hex[1..2].repeat(2), 16).ok()?;
            let b = u8::from_str_radix(&hex[2..3].repeat(2), 16).ok()?;
            Some((r, g, b))
        }
        6 => {
            let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
            let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
            let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
            Some((r, g, b))
        }
        _ => None,
    }
}

fn named_css_color(name: &str) -> Option<(u8, u8, u8)> {
    // Not exhaustive (CSS has 140+ named colors) — the common ones,
    // documented as a v1 limitation; hex/rgb() cover the vast majority of
    // real stylesheets anyway.
    Some(match name.to_ascii_lowercase().as_str() {
        "white" => (255, 255, 255),
        "black" => (0, 0, 0),
        "red" => (255, 0, 0),
        "green" => (0, 128, 0),
        "blue" => (0, 0, 255),
        "gray" | "grey" => (128, 128, 128),
        "silver" => (192, 192, 192),
        "yellow" => (255, 255, 0),
        "orange" => (255, 165, 0),
        "purple" => (128, 0, 128),
        "navy" => (0, 0, 128),
        "teal" => (0, 128, 128),
        "lime" => (0, 255, 0),
        "maroon" => (128, 0, 0),
        _ => return None,
    })
}

/// Parses a CSS color value: hex (`#fff`/`#ffffff`), `rgb()`/`rgba()`, or a
/// small set of named colors. `var(--x)`/gradients/etc. are intentionally
/// unresolvable and return `None` (documented — can't be done statically
/// without a full cascade resolver).
pub fn parse_css_color(value: &str) -> Option<(u8, u8, u8)> {
    let v = value.trim();
    if let Some(hex) = v.strip_prefix('#') {
        return parse_hex_color(hex);
    }
    if let Some(inner) = v.strip_prefix("rgb(").or_else(|| v.strip_prefix("rgba(")) {
        let inner = inner.trim_end_matches(')');
        let parts: Vec<&str> = inner.split(',').map(|p| p.trim()).collect();
        if parts.len() >= 3 {
            let r = parts[0].trim_end_matches('%').parse::<u8>().ok()?;
            let g = parts[1].trim_end_matches('%').parse::<u8>().ok()?;
            let b = parts[2].trim_end_matches('%').parse::<u8>().ok()?;
            return Some((r, g, b));
        }
        return None;
    }
    named_css_color(v)
}

// --- CSS rule-block contrast scanning -----------------------------------

fn strip_css_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '/' && chars.peek() == Some(&'*') {
            chars.next();
            loop {
                match chars.next() {
                    None => break,
                    Some('*') if chars.peek() == Some(&'/') => {
                        chars.next();
                        break;
                    }
                    _ => {}
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_declaration_color(body: &str, prop: &str) -> Option<(u8, u8, u8)> {
    for decl in body.split(';') {
        if let Some((key, value)) = decl.split_once(':') {
            if key.trim().eq_ignore_ascii_case(prop) {
                let value = value.trim();
                return parse_css_color(value).or_else(|| value.split_whitespace().find_map(parse_css_color));
            }
        }
    }
    None
}

struct CssColorPair {
    selector: String,
    fg: (u8, u8, u8),
    bg: (u8, u8, u8),
    line: i64,
}

/// Pairs `color` + `background(-color)` declared *within the same rule
/// block* — a deliberately conservative heuristic (documented in the
/// plan as sufficient for v1) rather than full CSS cascade resolution,
/// which would need to know every element's actual applied styles.
fn scan_css_color_pairs(text: &str) -> Vec<CssColorPair> {
    let cleaned = strip_css_comments(text);
    let mut out = Vec::new();
    let mut depth: i32 = 0;
    let mut selector_start = 0usize;
    let mut block_start: Option<usize> = None;
    let mut line: i64 = 1;
    let mut line_at_block_start: i64 = 1;
    let mut current_selector = String::new();

    for (i, c) in cleaned.char_indices() {
        if c == '\n' {
            line += 1;
        }
        match c {
            '{' => {
                if depth == 0 {
                    current_selector = cleaned[selector_start..i].trim().to_string();
                    block_start = Some(i + 1);
                    line_at_block_start = line;
                }
                depth += 1;
            }
            '}' => {
                depth -= 1;
                if depth == 0 {
                    if let Some(bs) = block_start {
                        let body = &cleaned[bs..i];
                        let fg = extract_declaration_color(body, "color");
                        let bg = extract_declaration_color(body, "background-color").or_else(|| extract_declaration_color(body, "background"));
                        if let (Some(fg), Some(bg)) = (fg, bg) {
                            out.push(CssColorPair { selector: current_selector.clone(), fg, bg, line: line_at_block_start });
                        }
                    }
                    selector_start = i + 1;
                    block_start = None;
                }
            }
            _ => {}
        }
    }
    out
}

fn contrast_finding(file: &str, pair: &CssColorPair) -> (Finding, ContrastPair) {
    let ratio = contrast_ratio(pair.fg, pair.bg);
    let pass_aa = ratio >= aa_threshold();
    let fg_hex = format!("#{:02x}{:02x}{:02x}", pair.fg.0, pair.fg.1, pair.fg.2);
    let bg_hex = format!("#{:02x}{:02x}{:02x}", pair.bg.0, pair.bg.1, pair.bg.2);
    let finding = make_finding(
        file,
        pair.line,
        "color-contrast",
        if pass_aa { "info" } else { "medium" },
        format!("{fg_hex} on {bg_hex} = {ratio:.2}:1 (need {:.1}:1)", aa_threshold()),
        format!("`{}` — foreground/background pair declared in the same rule block", pair.selector),
        "1.4.3",
        "AA",
        serde_json::json!({ "contrast": { "fg": fg_hex, "bg": bg_hex, "ratio": ratio, "required": aa_threshold() } }),
    );
    let contrast = ContrastPair { fg: fg_hex, bg: bg_hex, ratio, required_aa: aa_threshold(), required_aaa: aaa_threshold(), file: file.to_string(), line: pair.line, pass_aa };
    (finding, contrast)
}

// --- shared element model + rule engine ---------------------------------

#[derive(Debug, Default)]
struct ElementInfo {
    tag: String,
    /// `None` value = attribute present but its value couldn't be
    /// statically resolved (a JSX expression) or it's a boolean attribute.
    attrs: HashMap<String, Option<String>>,
    has_meaningful_content: bool,
    line: i64,
}

#[allow(clippy::too_many_arguments)]
fn make_finding(
    file: &str,
    line: i64,
    rule_id: &str,
    severity: &str,
    title: impl Into<String>,
    detail: impl Into<String>,
    wcag_sc: &str,
    level: &str,
    extra_merge: serde_json::Value,
) -> Finding {
    let mut extra = serde_json::json!({ "wcag_sc": wcag_sc, "level": level, "kind": "static" });
    if let (Some(base), Some(add)) = (extra.as_object_mut(), extra_merge.as_object()) {
        for (k, v) in add {
            base.insert(k.clone(), v.clone());
        }
    }
    Finding {
        id: String::new(),
        module: MODULE_ID.to_string(),
        rule_id: rule_id.to_string(),
        severity: severity.to_string(),
        title: title.into(),
        detail: detail.into(),
        file: Some(file.to_string()),
        line: Some(line),
        evidence: Some(format!("{rule_id}@{line}")),
        status: String::new(),
        first_seen: String::new(),
        last_seen: String::new(),
        extra: extra.to_string(),
    }
}

const VALID_ARIA_ROLES: &[&str] = &[
    "alert", "alertdialog", "application", "article", "banner", "button", "cell", "checkbox", "columnheader", "combobox", "complementary",
    "contentinfo", "definition", "dialog", "directory", "document", "feed", "figure", "form", "grid", "gridcell", "group", "heading", "img",
    "link", "list", "listbox", "listitem", "log", "main", "marquee", "math", "menu", "menubar", "menuitem", "menuitemcheckbox",
    "menuitemradio", "navigation", "none", "note", "option", "presentation", "progressbar", "radio", "radiogroup", "region", "row",
    "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status", "switch", "tab", "table",
    "tablist", "tabpanel", "term", "textbox", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem",
];

const VALID_ARIA_ATTRS: &[&str] = &[
    "aria-activedescendant", "aria-atomic", "aria-autocomplete", "aria-busy", "aria-checked", "aria-colcount", "aria-colindex",
    "aria-colspan", "aria-controls", "aria-current", "aria-describedby", "aria-details", "aria-disabled", "aria-dropeffect",
    "aria-errormessage", "aria-expanded", "aria-flowto", "aria-grabbed", "aria-haspopup", "aria-hidden", "aria-invalid", "aria-keyshortcuts",
    "aria-label", "aria-labelledby", "aria-level", "aria-live", "aria-modal", "aria-multiline", "aria-multiselectable", "aria-orientation",
    "aria-owns", "aria-placeholder", "aria-posinset", "aria-pressed", "aria-readonly", "aria-relevant", "aria-required", "aria-roledescription",
    "aria-rowcount", "aria-rowindex", "aria-rowspan", "aria-selected", "aria-setsize", "aria-sort", "aria-valuemax", "aria-valuemin",
    "aria-valuenow", "aria-valuetext",
];

fn check_element_rules(file: &str, el: &ElementInfo, label_targets: &HashSet<String>, findings: &mut Vec<Finding>) {
    let tag = el.tag.to_ascii_lowercase();
    let has_attr = |name: &str| el.attrs.contains_key(name);
    let attr_value = |name: &str| -> Option<String> { el.attrs.get(name).and_then(|v| v.clone()) };
    let has_accessible_label = has_attr("aria-label") || has_attr("aria-labelledby");

    match tag.as_str() {
        "img" => {
            let decorative = attr_value("role").as_deref() == Some("presentation") || attr_value("aria-hidden").as_deref() == Some("true");
            if !has_attr("alt") && !has_accessible_label && !decorative {
                findings.push(make_finding(
                    file,
                    el.line,
                    "img-alt",
                    "high",
                    "<img> has no alt text",
                    "Every informative image needs alt text (or role=\"presentation\"/aria-hidden=\"true\" if purely decorative).",
                    "1.1.1",
                    "A",
                    serde_json::json!({}),
                ));
            }
        }
        "input" => {
            let input_type = attr_value("type").unwrap_or_else(|| "text".to_string()).to_ascii_lowercase();
            if !["hidden", "submit", "button", "image", "reset"].contains(&input_type.as_str()) {
                let id_labeled = attr_value("id").map(|id| label_targets.contains(&id)).unwrap_or(false);
                let wrapped = label_targets.contains("__wrapping__");
                if !has_accessible_label && !id_labeled && !wrapped {
                    findings.push(make_finding(
                        file,
                        el.line,
                        "label-control",
                        "high",
                        "Form input has no associated label",
                        "Associate via a wrapping <label>, htmlFor/id, or aria-label/aria-labelledby.",
                        "1.3.1",
                        "A",
                        serde_json::json!({}),
                    ));
                }
            }
        }
        "button" => {
            if !has_accessible_label && !el.has_meaningful_content {
                findings.push(make_finding(
                    file,
                    el.line,
                    "button-name",
                    "high",
                    "<button> has no accessible name",
                    "Add visible text, aria-label, or aria-labelledby.",
                    "4.1.2",
                    "A",
                    serde_json::json!({}),
                ));
            }
        }
        "a" => {
            let is_button_role = attr_value("role").as_deref() == Some("button");
            let has_click_handler = has_attr("onclick");
            if !has_attr("href") && (is_button_role || has_click_handler) {
                findings.push(make_finding(
                    file,
                    el.line,
                    "anchor-href",
                    "medium",
                    "<a> used as a button has no href",
                    "A hrefless anchor isn't keyboard-focusable by default — use a <button> instead, or add tabindex=\"0\" and a keydown handler.",
                    "4.1.2",
                    "A",
                    serde_json::json!({}),
                ));
            }
            if is_button_role && !has_accessible_label && !el.has_meaningful_content {
                findings.push(make_finding(
                    file,
                    el.line,
                    "button-name",
                    "high",
                    "<a role=\"button\"> has no accessible name",
                    "Add visible text, aria-label, or aria-labelledby.",
                    "4.1.2",
                    "A",
                    serde_json::json!({}),
                ));
            }
        }
        "html" => {
            if !has_attr("lang") {
                findings.push(make_finding(
                    file,
                    el.line,
                    "html-lang",
                    "medium",
                    "<html> is missing a lang attribute",
                    "Screen readers use lang to choose the correct pronunciation/voice.",
                    "3.1.1",
                    "A",
                    serde_json::json!({}),
                ));
            }
        }
        "meta" => {
            if attr_value("name").as_deref() == Some("viewport") {
                if let Some(content) = attr_value("content") {
                    if content.replace(' ', "").to_ascii_lowercase().contains("user-scalable=no") {
                        findings.push(make_finding(
                            file,
                            el.line,
                            "viewport-scalable",
                            "medium",
                            "Viewport disables user scaling",
                            "user-scalable=no blocks pinch-zoom, which low-vision users rely on.",
                            "1.4.4",
                            "AA",
                            serde_json::json!({}),
                        ));
                    }
                }
            }
        }
        _ => {}
    }

    if let Some(Some(tabindex_val)) = el.attrs.get("tabindex") {
        if let Ok(n) = tabindex_val.trim().parse::<i64>() {
            if n > 0 {
                findings.push(make_finding(
                    file,
                    el.line,
                    "tabindex-positive",
                    "medium",
                    format!("tabindex=\"{n}\" creates a non-natural tab order"),
                    "Positive tabindex values are fragile and hard to maintain — restructure the DOM/component order instead.",
                    "2.4.3",
                    "A",
                    serde_json::json!({}),
                ));
            }
        }
    }

    if let Some(Some(role_val)) = el.attrs.get("role") {
        if !VALID_ARIA_ROLES.contains(&role_val.as_str()) {
            findings.push(make_finding(
                file,
                el.line,
                "aria-valid",
                "medium",
                format!("role=\"{role_val}\" is not a valid ARIA role"),
                "Invalid roles are ignored by assistive technology, silently removing the semantics you intended.",
                "4.1.2",
                "A",
                serde_json::json!({}),
            ));
        }
    }
    for attr_name in el.attrs.keys() {
        if attr_name.starts_with("aria-") && !VALID_ARIA_ATTRS.contains(&attr_name.as_str()) {
            findings.push(make_finding(
                file,
                el.line,
                "aria-valid",
                "medium",
                format!("\"{attr_name}\" is not a recognized ARIA attribute"),
                "Check for a typo — unrecognized aria-* attributes are ignored by assistive technology.",
                "4.1.2",
                "A",
                serde_json::json!({}),
            ));
        }
    }
}

fn track_heading(tag: &str, line: i64, file: &str, prev_level: &mut Option<u8>, seen_h1: &mut u32, findings: &mut Vec<Finding>) {
    let Some(level_char) = tag.strip_prefix('h').and_then(|s| s.chars().next()) else { return };
    let Some(level) = level_char.to_digit(10) else { return };
    let level = level as u8;
    if !(1..=6).contains(&level) {
        return;
    }
    if level == 1 {
        *seen_h1 += 1;
    }
    if let Some(prev) = *prev_level {
        if level > prev + 1 {
            findings.push(make_finding(
                file,
                line,
                "heading-order",
                "medium",
                format!("Heading level jumps from h{prev} to h{level}"),
                "Screen reader users navigate by heading level — skipping levels breaks the document outline.",
                "1.3.1",
                "A",
                serde_json::json!({}),
            ));
        }
    }
    *prev_level = Some(level);
}

// --- HTML/Vue/Svelte scanning (via `tl`) --------------------------------

fn html_attrs_map(tag: &tl::HTMLTag, parser: &tl::Parser) -> HashMap<String, Option<String>> {
    let mut out = HashMap::new();
    for (name, value) in tag.attributes().iter() {
        let key = name.to_ascii_lowercase();
        let val = value.map(|v| v.to_string());
        out.insert(key, val);
    }
    let _ = parser;
    out
}

fn node_line(dom_text: &str, byte_offset: usize) -> i64 {
    1 + dom_text.as_bytes()[..byte_offset.min(dom_text.len())].iter().filter(|&&b| b == b'\n').count() as i64
}

pub fn scan_html_text(file: &str, text: &str) -> Vec<Finding> {
    let mut findings = Vec::new();
    let Ok(dom) = tl::parse(text, tl::ParserOptions::default()) else {
        return findings;
    };
    let parser = dom.parser();

    // Pass 1: label associations (for/htmlFor targets, and any input
    // physically nested inside a <label> — tracked in pass 2 below since
    // `tl`'s flat node list doesn't expose ancestry directly).
    let mut label_targets: HashSet<String> = HashSet::new();
    for node in dom.nodes() {
        if let tl::Node::Tag(tag) = node {
            if tag.name().as_utf8_str().eq_ignore_ascii_case("label") {
                let attrs = html_attrs_map(tag, parser);
                if let Some(Some(target)) = attrs.get("for") {
                    label_targets.insert(target.clone());
                }
                // Wrapping association: any input inside this label's subtree.
                for child_handle in tag.children().top().iter() {
                    collect_wrapped_input_ids(*child_handle, parser, &mut label_targets);
                }
            }
        }
    }

    let mut prev_heading_level: Option<u8> = None;
    let mut seen_h1 = 0u32;

    for node in dom.nodes() {
        if let tl::Node::Tag(tag) = node {
            let tag_name = tag.name().as_utf8_str().to_string();
            let attrs = html_attrs_map(tag, parser);
            let has_content = !tag.inner_text(parser).trim().is_empty() || tag.children().top().len() > 0;
            // byte offset isn't directly exposed per-node in this tl
            // version; approximate the line via the tag's raw bytes
            // position within the original text when resolvable, else 1.
            let line = tag
                .raw()
                .as_bytes()
                .first()
                .and_then(|_| {
                    let raw = tag.raw().as_utf8_str();
                    text.find(raw.as_ref()).map(|off| node_line(text, off))
                })
                .unwrap_or(1);

            let el = ElementInfo { tag: tag_name.clone(), attrs, has_meaningful_content: has_content, line };
            check_element_rules(file, &el, &label_targets, &mut findings);
            track_heading(&tag_name.to_ascii_lowercase(), line, file, &mut prev_heading_level, &mut seen_h1, &mut findings);
        }
    }

    if seen_h1 == 0 && dom.nodes().iter().any(|n| matches!(n, tl::Node::Tag(t) if t.name().as_utf8_str().eq_ignore_ascii_case("body"))) {
        findings.push(make_finding(
            file,
            1,
            "heading-order",
            "low",
            "Document has no <h1>",
            "Every page should have exactly one top-level heading describing its content.",
            "1.3.1",
            "A",
            serde_json::json!({}),
        ));
    }

    findings
}

fn collect_wrapped_input_ids(handle: tl::NodeHandle, parser: &tl::Parser, label_targets: &mut HashSet<String>) {
    let Some(node) = handle.get(parser) else { return };
    if let tl::Node::Tag(tag) = node {
        if tag.name().as_utf8_str().eq_ignore_ascii_case("input") || tag.name().as_utf8_str().eq_ignore_ascii_case("select") || tag.name().as_utf8_str().eq_ignore_ascii_case("textarea")
        {
            let attrs = html_attrs_map(tag, parser);
            match attrs.get("id") {
                Some(Some(id)) => {
                    label_targets.insert(id.clone());
                }
                _ => {
                    label_targets.insert("__wrapping__".to_string());
                }
            }
        }
        for child in tag.children().top().iter() {
            collect_wrapped_input_ids(*child, parser, label_targets);
        }
    }
}

// --- JSX/TSX scanning (via tree-sitter) ---------------------------------

fn jsx_attrs_map(opening_or_self_closing: tree_sitter::Node, source: &[u8]) -> HashMap<String, Option<String>> {
    let mut out = HashMap::new();
    let mut cursor = opening_or_self_closing.walk();
    for child in opening_or_self_closing.named_children(&mut cursor) {
        if child.kind() != "jsx_attribute" {
            continue;
        }
        let mut attr_cursor = child.walk();
        let named: Vec<tree_sitter::Node> = child.named_children(&mut attr_cursor).collect();
        let Some(name_node) = named.first() else { continue };
        let name = name_node.utf8_text(source).unwrap_or("").to_string();
        let value = named.get(1).map(|v| {
            let raw = v.utf8_text(source).unwrap_or("");
            if v.kind() == "string" {
                raw.trim_matches('"').trim_matches('\'').to_string()
            } else {
                raw.to_string()
            }
        });
        // A `string` value is statically known; anything else (jsx_expression,
        // etc.) is recorded as present-but-unresolved (`None`) — we still
        // know the attribute exists, just not its value.
        let resolved = match named.get(1).map(|v| v.kind()) {
            Some("string") => value,
            None => None, // boolean-style attribute, e.g. `disabled`
            _ => None,
        };
        // Normalized to lowercase so JSX's camelCase DOM props (tabIndex,
        // readOnly, htmlFor, …) line up with the same rule-engine keys used
        // for HTML's naturally-lowercase attributes.
        out.insert(name.to_ascii_lowercase(), resolved);
    }
    out
}

fn jsx_element_tag_name(opening_or_self_closing: tree_sitter::Node, source: &[u8]) -> Option<String> {
    opening_or_self_closing.child_by_field_name("name").and_then(|n| n.utf8_text(source).ok()).map(|s| s.to_string())
}

fn jsx_has_meaningful_content(jsx_element: tree_sitter::Node, source: &[u8]) -> bool {
    let mut cursor = jsx_element.walk();
    for child in jsx_element.named_children(&mut cursor) {
        match child.kind() {
            "jsx_opening_element" | "jsx_closing_element" => continue,
            "jsx_text" => {
                if !child.utf8_text(source).unwrap_or("").trim().is_empty() {
                    return true;
                }
            }
            _ => return true, // nested element/expression: assume it may render content
        }
    }
    false
}

fn collect_jsx_label_targets(root: tree_sitter::Node, source: &[u8], label_targets: &mut HashSet<String>) {
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if node.kind() == "jsx_element" {
            if let Some(open) = node.child_by_field_name("open_tag") {
                if jsx_element_tag_name(open, source).as_deref().map(|t| t.eq_ignore_ascii_case("label")).unwrap_or(false) {
                    let attrs = jsx_attrs_map(open, source);
                    if let Some(Some(target)) = attrs.get("htmlfor").or_else(|| attrs.get("for")) {
                        label_targets.insert(target.clone());
                    }
                    collect_wrapped_jsx_input_ids(node, source, label_targets);
                }
            }
        }
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            stack.push(child);
        }
    }
}

fn collect_wrapped_jsx_input_ids(node: tree_sitter::Node, source: &[u8], label_targets: &mut HashSet<String>) {
    let mut stack = vec![node];
    while let Some(n) = stack.pop() {
        if matches!(n.kind(), "jsx_opening_element" | "jsx_self_closing_element") {
            if let Some(tag) = jsx_element_tag_name(n, source) {
                if ["input", "select", "textarea"].contains(&tag.to_ascii_lowercase().as_str()) {
                    let attrs = jsx_attrs_map(n, source);
                    match attrs.get("id") {
                        Some(Some(id)) => {
                            label_targets.insert(id.clone());
                        }
                        _ => {
                            label_targets.insert("__wrapping__".to_string());
                        }
                    }
                }
            }
        }
        let mut cursor = n.walk();
        for child in n.children(&mut cursor) {
            stack.push(child);
        }
    }
}

pub fn scan_jsx_text(file: &str, text: &str, is_tsx: bool) -> Vec<Finding> {
    let mut findings = Vec::new();
    let mut parser = tree_sitter::Parser::new();
    let lang_result = if is_tsx {
        parser.set_language(&tree_sitter_typescript::LANGUAGE_TSX.into())
    } else {
        parser.set_language(&tree_sitter_javascript::LANGUAGE.into())
    };
    if lang_result.is_err() {
        return findings;
    }
    let Some(tree) = parser.parse(text, None) else { return findings };
    let source = text.as_bytes();
    let root = tree.root_node();

    let mut label_targets = HashSet::new();
    collect_jsx_label_targets(root, source, &mut label_targets);

    let mut prev_heading_level: Option<u8> = None;
    let mut seen_h1 = 0u32;

    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        match node.kind() {
            "jsx_self_closing_element" => {
                if let Some(tag) = jsx_element_tag_name(node, source) {
                    let line = node.start_position().row as i64 + 1;
                    let attrs = jsx_attrs_map(node, source);
                    let el = ElementInfo { tag: tag.clone(), attrs, has_meaningful_content: false, line };
                    check_element_rules(file, &el, &label_targets, &mut findings);
                    track_heading(&tag.to_ascii_lowercase(), line, file, &mut prev_heading_level, &mut seen_h1, &mut findings);
                }
            }
            "jsx_element" => {
                if let Some(open) = node.child_by_field_name("open_tag") {
                    if let Some(tag) = jsx_element_tag_name(open, source) {
                        let line = node.start_position().row as i64 + 1;
                        let attrs = jsx_attrs_map(open, source);
                        let has_content = jsx_has_meaningful_content(node, source);
                        let el = ElementInfo { tag: tag.clone(), attrs, has_meaningful_content: has_content, line };
                        check_element_rules(file, &el, &label_targets, &mut findings);
                        track_heading(&tag.to_ascii_lowercase(), line, file, &mut prev_heading_level, &mut seen_h1, &mut findings);
                    }
                }
            }
            _ => {}
        }
        // Push in reverse so children pop off (and get visited) in original
        // document order — required for heading-order tracking, which is
        // sequence-sensitive.
        let mut cursor = node.walk();
        let children: Vec<_> = node.children(&mut cursor).collect();
        for child in children.into_iter().rev() {
            stack.push(child);
        }
    }

    findings
}

// --- orchestration -----------------------------------------------------

fn extract_template_block(text: &str) -> Option<String> {
    let start = text.find("<template")?;
    let open_end = text[start..].find('>')? + start + 1;
    let end = text[open_end..].find("</template>")? + open_end;
    Some(text[open_end..end].to_string())
}

fn scan_file(root: &Path, rel_path: &str) -> Vec<Finding> {
    let full = root.join(rel_path);
    let Ok(text) = std::fs::read_to_string(&full) else { return vec![] };
    let ext = Path::new(rel_path).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    // Findings store the absolute path (not workspace-relative) so the
    // shared FindingsTable's `openFile(finding.file)` can open it directly
    // — the same convention LSP diagnostics use (file:// URIs are absolute).
    let abs = full.to_string_lossy().replace('\\', "/");

    match ext.as_str() {
        "html" | "htm" => scan_html_text(&abs, &text),
        "jsx" => scan_jsx_text(&abs, &text, false),
        "tsx" => scan_jsx_text(&abs, &text, true),
        "vue" | "svelte" => extract_template_block(&text).map(|tpl| scan_html_text(&abs, &tpl)).unwrap_or_default(),
        "css" => scan_css_color_pairs(&text).iter().map(|p| contrast_finding(&abs, p).0).collect(),
        _ => vec![],
    }
}

pub fn scan(root: &Path, _config: &A11yConfig) -> Result<A11yScanSummary, String> {
    let scan_started_at = chrono::Utc::now().to_rfc3339();
    let mut all_findings = Vec::new();
    let mut files_scanned = 0i64;
    let mut truncated = false;

    let walker = ignore::WalkBuilder::new(root).standard_filters(true).max_depth(Some(20)).build();
    for entry in walker.flatten() {
        if files_scanned as usize >= MAX_FILES {
            truncated = true;
            break;
        }
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase());
        let Some(ext) = ext else { continue };
        if !SCANNED_EXTENSIONS.contains(&ext.as_str()) {
            continue;
        }
        let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
        all_findings.extend(scan_file(root, &rel));
        files_scanned += 1;
    }

    findings_store::upsert_batch(root, MODULE_ID, all_findings)?;
    findings_store::prune_stale(root, MODULE_ID, &scan_started_at)?;

    let stats = findings_store::stats(root)?;
    let by_severity: HashMap<String, i64> =
        findings_store::query(root, &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?
            .iter()
            .fold(HashMap::new(), |mut acc, f| {
                *acc.entry(f.severity.clone()).or_insert(0) += 1;
                acc
            });
    let by_rule: HashMap<String, i64> =
        findings_store::query(root, &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() })?
            .iter()
            .fold(HashMap::new(), |mut acc, f| {
                *acc.entry(f.rule_id.clone()).or_insert(0) += 1;
                acc
            });
    let total = *stats.by_module.get(MODULE_ID).unwrap_or(&0);

    Ok(A11yScanSummary { total, by_severity, by_rule, files_scanned, truncated })
}

pub fn contrast_pairs(root: &Path) -> Result<Vec<ContrastPair>, String> {
    let mut out = Vec::new();
    let walker = ignore::WalkBuilder::new(root).standard_filters(true).max_depth(Some(20)).build();
    for entry in walker.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("css") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        let abs = path.to_string_lossy().replace('\\', "/");
        for pair in scan_css_color_pairs(&text) {
            out.push(contrast_finding(&abs, &pair).1);
        }
    }
    Ok(out)
}

// --- runtime axe-core report parsing ------------------------------------

fn axe_impact_to_severity(impact: &str) -> &'static str {
    match impact {
        "critical" => "critical",
        "serious" => "high",
        "moderate" => "medium",
        "minor" => "low",
        _ => "info",
    }
}

/// Parses `@axe-core/cli --stdout` JSON (the standard `axe.run()` results
/// shape: a top-level `violations` array) into findings tagged
/// `kind: "runtime"` so the UI can distinguish them from static findings.
pub fn parse_axe_json(url: &str, text: &str) -> Result<Vec<Finding>, String> {
    let value: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("couldn't parse axe-core JSON: {e}"))?;
    let violations = value.get("violations").and_then(|v| v.as_array()).cloned().unwrap_or_default();

    let mut findings = Vec::new();
    for violation in violations {
        let id = violation.get("id").and_then(|v| v.as_str()).unwrap_or("axe-violation").to_string();
        let impact = violation.get("impact").and_then(|v| v.as_str()).unwrap_or("moderate");
        let help = violation.get("help").and_then(|v| v.as_str()).unwrap_or(&id).to_string();
        let help_url = violation.get("helpUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let description = violation.get("description").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let nodes = violation.get("nodes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let node_count = nodes.len().max(1);

        for node in nodes.iter().take(50) {
            let target = node.get("target").and_then(|v| v.as_array()).and_then(|a| a.first()).and_then(|v| v.as_str()).unwrap_or("").to_string();
            findings.push(Finding {
                id: String::new(),
                module: MODULE_ID.to_string(),
                rule_id: id.clone(),
                severity: axe_impact_to_severity(impact).to_string(),
                title: help.clone(),
                detail: description.clone(),
                file: Some(url.to_string()),
                line: None,
                evidence: Some(format!("{url}#{target}")),
                status: String::new(),
                first_seen: String::new(),
                last_seen: String::new(),
                extra: serde_json::json!({ "kind": "runtime", "help_url": help_url, "target": target }).to_string(),
            });
        }
        if nodes.is_empty() {
            findings.push(Finding {
                id: String::new(),
                module: MODULE_ID.to_string(),
                rule_id: id.clone(),
                severity: axe_impact_to_severity(impact).to_string(),
                title: help,
                detail: description,
                file: Some(url.to_string()),
                line: None,
                evidence: Some(format!("{url}:{node_count}")),
                status: String::new(),
                first_seen: String::new(),
                last_seen: String::new(),
                extra: serde_json::json!({ "kind": "runtime", "help_url": help_url }).to_string(),
            });
        }
    }

    Ok(findings)
}

// --- config storage -------------------------------------------------

fn config_path(root: &Path) -> PathBuf {
    module_registry::module_data_dir_workspace(root, MODULE_ID).join("config.json")
}

pub fn config_get(root: &Path) -> A11yConfig {
    std::fs::read_to_string(config_path(root)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn config_save(root: &Path, config: &A11yConfig) -> Result<(), String> {
    let path = config_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn rule_ids(findings: &[Finding]) -> Vec<&str> {
        findings.iter().map(|f| f.rule_id.as_str()).collect()
    }

    // --- WCAG contrast math ---

    #[test]
    fn contrast_ratio_matches_webaim_reference_value() {
        // WebAIM's published reference: #767676 on #fff = 4.54:1 (the AA
        // pass/fail boundary for normal text).
        let fg = parse_css_color("#767676").unwrap();
        let bg = parse_css_color("#fff").unwrap();
        let ratio = contrast_ratio(fg, bg);
        assert!((ratio - 4.54).abs() < 0.01, "expected ~4.54, got {ratio}");
    }

    #[test]
    fn contrast_ratio_black_on_white_is_max() {
        let ratio = contrast_ratio((0, 0, 0), (255, 255, 255));
        assert!((ratio - 21.0).abs() < 0.01, "expected ~21.0, got {ratio}");
    }

    #[test]
    fn contrast_ratio_is_order_independent() {
        let a = contrast_ratio((50, 50, 50), (200, 200, 200));
        let b = contrast_ratio((200, 200, 200), (50, 50, 50));
        assert!((a - b).abs() < 1e-9);
    }

    #[test]
    fn parses_hex_3_and_6_digit() {
        assert_eq!(parse_css_color("#fff"), Some((255, 255, 255)));
        assert_eq!(parse_css_color("#ffffff"), Some((255, 255, 255)));
        assert_eq!(parse_css_color("#000"), Some((0, 0, 0)));
    }

    #[test]
    fn parses_rgb_and_rgba() {
        assert_eq!(parse_css_color("rgb(118, 118, 118)"), Some((118, 118, 118)));
        assert_eq!(parse_css_color("rgba(118, 118, 118, 0.5)"), Some((118, 118, 118)));
    }

    #[test]
    fn parses_named_colors() {
        assert_eq!(parse_css_color("white"), Some((255, 255, 255)));
        assert_eq!(parse_css_color("black"), Some((0, 0, 0)));
    }

    #[test]
    fn unresolvable_color_values_return_none() {
        assert_eq!(parse_css_color("var(--brand)"), None);
        assert_eq!(parse_css_color("linear-gradient(red, blue)"), None);
    }

    // --- CSS rule-block contrast scanning ---

    #[test]
    fn pairs_color_and_background_within_the_same_rule_block() {
        let css = ".low-contrast { color: #767676; background-color: #ffffff; }";
        let pairs = scan_css_color_pairs(css);
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].selector, ".low-contrast");
        assert!((contrast_ratio(pairs[0].fg, pairs[0].bg) - 4.54).abs() < 0.01);
    }

    #[test]
    fn does_not_pair_colors_declared_in_different_blocks() {
        let css = ".a { color: #767676; }\n.b { background-color: #fff; }";
        let pairs = scan_css_color_pairs(css);
        assert!(pairs.is_empty());
    }

    #[test]
    fn strips_comments_before_scanning() {
        let css = "/* .hidden { color: red; background: blue; } */\n.real { color: #000; background: #fff; }";
        let pairs = scan_css_color_pairs(css);
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].selector, ".real");
    }

    #[test]
    fn contrast_finding_flags_low_contrast_and_passes_high_contrast() {
        let low = CssColorPair { selector: ".x".into(), fg: (200, 200, 200), bg: (210, 210, 210), line: 1 };
        let (finding, contrast) = contrast_finding("style.css", &low);
        assert_eq!(finding.rule_id, "color-contrast");
        assert_eq!(finding.severity, "medium");
        assert!(!contrast.pass_aa);

        let high = CssColorPair { selector: ".y".into(), fg: (0, 0, 0), bg: (255, 255, 255), line: 2 };
        let (finding, contrast) = contrast_finding("style.css", &high);
        assert_eq!(finding.severity, "info");
        assert!(contrast.pass_aa);
    }

    // --- HTML scanning ---

    #[test]
    fn html_flags_img_without_alt_but_not_decorative_image() {
        let html = r#"<html lang="en"><body><img src="a.png"><img src="b.png" alt="" role="presentation"></body></html>"#;
        let findings = scan_html_text("index.html", html);
        let img_findings: Vec<_> = findings.iter().filter(|f| f.rule_id == "img-alt").collect();
        assert_eq!(img_findings.len(), 1);
    }

    #[test]
    fn html_flags_input_without_label() {
        let html = r#"<html lang="en"><body><input type="text" id="q"></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"label-control"));
    }

    #[test]
    fn html_input_labeled_via_for_attribute_is_not_flagged() {
        let html = r#"<html lang="en"><body><label for="q">Search</label><input type="text" id="q"></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(!rule_ids(&findings).contains(&"label-control"));
    }

    #[test]
    fn html_input_labeled_via_wrapping_is_not_flagged() {
        let html = r#"<html lang="en"><body><label>Search <input type="text"></label></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(!rule_ids(&findings).contains(&"label-control"));
    }

    #[test]
    fn html_flags_empty_button() {
        let html = r#"<html lang="en"><body><button></button></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"button-name"));
    }

    #[test]
    fn html_button_with_text_is_not_flagged() {
        let html = r#"<html lang="en"><body><button>Submit</button></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(!rule_ids(&findings).contains(&"button-name"));
    }

    #[test]
    fn html_flags_heading_level_skip() {
        let html = r#"<html lang="en"><body><h1>Title</h1><h3>Skipped h2</h3></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"heading-order"));
    }

    #[test]
    fn html_sequential_headings_are_not_flagged() {
        let html = r#"<html lang="en"><body><h1>Title</h1><h2>Section</h2><h3>Sub</h3></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(!rule_ids(&findings).contains(&"heading-order"));
    }

    #[test]
    fn html_flags_missing_lang() {
        let html = r#"<html><body><p>hi</p></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"html-lang"));
    }

    #[test]
    fn html_flags_positive_tabindex() {
        let html = r#"<html lang="en"><body><div tabindex="3">x</div></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"tabindex-positive"));
    }

    #[test]
    fn html_zero_tabindex_is_not_flagged() {
        let html = r#"<html lang="en"><body><div tabindex="0">x</div></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(!rule_ids(&findings).contains(&"tabindex-positive"));
    }

    #[test]
    fn html_flags_invalid_aria_role() {
        let html = r#"<html lang="en"><body><div role="banana">x</div></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"aria-valid"));
    }

    #[test]
    fn html_flags_viewport_user_scalable_no() {
        let html = r#"<html lang="en"><head><meta name="viewport" content="width=device-width, user-scalable=no"></head><body></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"viewport-scalable"));
    }

    #[test]
    fn html_flags_hrefless_anchor_used_as_button() {
        let html = r#"<html lang="en"><body><a role="button">Click</a></body></html>"#;
        let findings = scan_html_text("index.html", html);
        assert!(rule_ids(&findings).contains(&"anchor-href"));
    }

    // --- JSX/TSX scanning ---

    #[test]
    fn jsx_flags_img_without_alt() {
        let jsx = r#"function C() { return <img src="a.png" />; }"#;
        let findings = scan_jsx_text("C.jsx", jsx, false);
        assert!(rule_ids(&findings).contains(&"img-alt"));
    }

    #[test]
    fn jsx_img_with_alt_is_not_flagged() {
        let jsx = r#"function C() { return <img src="a.png" alt="A cat" />; }"#;
        let findings = scan_jsx_text("C.jsx", jsx, false);
        assert!(!rule_ids(&findings).contains(&"img-alt"));
    }

    #[test]
    fn jsx_img_with_dynamic_alt_is_not_flagged() {
        let jsx = r#"function C({ label }) { return <img src="a.png" alt={label} />; }"#;
        let findings = scan_jsx_text("C.jsx", jsx, false);
        assert!(!rule_ids(&findings).contains(&"img-alt"));
    }

    #[test]
    fn tsx_flags_empty_button() {
        let tsx = r#"function C() { return <button onClick={onClick}></button>; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(rule_ids(&findings).contains(&"button-name"));
    }

    #[test]
    fn tsx_button_with_text_child_is_not_flagged() {
        let tsx = r#"function C() { return <button>Save</button>; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(!rule_ids(&findings).contains(&"button-name"));
    }

    #[test]
    fn tsx_button_with_aria_label_is_not_flagged() {
        let tsx = r#"function C() { return <button aria-label="Close" />; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(!rule_ids(&findings).contains(&"button-name"));
    }

    #[test]
    fn tsx_flags_input_without_label() {
        let tsx = r#"function C() { return <input type="text" id="name" />; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(rule_ids(&findings).contains(&"label-control"));
    }

    #[test]
    fn tsx_input_labeled_via_html_for_is_not_flagged() {
        let tsx = r#"function C() { return <div><label htmlFor="name">Name</label><input type="text" id="name" /></div>; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(!rule_ids(&findings).contains(&"label-control"));
    }

    #[test]
    fn tsx_flags_heading_skip() {
        let tsx = r#"function C() { return <div><h1>Title</h1><h4>Too deep</h4></div>; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(rule_ids(&findings).contains(&"heading-order"));
    }

    #[test]
    fn tsx_flags_positive_tabindex() {
        let tsx = r#"function C() { return <div tabIndex="5">x</div>; }"#;
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(rule_ids(&findings).contains(&"tabindex-positive"));
    }

    #[test]
    fn tsx_flags_invalid_aria_attribute() {
        let tsx = r#"function C() { return <div aria-labeledby="x">x</div>; }"#; // typo: should be aria-labelledby
        let findings = scan_jsx_text("C.tsx", tsx, true);
        assert!(rule_ids(&findings).contains(&"aria-valid"));
    }

    #[test]
    fn plain_jsx_file_parses_with_javascript_grammar() {
        let jsx = r#"function C() { return <img src="a.png" />; }"#;
        let findings = scan_jsx_text("C.jsx", jsx, false);
        assert!(!findings.is_empty());
    }

    // --- axe-core runtime report parsing ---

    #[test]
    fn parses_axe_violations_into_findings_per_node() {
        let report = serde_json::json!({
            "violations": [{
                "id": "color-contrast",
                "impact": "serious",
                "help": "Elements must meet minimum color contrast ratio",
                "helpUrl": "https://dequeuniversity.com/rules/axe/color-contrast",
                "description": "Ensures contrast between foreground and background",
                "nodes": [
                    { "target": [".low-contrast-text"] },
                    { "target": [".another-one"] }
                ]
            }]
        });
        let findings = parse_axe_json("http://localhost:3000", &report.to_string()).unwrap();
        assert_eq!(findings.len(), 2);
        assert_eq!(findings[0].rule_id, "color-contrast");
        assert_eq!(findings[0].severity, "high");
        assert!(findings[0].extra.contains("\"kind\":\"runtime\""));
    }

    #[test]
    fn parse_axe_json_rejects_invalid_json() {
        let err = parse_axe_json("http://localhost:3000", "not json").unwrap_err();
        assert!(err.contains("axe-core"));
    }

    // --- config ---

    #[test]
    fn config_roundtrips_and_defaults_to_aa() {
        let dir = tempdir().unwrap();
        let default = config_get(dir.path());
        assert_eq!(default.level, "AA");

        let custom = A11yConfig { level: "AAA".to_string(), wcag_version: "2.2".to_string(), ignore_globs: vec!["dist/**".into()], disabled_rules: vec!["tabindex-positive".into()] };
        config_save(dir.path(), &custom).unwrap();
        let loaded = config_get(dir.path());
        assert_eq!(loaded.level, "AAA");
        assert_eq!(loaded.ignore_globs, vec!["dist/**".to_string()]);
    }

    // --- end-to-end scan orchestration ---

    #[test]
    fn scan_walks_workspace_and_persists_to_findings_store() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), r#"<html><body><img src="a.png"></body></html>"#).unwrap();
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/App.tsx"), r#"function App() { return <button></button>; }"#).unwrap();

        let summary = scan(dir.path(), &A11yConfig::default()).unwrap();
        assert!(summary.total >= 3, "expected img-alt + html-lang + button-name, got {}", summary.total);
        assert_eq!(summary.files_scanned, 2);

        let stored = findings_store::query(dir.path(), &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], ..Default::default() }).unwrap();
        assert!(!stored.is_empty());
    }

    #[test]
    fn rescanning_after_a_fix_prunes_the_stale_finding() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("index.html");
        std::fs::write(&file, r#"<html><body><img src="a.png"></body></html>"#).unwrap();
        scan(dir.path(), &A11yConfig::default()).unwrap();

        std::fs::write(&file, r#"<html lang="en"><body><img src="a.png" alt="fixed"></body></html>"#).unwrap();
        scan(dir.path(), &A11yConfig::default()).unwrap();

        let open = findings_store::query(
            dir.path(),
            &findings_store::FindingsFilter { modules: vec![MODULE_ID.to_string()], statuses: vec!["open".to_string()], ..Default::default() },
        )
        .unwrap();
        assert!(open.iter().all(|f| f.rule_id != "img-alt"), "img-alt should no longer be open after the fix");
    }
}
