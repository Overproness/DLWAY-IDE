//! The "gist" of an attached file: a short, readable note that goes into the prompt next to it.
//! A long source file gets an outline with line numbers, so the model can find its way around;
//! a table gets its columns; an image gets its format and size.

use std::path::Path;

/// Shorter files are sent whole and need no outline.
const OUTLINE_FROM_LINES: usize = 150;
const MAX_ENTRIES: usize = 80;
const MAX_ENTRY_CHARS: usize = 120;

pub fn text_gist(name: &str, content: &str) -> Option<String> {
    let total = content.lines().count();
    if total < OUTLINE_FROM_LINES {
        return None;
    }
    let extension = extension_of(name);
    let size = human_size(content.len() as u64);
    let header = format!("{name}: {total} lines, {size}.");

    if extension == "csv" || extension == "tsv" {
        let separator = if extension == "tsv" { '\t' } else { ',' };
        let columns: Vec<&str> = content.lines().next()?.split(separator).map(|c| c.trim().trim_matches('"')).collect();
        return Some(format!("{header}\nColumns ({}): {}", columns.len(), clip(&columns.join(", "), 600)));
    }

    let entries = outline(&extension, content);
    if entries.is_empty() {
        return None;
    }
    let mut gist = format!("{header}\nOutline:");
    for (line, text) in entries.iter().take(MAX_ENTRIES) {
        gist.push_str(&format!("\n  L{line}: {}", clip(text, MAX_ENTRY_CHARS)));
    }
    if entries.len() > MAX_ENTRIES {
        gist.push_str(&format!("\n  (and {} more)", entries.len() - MAX_ENTRIES));
    }
    Some(gist)
}

pub fn image_gist(name: &str, bytes: u64, described: bool) -> String {
    let format = extension_of(name).to_uppercase();
    let note = if described { "" } else { " No local vision model described it, so its contents are not included." };
    format!("{name}: {format} image, {}.{note}", human_size(bytes))
}

fn extension_of(name: &str) -> String {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// `(line number, line)` for each line that opens a named part of the file.
fn outline(extension: &str, content: &str) -> Vec<(usize, String)> {
    let mut in_fence = false;
    content
        .lines()
        .enumerate()
        .filter(|(_, line)| {
            let trimmed = line.trim_start();
            match extension {
                "py" => starts_with_any(trimmed, &["def ", "async def ", "class "]),
                "rs" => starts_with_any(strip_rust_modifiers(trimmed), &["fn ", "struct ", "enum ", "trait ", "impl ", "impl<", "mod "]),
                "ts" | "tsx" | "js" | "jsx" | "mjs" => is_script_declaration(line),
                "md" | "markdown" => {
                    if trimmed.starts_with("```") {
                        in_fence = !in_fence;
                    }
                    !in_fence && trimmed.starts_with('#')
                }
                _ => false,
            }
        })
        .map(|(index, line)| (index + 1, line.trim_end().trim_end_matches('{').trim_end().to_string()))
        .collect()
}

fn starts_with_any(text: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|p| text.starts_with(p))
}

fn strip_rust_modifiers(mut line: &str) -> &str {
    for modifier in ["pub(crate) ", "pub(super) ", "pub ", "const ", "async ", "unsafe "] {
        line = line.strip_prefix(modifier).unwrap_or(line);
    }
    line
}

fn is_script_declaration(line: &str) -> bool {
    let top_level = !line.starts_with(char::is_whitespace);
    let mut rest = line.trim_start();
    for modifier in ["export ", "default ", "declare ", "abstract ", "async "] {
        rest = rest.strip_prefix(modifier).unwrap_or(rest);
    }
    if starts_with_any(rest, &["function ", "function* ", "class "]) {
        return true;
    }
    // Types and constants only count at the top level; inside a function they are detail.
    top_level
        && (starts_with_any(rest, &["interface ", "type ", "enum "])
            || (rest.starts_with("const ") && (rest.contains("=>") || rest.contains("= function"))))
}

fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

fn human_size(bytes: u64) -> String {
    match bytes {
        0..=1023 => format!("{bytes} B"),
        1024..=1_048_575 => format!("{:.1} KB", bytes as f64 / 1024.0),
        _ => format!("{:.1} MB", bytes as f64 / 1_048_576.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn padded(head: &str) -> String {
        format!("{head}\n{}", "    x = 1\n".repeat(OUTLINE_FROM_LINES))
    }

    #[test]
    fn short_files_need_no_gist() {
        assert_eq!(text_gist("a.py", "def f():\n    pass\n"), None);
    }

    #[test]
    fn long_python_gets_an_outline_with_line_numbers() {
        let gist = text_gist("train.py", &padded("import torch\nclass Trainer:\n    def fit(self):")).unwrap();
        assert!(gist.starts_with("train.py: 153 lines, "), "{gist}");
        assert!(gist.contains("\n  L2: class Trainer:"), "{gist}");
        assert!(gist.contains("\n  L3:     def fit(self):"), "{gist}");
        assert!(!gist.contains("import torch"), "{gist}");
    }

    #[test]
    fn rust_and_typescript_declarations_are_found() {
        let rust = text_gist("lib.rs", &padded("pub struct A {\npub(crate) async fn b() {")).unwrap();
        assert!(rust.contains("L1: pub struct A") && rust.contains("L2: pub(crate) async fn b()"), "{rust}");
        let ts = text_gist("a.ts", &padded("export const f = () => {\nexport default class B {\n    const inner = () => 1;")).unwrap();
        assert!(ts.contains("L1: export const f = () =>") && ts.contains("L2: export default class B"), "{ts}");
        assert!(!ts.contains("inner"), "{ts}");
    }

    #[test]
    fn markdown_headings_skip_code_fences() {
        let gist = text_gist("notes.md", &padded("# Title\n```sh\n# a shell comment\n```\n## Part")).unwrap();
        assert!(gist.contains("# Title") && gist.contains("## Part") && !gist.contains("shell comment"), "{gist}");
    }

    #[test]
    fn tables_list_their_columns() {
        let gist = text_gist("data.csv", &format!("id,\"label\",score\n{}", "1,a,2\n".repeat(200))).unwrap();
        assert!(gist.ends_with("Columns (3): id, label, score"), "{gist}");
    }

    #[test]
    fn files_with_nothing_to_outline_get_none() {
        assert_eq!(text_gist("big.log", &"line\n".repeat(500)), None);
    }

    #[test]
    fn images_say_when_nobody_looked_at_them() {
        assert_eq!(image_gist("shot.png", 250_000, true), "shot.png: PNG image, 244.1 KB.");
        assert!(image_gist("shot.png", 10, false).contains("No local vision model"));
    }
}
