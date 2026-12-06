//! Rows to Parquet, typed the way the web types a parsed table (`readableTable` in
//! `lib/dataHub/engine/readableTable.ts`): a column whose filled cells are all numbers is DOUBLE, any other column is
//! text (VARCHAR), and an empty cell is NULL. A number in a text column is the text JavaScript writes for it.
//!
//! Rows are staged in a DuckDB database file next to the Parquet file (so a workbook larger than memory converts), all
//! as text; the last step casts the numeric columns and writes Parquet in the order the rows came.

use std::path::{Path, PathBuf};

use duckdb::{appender_params_from_iter, Connection};

use super::js::number_to_string;

/// A cell of the table, already turned into what the web parser gives (booleans and dates are text).
#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Empty,
    Number(f64),
    Text(String),
}

/// A column of the written table.
#[derive(Clone, Debug, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Column {
    pub name: String,
    /// `DOUBLE` or `VARCHAR`.
    #[serde(rename = "type")]
    pub kind: String,
}

const BATCH: usize = 8192;

pub struct TableWriter {
    /// Taken when the writer is dropped, so the staging file can be removed.
    connection: Option<Connection>,
    staging: PathBuf,
    names: Vec<String>,
    numeric: Vec<bool>,
    filled: Vec<bool>,
    pending: Vec<Vec<Option<String>>>,
    rows: u64,
}

/// Column names DuckDB accepts: duplicates (compared without case, as DuckDB compares names) get `_1`, `_2`, …
pub fn unique_names(headers: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    headers
        .iter()
        .map(|header| {
            // A column needs a name.
            let header = if header.is_empty() { "column" } else { header.as_str() };
            let mut name = header.to_string();
            let mut n = 1;
            while !seen.insert(name.to_lowercase()) {
                name = format!("{header}_{n}");
                n += 1;
            }
            name
        })
        .collect()
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

impl TableWriter {
    /// Starts a table with these headers, staged in `folder`.
    pub fn new(folder: &Path, headers: &[String]) -> Result<Self, String> {
        if headers.is_empty() {
            return Err("The sheet has no columns.".into());
        }
        let staging = folder.join(format!("staging-{}.duckdb", uuid::Uuid::new_v4()));
        let connection = Connection::open(&staging).map_err(|e| format!("The staging table could not be made: {e}"))?;
        let columns: Vec<String> = (0..headers.len()).map(|i| format!("c{i} VARCHAR")).collect();
        connection
            .execute_batch(&format!("SET preserve_insertion_order = true; CREATE TABLE staging ({});", columns.join(", ")))
            .map_err(|e| format!("The staging table could not be made: {e}"))?;
        Ok(TableWriter {
            connection: Some(connection),
            staging,
            names: unique_names(headers),
            numeric: vec![true; headers.len()],
            filled: vec![false; headers.len()],
            pending: Vec::with_capacity(BATCH),
            rows: 0,
        })
    }

    /// Adds a row; cells past the headers are dropped and missing ones are empty, as in the web parser.
    pub fn push(&mut self, cells: &[Cell]) -> Result<(), String> {
        let width = self.names.len();
        let mut row = Vec::with_capacity(width);
        for i in 0..width {
            row.push(match cells.get(i) {
                None | Some(Cell::Empty) => None,
                Some(Cell::Number(n)) => {
                    self.filled[i] = true;
                    Some(number_to_string(*n))
                }
                Some(Cell::Text(t)) if t.is_empty() => None,
                Some(Cell::Text(t)) => {
                    self.filled[i] = true;
                    self.numeric[i] = false;
                    Some(t.clone())
                }
            });
        }
        self.pending.push(row);
        self.rows += 1;
        if self.pending.len() >= BATCH {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<(), String> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let connection = self.connection.as_ref().ok_or("The table is closed.")?;
        let mut appender = connection.appender("staging").map_err(|e| e.to_string())?;
        for row in self.pending.drain(..) {
            appender.append_row(appender_params_from_iter(row)).map_err(|e| format!("A row could not be staged: {e}"))?;
        }
        appender.flush().map_err(|e| e.to_string())
    }

    pub fn rows(&self) -> u64 {
        self.rows
    }

    /// Writes the Parquet file and removes the staging table. Returns the columns as written.
    pub fn finish(mut self, target: &Path) -> Result<Vec<Column>, String> {
        self.write(target)
    }

    fn write(&mut self, target: &Path) -> Result<Vec<Column>, String> {
        self.flush()?;
        let columns: Vec<Column> = self
            .names
            .iter()
            .enumerate()
            .map(|(i, name)| Column { name: name.clone(), kind: if self.filled[i] && self.numeric[i] { "DOUBLE" } else { "VARCHAR" }.into() })
            .collect();
        let select: Vec<String> = columns
            .iter()
            .enumerate()
            .map(|(i, c)| if c.kind == "DOUBLE" { format!("CAST(c{i} AS DOUBLE) AS {}", ident(&c.name)) } else { format!("c{i} AS {}", ident(&c.name)) })
            .collect();
        let connection = self.connection.as_ref().ok_or("The table is closed.")?;
        connection
            .execute_batch(&format!(
                "COPY (SELECT {} FROM staging) TO {} (FORMAT PARQUET, COMPRESSION ZSTD)",
                select.join(", "),
                literal(&target.to_string_lossy())
            ))
            .map_err(|e| format!("The Parquet file could not be written: {e}"))?;
        Ok(columns)
    }
}

impl Drop for TableWriter {
    fn drop(&mut self) {
        // Finished or not, nothing of the staging table is left behind.
        drop(self.connection.take());
        let _ = std::fs::remove_file(&self.staging);
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.wal", self.staging.to_string_lossy())));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_are_typed_as_the_web_types_them() {
        let folder = std::env::temp_dir().join(format!("dlway-table-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let headers: Vec<String> = ["n", "mixed", "text", "empty", "N"].iter().map(|s| s.to_string()).collect();
        let mut writer = TableWriter::new(&folder, &headers).unwrap();
        writer.push(&[Cell::Number(1.5), Cell::Number(1e21), Cell::Text("a".into()), Cell::Empty, Cell::Number(2.0)]).unwrap();
        writer.push(&[Cell::Empty, Cell::Text("x".into()), Cell::Text(String::new()), Cell::Text(String::new())]).unwrap();
        writer.push(&[Cell::Number(-0.1), Cell::Number(3.0), Cell::Text("c".into()), Cell::Empty, Cell::Number(4.0), Cell::Text("dropped".into())]).unwrap();
        let target = folder.join("t.parquet");
        let columns = writer.finish(&target).unwrap();
        assert_eq!(columns.iter().map(|c| (c.name.as_str(), c.kind.as_str())).collect::<Vec<_>>(), vec![("n", "DOUBLE"), ("mixed", "VARCHAR"), ("text", "VARCHAR"), ("empty", "VARCHAR"), ("N_1", "DOUBLE")]);
        let connection = Connection::open_in_memory().unwrap();
        let rows: Vec<(Option<f64>, Option<String>, Option<String>, Option<String>)> = connection
            .prepare(&format!("SELECT n, mixed, text, empty FROM read_parquet({})", literal(&target.to_string_lossy())))
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(rows[0], (Some(1.5), Some("1e+21".into()), Some("a".into()), None));
        assert_eq!(rows[1], (None, Some("x".into()), None, None));
        assert_eq!(rows[2], (Some(-0.1), Some("3".into()), Some("c".into()), None));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1, "only the Parquet file is left");
        let _ = std::fs::remove_dir_all(&folder);
    }
}
