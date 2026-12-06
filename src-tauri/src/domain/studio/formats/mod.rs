//! Files the Data Hub's page parses itself (with a 16 MB and 200,000-row limit), read natively into Parquet the engine
//! reads by path (docs/mvs/decisions.md D-25). The table is the web parser's table, cell for cell: same header rule,
//! same cells, same column types (`readableTable`), so SQL over the Parquet copy answers as SQL over the page's table
//! did. The Parquet file goes to `<DLWAY home>/cache/imports/<id>/<name>.parquet`, as large text tables do
//! ([`super::convert`]).
//!
//! Workbooks (`.xlsx .xlsm .xlsb .xls .ods`, [`spreadsheet`]), SQLite databases, Arrow IPC files and `.npy` arrays
//! ([`others`]), told apart by their content.

mod binary;
pub mod js;
pub mod others;
pub mod spreadsheet;
pub mod table;

use std::path::{Path, PathBuf};

use spreadsheet::Sink;
use table::{Cell, Column, TableWriter};

/// What to read.
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// The sheet of a workbook or the table of a SQLite database; the first when missing or not in the file (as the
    /// web parser does).
    #[serde(alias = "sheet")]
    pub table: Option<String>,
    /// The IANA time zone dates are written in (the page's); the computer's when missing.
    pub time_zone: Option<String>,
    /// The page's format id (`xlsx`, `sqlite`, `arrow`, `npy`), for a file its name does not describe (a file in the
    /// project's store is named by its hash): an Arrow stream has no mark of its own.
    pub format: Option<String>,
    /// The name the page gives the file: a one-dimensional `.npy` array's column is named after it (the page's import
    /// passes the file's name; its table readers pass none, so `value`). The path's name when missing.
    pub file_name: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    pub path: String,
    /// The web parser's headers (they may repeat).
    pub headers: Vec<String>,
    /// The Parquet file's columns: the headers made unique, and their types.
    pub columns: Vec<Column>,
    pub rows: u64,
    /// What the file is: `xlsx`, `xlsb`, `xls`, `ods`, `sqlite`, `arrow` or `npy`.
    pub kind: String,
    /// The sheet or SQLite table read (empty for the formats with one table), and all of them.
    pub table: String,
    pub tables: Vec<String>,
    pub time_zone: String,
    pub bytes: u64,
    pub milliseconds: u64,
}

/// Told the rows read so far, every [`TICK_ROWS`] rows; an error stops the reading (a stopped job).
pub type Tick<'t> = &'t mut dyn FnMut(u64) -> Result<(), String>;
pub const TICK_ROWS: u64 = 8192;

struct ToParquet<'f, 't> {
    folder: &'f Path,
    headers: Vec<String>,
    writer: Option<TableWriter>,
    rows: u64,
    tick: Tick<'t>,
}

impl Sink for ToParquet<'_, '_> {
    fn header(&mut self, headers: Vec<String>) -> Result<(), String> {
        self.writer = Some(TableWriter::new(self.folder, &headers)?);
        self.headers = headers;
        Ok(())
    }

    fn row(&mut self, cells: &[Cell]) -> Result<(), String> {
        self.writer.as_mut().ok_or("A row came before the header.")?.push(cells)?;
        self.rows += 1;
        if self.rows % TICK_ROWS == 0 {
            (self.tick)(self.rows)?;
        }
        Ok(())
    }
}

/// What a file is, from its first bytes (and, for an Arrow stream, which has no mark, its name).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Workbook(spreadsheet::Kind),
    Sqlite,
    Arrow,
    Npy,
}

pub fn detect(path: &Path, format: Option<&str>) -> Result<Source, String> {
    use std::io::Read;
    let mut head = [0u8; 16];
    let read = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)).map_err(|e| format!("The file could not be opened: {e}"))?;
    let head = &head[..read];
    if head.starts_with(b"SQLite format 3\0") {
        return Ok(Source::Sqlite);
    }
    if head.starts_with(b"ARROW1") {
        return Ok(Source::Arrow);
    }
    if head.starts_with(b"\x93NUMPY") {
        return Ok(Source::Npy);
    }
    let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if matches!(extension.as_str(), "arrow" | "arrows" | "feather" | "ipc") || format == Some("arrow") {
        return Ok(Source::Arrow);
    }
    spreadsheet::detect(path).map(Source::Workbook).map_err(|_| "This file is not a workbook, a SQLite database, an Arrow file or a NumPy array.".into())
}

/// The sheets of a workbook or the tables of a SQLite database (one entry, unnamed, for the other formats). A workbook's
/// rows are its sheets' declared dimensions, header row included; the other formats' are their data rows (an Arrow
/// file is read through to count them).
pub fn tables(source: &Path) -> Result<Vec<spreadsheet::SheetInfo>, String> {
    let one = |name: String, (rows, columns): (u64, u64)| spreadsheet::SheetInfo { name, visible: true, worksheet: true, rows: Some(rows), columns: Some(columns) };
    match detect(source, None)? {
        Source::Workbook(_) => spreadsheet::sheets(source),
        Source::Sqlite => Ok(others::sqlite_tables(source)?
            .into_iter()
            .map(|(name, rows, columns)| spreadsheet::SheetInfo { name, visible: true, worksheet: true, rows, columns })
            .collect()),
        Source::Arrow => Ok(vec![one(String::new(), others::arrow_size(source)?)]),
        Source::Npy => Ok(vec![one(String::new(), others::npy_size(source)?)]),
    }
}

/// Converts a workbook to Parquet under `imports`.
pub fn convert(source: &Path, request: &Request, imports: &Path) -> Result<Converted, String> {
    convert_with(source, request, imports, &mut |_| Ok(()))
}

/// The data rows a conversion will read, when the file says so cheaply (a workbook's declared dimension, an array's
/// shape); `None` otherwise.
pub fn expected_rows(source: &Path, request: &Request) -> Option<u64> {
    match detect(source, request.format.as_deref()).ok()? {
        Source::Workbook(_) => {
            let sheets = spreadsheet::sheets(source).ok()?;
            let sheet = request.table.as_ref().and_then(|t| sheets.iter().find(|s| &s.name == t)).or(sheets.first())?;
            sheet.rows.map(|rows| rows.saturating_sub(1))
        }
        Source::Npy => others::npy_size(source).ok().map(|(rows, _)| rows),
        Source::Sqlite | Source::Arrow => None,
    }
}

/// [`convert`], telling `tick` the rows read as it goes.
pub fn convert_with(source: &Path, request: &Request, imports: &Path, tick: Tick) -> Result<Converted, String> {
    let started = std::time::Instant::now();
    std::fs::create_dir_all(imports).map_err(|e| format!("The import folder could not be made: {e}"))?;
    super::convert::tidy(imports);
    let folder = imports.join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let outcome = write(source, request, &folder, started, tick);
    if outcome.is_err() {
        let _ = std::fs::remove_dir_all(&folder);
    }
    outcome
}

fn write(source: &Path, request: &Request, folder: &Path, started: std::time::Instant, tick: Tick) -> Result<Converted, String> {
    let dates = js::Dates::new(request.time_zone.as_deref());
    let mut sink = ToParquet { folder, headers: Vec::new(), writer: None, rows: 0, tick };
    let (kind, read) = match detect(source, request.format.as_deref())? {
        Source::Workbook(kind) => {
            let read = spreadsheet::read(source, request.table.as_deref(), &dates, &mut sink)?;
            (kind_name(kind), others::Outcome { table: read.sheet, tables: read.sheet_names, empty: read.empty })
        }
        Source::Sqlite => ("sqlite", others::read_sqlite(source, request.table.as_deref(), &mut sink)?),
        Source::Arrow => ("arrow", others::read_arrow(source, &mut sink)?),
        Source::Npy => {
            let name = request.file_name.clone().unwrap_or_else(|| source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default());
            ("npy", others::read_npy(source, &name, &mut sink)?)
        }
    };
    let writer = match sink.writer {
        Some(writer) if !read.empty => writer,
        _ if read.table.is_empty() => return Err("The file holds no table.".into()),
        _ => return Err(format!("The sheet \"{}\" is empty.", read.table)),
    };
    let rows = writer.rows();
    let stem = source.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "table".into());
    let target: PathBuf = folder.join(format!("{stem}.parquet"));
    let columns = writer.finish(&target)?;
    let bytes = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    Ok(Converted {
        path: target.to_string_lossy().to_string(),
        headers: sink.headers,
        columns,
        rows,
        kind: kind.into(),
        table: read.table,
        tables: read.tables,
        time_zone: dates.zone().to_string(),
        bytes,
        milliseconds: started.elapsed().as_millis() as u64,
    })
}

fn kind_name(kind: spreadsheet::Kind) -> &'static str {
    match kind {
        spreadsheet::Kind::Xlsx => "xlsx",
        spreadsheet::Kind::Xlsb => "xlsb",
        spreadsheet::Kind::Xls => "xls",
        spreadsheet::Kind::Ods => "ods",
    }
}

#[cfg(test)]
mod golden {
    //! The web parser's tables (scripts/parity/formats-golden.mjs) against the native conversion of the same files.
    use super::*;
    use duckdb::types::Value;

    const GOLDEN: &str = include_str!("../../../../tests/fixtures/formats_golden.json");

    fn fixture(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join("formats").join(name)
    }

    fn same(expected: &serde_json::Value, actual: &Value) -> bool {
        match (expected, actual) {
            (serde_json::Value::Null, Value::Null) => true,
            (serde_json::Value::Number(n), Value::Double(d)) => n.as_f64() == Some(*d),
            (serde_json::Value::String(s), Value::Text(t)) => s == t,
            _ => false,
        }
    }

    #[test]
    fn native_tables_equal_the_web_parsers() {
        let golden: serde_json::Value = serde_json::from_str(GOLDEN).unwrap();
        let zone = golden["timeZone"].as_str().unwrap().to_string();
        let imports = std::env::temp_dir().join(format!("dlway-formats-golden-{}", uuid::Uuid::new_v4()));
        let mut problems = Vec::new();
        let cases = golden["cases"].as_array().unwrap();
        for case in cases {
            let file = case["file"].as_str().unwrap();
            let sheet = case["sheet"].as_str().map(str::to_string);
            let label = format!("{file} [{}]", sheet.as_deref().unwrap_or("first"));
            let request = Request { table: sheet, time_zone: Some(zone.clone()), ..Request::default() };
            let converted = convert(&fixture(file), &request, &imports);
            let headers: Vec<String> = case["headers"].as_array().map(|h| h.iter().map(|v| v.as_str().unwrap().to_string()).collect()).unwrap_or_default();
            let converted = match converted {
                Ok(c) => c,
                Err(e) if headers.is_empty() => {
                    assert!(e.contains("empty"), "{label}: {e}");
                    continue;
                }
                Err(e) => {
                    problems.push(format!("{label}: {e}"));
                    continue;
                }
            };
            if converted.table != case["activeSheet"].as_str().unwrap_or_default() {
                problems.push(format!("{label}: sheet {} (web {})", converted.table, case["activeSheet"]));
            }
            if converted.headers != headers {
                problems.push(format!("{label}: headers {:?}\n    web {:?}", converted.headers, headers));
                continue;
            }
            let types: Vec<String> = converted.columns.iter().map(|c| c.kind.clone()).collect();
            let web_types: Vec<String> = case["types"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
            if types != web_types {
                problems.push(format!("{label}: types {types:?}\n    web {web_types:?}"));
            }
            let connection = duckdb::Connection::open_in_memory().unwrap();
            let mut statement = connection.prepare(&format!("SELECT * FROM read_parquet('{}')", converted.path.replace('\'', "''"))).unwrap();
            let width = headers.len();
            let rows: Vec<Vec<Value>> = statement.query_map([], |r| (0..width).map(|i| r.get::<_, Value>(i)).collect()).unwrap().map(|r| r.unwrap()).collect();
            let web_rows = case["rows"].as_array().unwrap();
            if rows.len() != web_rows.len() {
                problems.push(format!("{label}: {} rows (web {})", rows.len(), web_rows.len()));
            }
            for (r, (row, web)) in rows.iter().zip(web_rows).enumerate() {
                for (c, (cell, web_cell)) in row.iter().zip(web.as_array().unwrap()).enumerate() {
                    if !same(web_cell, cell) {
                        problems.push(format!("{label}: row {r} column {} ({}): {cell:?}, web {web_cell}", c, headers[c]));
                    }
                }
            }
        }
        let _ = std::fs::remove_dir_all(&imports);
        assert!(problems.is_empty(), "{} of {} cases differ:\n{}", problems.len(), cases.len(), problems.join("\n"));
    }

    /// A large workbook's conversion time: `DLWAY_BIG_WORKBOOK=<path> cargo test --lib big_workbook -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn big_workbook() {
        let Some(path) = std::env::var_os("DLWAY_BIG_WORKBOOK") else { return };
        let imports = std::env::temp_dir().join(format!("dlway-formats-big-{}", uuid::Uuid::new_v4()));
        let converted = convert(Path::new(&path), &Request::default(), &imports).unwrap();
        println!("{} rows, {:?}, {} bytes of Parquet, {} ms", converted.rows, converted.columns, converted.bytes, converted.milliseconds);
        let _ = std::fs::remove_dir_all(&imports);
        // Reading alone.
        struct Count(u64);
        impl Sink for Count {
            fn header(&mut self, _: Vec<String>) -> Result<(), String> {
                Ok(())
            }
            fn row(&mut self, _: &[Cell]) -> Result<(), String> {
                self.0 += 1;
                Ok(())
            }
        }
        let started = std::time::Instant::now();
        let mut count = Count(0);
        spreadsheet::read(Path::new(&path), None, &js::Dates::new(None), &mut count).unwrap();
        println!("read alone: {} rows in {} ms", count.0, started.elapsed().as_millis());
    }

    #[test]
    fn an_xlsb_with_compact_cells_is_read_whole_and_a_workbook_is_sized() {
        // The compact cell records (`BrtShort…`) are read by the vendored calamine: every cell of the compact file is in the table, as in the same workbook
        // written with the long records (the golden holds both to the page's reader).
        let imports = std::env::temp_dir().join(format!("dlway-formats-xlsb-{}", uuid::Uuid::new_v4()));
        let compact = convert(&fixture("types.xlsb"), &Request::default(), &imports).unwrap();
        let long = convert(&fixture("types-long.xlsb"), &Request::default(), &imports).unwrap();
        assert_eq!((compact.rows, compact.headers.clone()), (long.rows, long.headers.clone()));
        assert!(compact.rows > 5, "{} rows", compact.rows);
        let sheets = tables(&fixture("types.xls")).unwrap();
        assert_eq!(sheets.iter().map(|s| (s.name.as_str(), s.rows, s.columns)).collect::<Vec<_>>(), vec![("Types", Some(14), Some(13)), ("Second", Some(5), Some(4)), ("Hidden", Some(2), Some(1))]);
        let _ = std::fs::remove_dir_all(&imports);
    }

    #[test]
    fn files_are_told_apart_and_their_tables_sized() {
        let sized = |file: &str| tables(&fixture(file)).unwrap().into_iter().map(|s| (s.name, s.rows, s.columns)).collect::<Vec<_>>();
        let one = |rows, columns| vec![(String::new(), Some(rows), Some(columns))];
        assert_eq!(
            sized("tables.sqlite"),
            vec![("Zeta".into(), Some(2), Some(2)), ("empty_t".into(), Some(0), Some(2)), ("people".into(), Some(4), Some(7)), ("we\"ird".into(), Some(1), Some(2))]
        );
        assert_eq!(sized("types-stream.arrow"), one(8, 19));
        assert_eq!(sized("types.arrow"), one(4, 19));
        assert_eq!(sized("grid.npy"), one(3, 4));
        assert_eq!(sized("measure.npy"), one(5, 1));
        assert_eq!(sized("scalar.npy"), one(1, 1));
        assert_eq!(sized("cube.npy"), one(1, 5));
        assert_eq!(detect(&fixture("types-stream.arrow"), None).unwrap(), Source::Arrow);
        assert_eq!(detect(&fixture("types.ods"), None).unwrap(), Source::Workbook(spreadsheet::Kind::Ods));
        assert!(detect(&fixture("../formats_golden.json"), None).is_err());
    }

    /// A file in the project's store is named by its hash: the page's format id tells an Arrow stream, and a `.npy`
    /// array's column takes the name the page gives (its table readers give none: `value`).
    #[test]
    fn a_store_file_is_read_as_the_page_names_it() {
        let store = std::env::temp_dir().join(format!("dlway-formats-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&store).unwrap();
        let blob = store.join("9f2c41");
        std::fs::copy(fixture("types-stream.arrow"), &blob).unwrap();
        assert!(detect(&blob, None).is_err());
        let request = Request { format: Some("arrow".into()), ..Request::default() };
        assert_eq!(convert(&blob, &request, &store.join("imports")).unwrap().rows, 8);
        std::fs::copy(fixture("measure.npy"), &blob).unwrap();
        let request = Request { file_name: Some("value.npy".into()), ..Request::default() };
        assert_eq!(convert(&blob, &request, &store.join("imports")).unwrap().headers, vec!["value".to_string()]);
        let _ = std::fs::remove_dir_all(&store);
    }
}
