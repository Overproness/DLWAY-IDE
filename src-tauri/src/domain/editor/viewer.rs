//! Opening files that are not text (docs/native-port/15 item 1, docs/mvs/04-ide-core.md C-5): what kind a file is,
//! a page of rows of a table file through DuckDB (Parquet, Arrow, CSV and JSON lines, never loaded whole), and a
//! summary of model files. No `tauri::` imports here; the commands are in `application/commands/viewer.rs`.

use std::io::Read;
use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

/// Text files above this size open as a table (CSV, TSV, JSON lines) or read-only text, not in the editor.
pub const LARGE_TEXT: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    Image,
    Pdf,
    Table,
    Model,
    Media,
    Binary,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub kind: Kind,
    pub size: u64,
    pub mime: Option<String>,
    /// For a table: the DuckDB reader that opens it.
    pub reader: Option<String>,
}

fn extension(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

/// The reader for a table file, by extension.
pub fn table_reader(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "parquet" | "pq" => "read_parquet",
        "csv" | "tsv" | "tab" => "read_csv_auto",
        "jsonl" | "ndjson" => "read_json_auto",
        "arrow" | "feather" | "ipc" => "read_arrow",
        _ => return None,
    })
}

fn mime_of(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => return None,
    })
}

const MODEL_EXTENSIONS: &[&str] = &["onnx", "safetensors", "pt", "pth", "ckpt", "pkl", "pickle", "joblib", "h5", "hdf5", "keras", "gguf", "tflite", "pb", "npy", "npz"];

/// Whether the first bytes look like text: no NUL, and valid UTF-8 (a character cut at the end is allowed).
pub fn looks_like_text(head: &[u8]) -> bool {
    if head.contains(&0) {
        return false;
    }
    match std::str::from_utf8(head) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none(),
    }
}

/// What a file is, from its extension and, when that says nothing, its first bytes.
pub fn probe(path: &Path) -> Result<Probe, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let size = meta.len();
    let ext = extension(path);
    let mime = mime_of(&ext).map(str::to_string);
    let reader = table_reader(&ext).map(str::to_string);
    let kind = if let Some(m) = &mime {
        if m == "application/pdf" {
            Kind::Pdf
        } else if m.starts_with("image/") {
            Kind::Image
        } else {
            Kind::Media
        }
    } else if matches!(ext.as_str(), "parquet" | "pq" | "arrow" | "feather" | "ipc") {
        Kind::Table
    } else if reader.is_some() && size > LARGE_TEXT {
        Kind::Table
    } else if MODEL_EXTENSIONS.contains(&ext.as_str()) {
        Kind::Model
    } else {
        let mut head = vec![0u8; 8192];
        let read = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)).map_err(|e| e.to_string())?;
        if looks_like_text(&head[..read]) {
            Kind::Text
        } else {
            Kind::Binary
        }
    };
    Ok(Probe { kind, size, mime, reader: if kind == Kind::Table { reader } else { None } })
}

/// The first `max` bytes (all of a small file).
pub fn head(path: &Path, max: usize) -> Result<Vec<u8>, String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
    let mut out = Vec::with_capacity(max.min(1 << 20));
    file.by_ref().take(max as u64).read_to_end(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

// ── Tables ─────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablePage {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Value>>,
    /// All rows in the file.
    pub total: u64,
    pub offset: u64,
}

#[derive(Debug, Serialize)]
pub struct Column {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

fn cell(value: duckdb::types::ValueRef<'_>) -> Value {
    use duckdb::types::ValueRef as V;
    match value {
        V::Null => Value::Null,
        V::Boolean(b) => json!(b),
        V::TinyInt(n) => json!(n),
        V::SmallInt(n) => json!(n),
        V::Int(n) => json!(n),
        V::BigInt(n) => json!(n),
        V::UTinyInt(n) => json!(n),
        V::USmallInt(n) => json!(n),
        V::UInt(n) => json!(n),
        V::UBigInt(n) => json!(n),
        V::Float(f) => serde_json::Number::from_f64(f as f64).map(Value::Number).unwrap_or_else(|| json!(f.to_string())),
        V::Double(f) => serde_json::Number::from_f64(f).map(Value::Number).unwrap_or_else(|| json!(f.to_string())),
        V::Text(bytes) => json!(String::from_utf8_lossy(bytes)),
        V::Blob(bytes) => json!(format!("<{} bytes>", bytes.len())),
        other => json!(format!("{:?}", other.to_owned()).chars().take(200).collect::<String>()),
    }
}

/// A connection that may read exactly one file and nothing else.
fn locked_to(path: &Path) -> Result<duckdb::Connection, String> {
    let connection = duckdb::Connection::open_in_memory().map_err(|e| format!("The data engine could not start: {e}"))?;
    let file = path.to_string_lossy().replace('\\', "/");
    connection
        .execute_batch(&format!("SET allowed_paths = [{}]; SET enable_external_access = false; SET threads = 4;", literal(&file)))
        .map_err(|e| format!("The data engine could not be locked to the file: {e}"))?;
    Ok(connection)
}

/// Rows `offset..offset + limit` of a table file, with the total number of rows.
pub fn table_page(path: &Path, offset: u64, limit: u64) -> Result<TablePage, String> {
    let reader = table_reader(&extension(path)).ok_or("This file is not a table DLWAY can read.")?;
    let file = literal(&path.to_string_lossy().replace('\\', "/"));
    let source = if reader == "read_csv_auto" && extension(path) == "tsv" { format!("read_csv_auto({file}, delim = '\t')") } else { format!("{reader}({file})") };
    let connection = locked_to(path)?;
    let total: u64 = connection.query_row(&format!("SELECT count(*) FROM {source}"), [], |row| row.get::<_, i64>(0)).map_err(|e| e.to_string())? as u64;
    let limit = limit.clamp(1, 5000);
    let mut statement = connection.prepare(&format!("SELECT * FROM {source} LIMIT {limit} OFFSET {offset}")).map_err(|e| e.to_string())?;
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut count = 0usize;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let width = row.as_ref().column_count();
        if count == 0 {
            count = width;
        }
        out.push((0..width).map(|i| row.get_ref(i).map(cell).unwrap_or(Value::Null)).collect());
    }
    drop(rows);
    let columns = {
        let mut describe = connection.prepare(&format!("DESCRIBE SELECT * FROM {source}")).map_err(|e| e.to_string())?;
        let found = describe.query_map([], |row| Ok(Column { name: row.get(0)?, kind: row.get(1)? })).map_err(|e| e.to_string())?;
        found.filter_map(Result::ok).collect()
    };
    Ok(TablePage { columns, rows: out, total, offset })
}

// ── Models ─────────────────────────────────────────────────────────────────────────────────────

/// What can be told about a model file without loading it (and without running anything in it).
pub fn model_summary(path: &Path) -> Result<Value, String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    let ext = extension(path);
    let mut details = json!({ "format": ext, "size": size });
    match ext.as_str() {
        "safetensors" => {
            let head = head(path, 8)?;
            if head.len() == 8 {
                let length = u64::from_le_bytes(head[..8].try_into().unwrap()) as usize;
                if length < 100 * 1024 * 1024 {
                    let bytes = head_range(path, 8, length)?;
                    if let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(&bytes) {
                        let mut tensors = Vec::new();
                        let mut parameters: u64 = 0;
                        for (name, info) in &map {
                            if name == "__metadata__" {
                                details["metadata"] = info.clone();
                                continue;
                            }
                            let shape: Vec<u64> = info["shape"].as_array().map(|a| a.iter().filter_map(Value::as_u64).collect()).unwrap_or_default();
                            parameters += shape.iter().product::<u64>().max(if shape.is_empty() { 1 } else { 0 });
                            tensors.push(json!({ "name": name, "dtype": info["dtype"], "shape": shape }));
                        }
                        tensors.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
                        details["parameters"] = json!(parameters);
                        details["tensorCount"] = json!(tensors.len());
                        details["tensors"] = Value::Array(tensors.into_iter().take(500).collect());
                    }
                }
            }
        }
        "gguf" => {
            let head = head(path, 8)?;
            if head.len() == 8 && &head[..4] == b"GGUF" {
                details["ggufVersion"] = json!(u32::from_le_bytes(head[4..8].try_into().unwrap()));
            }
        }
        "pt" | "pth" | "ckpt" | "keras" | "npz" => {
            // PyTorch and Keras files are zip archives: their entries are listed, nothing in them is run.
            if let Ok(file) = std::fs::File::open(path) {
                if let Ok(mut archive) = zip::ZipArchive::new(file) {
                    let names: Vec<String> = (0..archive.len().min(200)).filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string())).collect();
                    details["entries"] = json!(names);
                    details["entryCount"] = json!(archive.len());
                }
            }
            if matches!(ext.as_str(), "pt" | "pth" | "ckpt") {
                details["warning"] = json!("Loading this file in Python can run code it contains (pickle). Load it only if you trust where it came from, or with torch.load(weights_only=True).");
            }
        }
        "pkl" | "pickle" | "joblib" => {
            details["warning"] = json!("A pickle file runs code when it is loaded. DLWAY does not open it; load it only if you trust where it came from.");
        }
        "onnx" => {
            details["note"] = json!("An ONNX model. Deployment and plan 08's native scoring read it.");
        }
        _ => {}
    }
    Ok(details)
}

fn head_range(path: &Path, start: u64, length: usize) -> Result<Vec<u8>, String> {
    use std::io::{Seek, SeekFrom};
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut out = vec![0u8; length];
    file.read_exact(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("dlway-viewer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn kinds_come_from_the_extension_then_the_bytes() {
        let dir = scratch();
        let write = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        assert_eq!(probe(&write("a.png", b"\x89PNG....")).unwrap().kind, Kind::Image);
        assert_eq!(probe(&write("a.pdf", b"%PDF-1.7")).unwrap().kind, Kind::Pdf);
        assert_eq!(probe(&write("a.parquet", b"PAR1")).unwrap().kind, Kind::Table);
        assert_eq!(probe(&write("small.csv", b"a,b\n1,2\n")).unwrap().kind, Kind::Text);
        assert_eq!(probe(&write("w.safetensors", b"\0\0")).unwrap().kind, Kind::Model);
        assert_eq!(probe(&write("notes.txt", "héllo ✓".as_bytes())).unwrap().kind, Kind::Text);
        assert_eq!(probe(&write("blob.dat", b"\x00\x01\x02")).unwrap().kind, Kind::Binary);
        assert_eq!(probe(&write("a.mp4", b"....")).unwrap().kind, Kind::Media);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_csv_is_read_in_pages_and_the_engine_reads_nothing_else() {
        let dir = scratch();
        let path = dir.join("big.csv");
        let mut text = String::from("id,name\n");
        for i in 0..1000 {
            text.push_str(&format!("{i},row {i}\n"));
        }
        std::fs::write(&path, text).unwrap();
        let page = table_page(&path, 990, 50).unwrap();
        assert_eq!(page.total, 1000);
        assert_eq!(page.rows.len(), 10);
        assert_eq!(page.rows[0][0], json!(990));
        assert_eq!(page.columns[1].name, "name");
        // The locked connection cannot read another file.
        let other = dir.join("secret.csv");
        std::fs::write(&other, "x\n1\n").unwrap();
        let connection = locked_to(&path).unwrap();
        let sql = format!("SELECT * FROM read_csv_auto({})", literal(&other.to_string_lossy().replace('\\', "/")));
        assert!(connection.prepare(&sql).and_then(|mut s| s.query([]).map(|_| ())).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_safetensors_header_is_summarised() {
        let dir = scratch();
        let header = br#"{"__metadata__":{"format":"pt"},"w":{"dtype":"F32","shape":[2,3],"data_offsets":[0,24]},"b":{"dtype":"F32","shape":[3],"data_offsets":[24,36]}}"#;
        let mut bytes = (header.len() as u64).to_le_bytes().to_vec();
        bytes.extend_from_slice(header);
        bytes.extend_from_slice(&[0u8; 36]);
        let path = dir.join("m.safetensors");
        std::fs::write(&path, bytes).unwrap();
        let summary = model_summary(&path).unwrap();
        assert_eq!(summary["parameters"], 9);
        assert_eq!(summary["tensorCount"], 2);
        assert_eq!(summary["tensors"][0]["name"], "b");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn text_detection_allows_a_cut_character() {
        assert!(looks_like_text("abc".as_bytes()));
        assert!(looks_like_text(&"é".as_bytes()[..1]));
        assert!(!looks_like_text(b"a\x00b"));
        assert!(!looks_like_text(b"\xff\xfe\xfd x"));
    }
}
