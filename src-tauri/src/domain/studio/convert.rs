//! A large text table turned into Parquet by native DuckDB before the Data Hub imports it (docs/native-port/03 step 2).
//! The Data Hub's own import keeps a large CSV as the file plus an index of every row's offset, built and held in
//! the page; past roughly 45 million rows that index no longer fits in a JavaScript string and the import fails
//! ("Invalid string length"), and long before that it is slow. Parquet is a format the engine reads by itself, so the
//! page never indexes it. The conversion reads the file in place and writes `<DLWAY home>/cache/imports/<id>/<name>.parquet`.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use duckdb::Connection;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    pub path: String,
    pub rows: u64,
    pub bytes: u64,
    pub milliseconds: u64,
}

/// The text formats converted, by the Data Hub's format id.
pub fn reader_for(kind: &str, source: &Path) -> Option<String> {
    let path = literal(&source.to_string_lossy());
    match kind {
        "csv" | "tsv" | "psv" => Some(format!("read_csv_auto({path})")),
        "jsonl" => Some(format!("read_json_auto({path}, format = 'newline_delimited')")),
        _ => None,
    }
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// Imports older than a day are removed: by then the Data Hub has its own copy.
pub(crate) fn tidy(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let day = Duration::from_secs(24 * 3600);
    for entry in entries.flatten() {
        let old = entry.metadata().and_then(|m| m.modified()).map(|t| SystemTime::now().duration_since(t).unwrap_or_default() > day).unwrap_or(false);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Converts `source` (a Data Hub format id `kind`) to Parquet under `imports`.
pub fn to_parquet(source: &Path, kind: &str, imports: &Path) -> Result<Converted, String> {
    to_parquet_with(source, kind, imports, &mut |_| {})
}

/// [`to_parquet`], handing `started` what stops the conversion (a job's stop).
pub fn to_parquet_with(source: &Path, kind: &str, imports: &Path, started_with: &mut dyn FnMut(std::sync::Arc<duckdb::InterruptHandle>)) -> Result<Converted, String> {
    let started = std::time::Instant::now();
    let reader = reader_for(kind, source).ok_or_else(|| format!("{kind} files are not converted natively."))?;
    std::fs::create_dir_all(imports).map_err(|e| format!("The import folder could not be made: {e}"))?;
    tidy(imports);
    let folder = imports.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let stem = source.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "table".into());
    let target: PathBuf = folder.join(format!("{stem}.parquet"));
    let connection = Connection::open_in_memory().map_err(|e| e.to_string())?;
    started_with(connection.interrupt_handle());
    let outcome = connection
        .execute_batch(&format!("COPY (SELECT * FROM {reader}) TO {} (FORMAT PARQUET, COMPRESSION ZSTD)", literal(&target.to_string_lossy())))
        .map_err(|e| format!("The file could not be read as a table: {e}"));
    if let Err(error) = outcome {
        let _ = std::fs::remove_dir_all(&folder);
        return Err(error);
    }
    let rows: i64 = connection
        .query_row(&format!("SELECT count(*) FROM read_parquet({})", literal(&target.to_string_lossy())), [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let bytes = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    Ok(Converted { path: target.to_string_lossy().to_string(), rows: rows.max(0) as u64, bytes, milliseconds: started.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_csv_becomes_parquet_with_its_rows_and_types() {
        let folder = std::env::temp_dir().join(format!("dlway-convert-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let csv = folder.join("o'neil data.csv");
        std::fs::write(&csv, "id,name,amount\n1,a,1.5\n2,\"b, c\",\n3,ç,-2\n").unwrap();
        let converted = to_parquet(&csv, "csv", &folder.join("imports")).unwrap();
        assert_eq!(converted.rows, 3);
        assert!(converted.path.ends_with("o'neil data.parquet"));
        let connection = Connection::open_in_memory().unwrap();
        let (name, total): (String, f64) = connection
            .query_row(&format!("SELECT string_agg(name, '|' ORDER BY id), sum(amount) FROM read_parquet({})", literal(&converted.path)), [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(name, "a|b, c|ç");
        assert_eq!(total, -0.5);
        assert!(to_parquet(&csv, "xlsx", &folder.join("imports")).is_err());
        let _ = std::fs::remove_dir_all(&folder);
    }
}
