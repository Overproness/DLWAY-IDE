//! SQLite tables, Arrow IPC (Feather v2) files and `.npy` arrays, read into the table the web's parser gives
//! (`lib/dataHub/parse/{sqlite,arrow,npy,tensorRows}.ts`), through the same writer as workbooks.
//!
//! - SQLite (`parseSqlite`, sql.js): the table asked for, else the first by name (`ORDER BY name`, as SQLite sorts:
//!   capitals first); integers and reals are numbers (an integer past 2^53 rounded, as sql.js reads it), text is text,
//!   a blob is `<n bytes>`, NULL is empty. The page reads at most 100,000 rows; this reads them all.
//! - Arrow (`parseArrow`, apache-arrow 21): numbers are numbers, a 64-bit integer past 2^53 is its digits, booleans are
//!   `true`/`false`, dates and timestamps are milliseconds since 1970 (what apache-arrow gives), strings and
//!   dictionary strings are text. A column of another type (binary, decimal, list, struct, …) is refused here and the
//!   page reads the file. The page reads at most 100,000 rows; this reads them all.
//! - `.npy` (`parseNpy`): a 1-D array is one column named after the file, a 2-D array `col_0`, `col_1`, …; 64-bit
//!   integers are text (the page writes a BigInt's digits); an array of more dimensions is the one-row listing the page
//!   shows (name, dtype, shape, elements, bytes).

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use arrow::record_batch::RecordBatchReader;

use super::spreadsheet::Sink;
use super::table::Cell;

/// A row source's tables and the one read.
pub struct Outcome {
    pub table: String,
    pub tables: Vec<String>,
    pub empty: bool,
}

// ── SQLite ──────────────────────────────────────────────────────────────────

/// The tables of a SQLite database by name, with their rows and columns (`None` for a table that cannot be read, such
/// as a virtual table of a module this SQLite lacks).
pub fn sqlite_tables(path: &Path) -> Result<Vec<(String, Option<u64>, Option<u64>)>, String> {
    let connection = open_sqlite(path)?;
    Ok(list_tables(&connection)?
        .into_iter()
        .map(|name| {
            let quoted = name.replace('"', "\"\"");
            let rows = connection.query_row(&format!("SELECT COUNT(*) FROM \"{quoted}\""), [], |r| r.get::<_, i64>(0)).ok().map(|n| n as u64);
            let columns = connection.prepare(&format!("SELECT * FROM \"{quoted}\"")).ok().map(|s| s.column_count() as u64);
            (name, rows, columns)
        })
        .collect())
}

fn open_sqlite(path: &Path) -> Result<rusqlite::Connection, String> {
    rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| format!("The database could not be opened: {e}"))
}

fn list_tables(connection: &rusqlite::Connection) -> Result<Vec<String>, String> {
    let mut statement = connection.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map_err(|e| format!("The database could not be read: {e}"))?;
    let names = statement.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string());
    names
}

pub fn read_sqlite(path: &Path, table: Option<&str>, sink: &mut dyn Sink) -> Result<Outcome, String> {
    let connection = open_sqlite(path)?;
    let tables = list_tables(&connection)?;
    let Some(name) = table.filter(|t| tables.iter().any(|n| n == t)).map(str::to_string).or_else(|| tables.first().cloned()) else {
        return Ok(Outcome { table: String::new(), tables, empty: true });
    };
    let mut statement = connection
        .prepare(&format!("SELECT * FROM \"{}\"", name.replace('"', "\"\"")))
        .map_err(|e| format!("The table could not be read: {e}"))?;
    let headers: Vec<String> = statement.column_names().iter().map(|s| s.to_string()).collect();
    let width = headers.len();
    sink.header(headers)?;
    let mut rows = statement.query([]).map_err(|e| format!("The table could not be read: {e}"))?;
    let mut cells = Vec::with_capacity(width);
    while let Some(row) = rows.next().map_err(|e| format!("The table could not be read: {e}"))? {
        cells.clear();
        for i in 0..width {
            use rusqlite::types::ValueRef;
            cells.push(match row.get_ref(i).map_err(|e| e.to_string())? {
                ValueRef::Null => Cell::Empty,
                ValueRef::Integer(n) => Cell::Number(n as f64),
                ValueRef::Real(x) => Cell::Number(x),
                ValueRef::Text(t) => Cell::Text(String::from_utf8_lossy(t).into_owned()),
                ValueRef::Blob(b) => Cell::Text(format!("<{} bytes>", b.len())),
            });
        }
        sink.row(&cells)?;
    }
    Ok(Outcome { table: name, tables, empty: width == 0 })
}

// ── Arrow IPC ───────────────────────────────────────────────────────────────

/// An Arrow file's rows and columns (the batches are read to count them).
pub fn arrow_size(path: &Path) -> Result<(u64, u64), String> {
    let batches = arrow_batches(path)?;
    let columns = batches.schema().fields().len() as u64;
    let mut rows = 0;
    for batch in batches {
        rows += batch.map_err(|e| format!("The file could not be read as Arrow: {e}"))?.num_rows() as u64;
    }
    Ok((rows, columns))
}

fn arrow_batches(path: &Path) -> Result<Box<dyn arrow::record_batch::RecordBatchReader>, String> {
    let mut head = [0u8; 6];
    let read = File::open(path).and_then(|mut f| f.read(&mut head)).map_err(|e| format!("The file could not be opened: {e}"))?;
    let open = || File::open(path).map(BufReader::new).map_err(|e| format!("The file could not be opened: {e}"));
    let not_arrow = |e: arrow::error::ArrowError| format!("The file could not be read as Arrow: {e}");
    Ok(if read == 6 && &head == b"ARROW1" {
        Box::new(arrow::ipc::reader::FileReader::try_new(open()?, None).map_err(not_arrow)?)
    } else {
        Box::new(arrow::ipc::reader::StreamReader::try_new(open()?, None).map_err(not_arrow)?)
    })
}

pub fn read_arrow(path: &Path, sink: &mut dyn Sink) -> Result<Outcome, String> {
    let not_arrow = |e: arrow::error::ArrowError| format!("The file could not be read as Arrow: {e}");
    let batches = arrow_batches(path)?;
    let schema = batches.schema();
    for field in schema.fields() {
        if !arrow_supported(field.data_type()) {
            return Err(format!("The column \"{}\" is of a type ({}) the native reader leaves to the page.", field.name(), field.data_type()));
        }
    }
    sink.header(schema.fields().iter().map(|f| f.name().clone()).collect())?;
    let mut cells = Vec::with_capacity(schema.fields().len());
    for batch in batches {
        let batch = batch.map_err(not_arrow)?;
        for row in 0..batch.num_rows() {
            cells.clear();
            for column in batch.columns() {
                cells.push(arrow_cell(column.as_ref(), row)?);
            }
            sink.row(&cells)?;
        }
    }
    Ok(Outcome { table: String::new(), tables: Vec::new(), empty: schema.fields().is_empty() })
}

fn arrow_supported(kind: &arrow::datatypes::DataType) -> bool {
    use arrow::datatypes::DataType::*;
    match kind {
        Null | Boolean | Int8 | Int16 | Int32 | Int64 | UInt8 | UInt16 | UInt32 | UInt64 | Float16 | Float32 | Float64 | Utf8 | LargeUtf8 | Date32 | Date64 | Timestamp(..) | Time32(_) | Time64(_) => true,
        Dictionary(_, value) => matches!(value.as_ref(), Utf8 | LargeUtf8),
        _ => false,
    }
}

/// apache-arrow's `bigIntToNumber`: throws past 2^53.
fn safe_number(n: i128) -> Result<f64, String> {
    if n.abs() > 9_007_199_254_740_991 {
        return Err(format!("{n} is not safe to convert to a number."));
    }
    Ok(n as f64)
}

/// A 64-bit integer as the page's `coerceValue` gives a BigInt: a number when it is safe, else its digits.
fn big(n: i128) -> Cell {
    if n.abs() <= 9_007_199_254_740_991 {
        Cell::Number(n as f64)
    } else {
        Cell::Text(n.to_string())
    }
}

/// apache-arrow's `divideBigInts`: the quotient plus the remainder over the divisor.
fn divide(n: i64, by: i64) -> Result<f64, String> {
    Ok(safe_number((n / by) as i128)? + safe_number((n % by) as i128)? / by as f64)
}

fn arrow_cell(column: &dyn arrow::array::Array, row: usize) -> Result<Cell, String> {
    use arrow::array::*;
    use arrow::datatypes::*;
    if column.is_null(row) {
        return Ok(Cell::Empty);
    }
    let any = column.as_any();
    macro_rules! number {
        ($t:ty) => {
            Cell::Number(any.downcast_ref::<PrimitiveArray<$t>>().ok_or("arrow")?.value(row) as f64)
        };
    }
    Ok(match column.data_type() {
        DataType::Null => Cell::Empty,
        DataType::Boolean => Cell::Text(if column.as_boolean().value(row) { "true" } else { "false" }.into()),
        DataType::Int8 => number!(Int8Type),
        DataType::Int16 => number!(Int16Type),
        DataType::Int32 => number!(Int32Type),
        DataType::UInt8 => number!(UInt8Type),
        DataType::UInt16 => number!(UInt16Type),
        DataType::UInt32 => number!(UInt32Type),
        DataType::Float32 => number!(Float32Type),
        DataType::Float64 => number!(Float64Type),
        DataType::Float16 => Cell::Number(column.as_primitive::<Float16Type>().value(row).to_f64()),
        DataType::Int64 => big(column.as_primitive::<Int64Type>().value(row) as i128),
        DataType::UInt64 => big(column.as_primitive::<UInt64Type>().value(row) as i128),
        DataType::Utf8 => Cell::Text(column.as_string::<i32>().value(row).to_string()),
        DataType::LargeUtf8 => Cell::Text(column.as_string::<i64>().value(row).to_string()),
        // Days → milliseconds (`epochDaysToMs`), milliseconds as they are.
        DataType::Date32 => Cell::Number(column.as_primitive::<Date32Type>().value(row) as f64 * 86_400_000.0),
        DataType::Date64 => Cell::Number(safe_number(column.as_primitive::<Date64Type>().value(row) as i128)?),
        DataType::Timestamp(unit, _) => {
            let value = match unit {
                TimeUnit::Second => column.as_primitive::<TimestampSecondType>().value(row),
                TimeUnit::Millisecond => column.as_primitive::<TimestampMillisecondType>().value(row),
                TimeUnit::Microsecond => column.as_primitive::<TimestampMicrosecondType>().value(row),
                TimeUnit::Nanosecond => column.as_primitive::<TimestampNanosecondType>().value(row),
            };
            Cell::Number(match unit {
                TimeUnit::Second => 1000.0 * safe_number(value as i128)?,
                TimeUnit::Millisecond => safe_number(value as i128)?,
                TimeUnit::Microsecond => divide(value, 1000)?,
                TimeUnit::Nanosecond => divide(value, 1_000_000)?,
            })
        }
        // Times are the stored count of their unit (a 64-bit one a BigInt).
        DataType::Time32(TimeUnit::Second) => number!(Time32SecondType),
        DataType::Time32(_) => number!(Time32MillisecondType),
        DataType::Time64(TimeUnit::Microsecond) => big(column.as_primitive::<Time64MicrosecondType>().value(row) as i128),
        DataType::Time64(_) => big(column.as_primitive::<Time64NanosecondType>().value(row) as i128),
        DataType::Dictionary(_, _) => {
            let dictionary = column.as_any_dictionary();
            let key = dictionary.normalized_keys()[row];
            let values = dictionary.values();
            if values.is_null(key) {
                Cell::Empty
            } else {
                match values.data_type() {
                    DataType::LargeUtf8 => Cell::Text(values.as_string::<i64>().value(key).to_string()),
                    _ => Cell::Text(values.as_string::<i32>().value(key).to_string()),
                }
            }
        }
        other => return Err(format!("Arrow {other} is left to the page.")),
    })
}

// ── .npy ────────────────────────────────────────────────────────────────────

/// An `.npy` array's rows and columns as the page lays it out (one row for an array of more than two dimensions).
pub fn npy_size(path: &Path) -> Result<(u64, u64), String> {
    let mut file = BufReader::new(File::open(path).map_err(|e| format!("The file could not be opened: {e}"))?);
    let (_, shape, _) = npy_header(&mut file)?;
    Ok(match shape.len() {
        0 => (1, 1),
        1 => (shape[0] as u64, 1),
        2 => (shape[0] as u64, shape[1] as u64),
        _ => (1, 5),
    })
}

/// The header of an `.npy` (as `parseNpyArray` reads it): its dtype, shape and order, the reader left at the data.
fn npy_header(file: &mut impl Read) -> Result<(String, Vec<usize>, bool), String> {
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic).map_err(|_| "Not a valid .npy file (bad magic).".to_string())?;
    if &magic[..6] != b"\x93NUMPY" {
        return Err("Not a valid .npy file (bad magic).".into());
    }
    let header_length = if magic[6] == 1 {
        let mut b = [0u8; 2];
        file.read_exact(&mut b).map_err(|e| e.to_string())?;
        u16::from_le_bytes(b) as usize
    } else {
        let mut b = [0u8; 4];
        file.read_exact(&mut b).map_err(|e| e.to_string())?;
        u32::from_le_bytes(b) as usize
    };
    let mut header = vec![0u8; header_length];
    file.read_exact(&mut header).map_err(|e| e.to_string())?;
    // latin1
    let header: String = header.iter().map(|b| *b as char).collect();
    let field = |key: &str| -> Option<String> {
        let at = header.find(&format!("'{key}'"))?;
        let rest = header[at + key.len() + 2..].trim_start().strip_prefix(':')?.trim_start();
        Some(rest.to_string())
    };
    let descr = field("descr").and_then(|r| r.strip_prefix('\'').and_then(|r| r.split('\'').next()).map(str::to_string)).ok_or("Could not parse .npy header (missing descr/shape).")?;
    let shape: Vec<usize> = field("shape")
        .and_then(|r| r.strip_prefix('(').and_then(|r| r.split(')').next()).map(str::to_string))
        .ok_or("Could not parse .npy header (missing descr/shape).")?
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<usize>().map_err(|e| e.to_string()))
        .collect::<Result<_, _>>()?;
    let fortran = field("fortran_order").is_some_and(|r| r.starts_with("True"));
    Ok((descr, shape, fortran))
}

/// `name`: the file's name as the page gives it (a one-dimensional array's column is named after it, less `.npy`).
pub fn read_npy(path: &Path, name: &str, sink: &mut dyn Sink) -> Result<Outcome, String> {
    let mut file = BufReader::new(File::open(path).map_err(|e| format!("The file could not be opened: {e}"))?);
    let (descr, shape, fortran) = npy_header(&mut file)?;
    if fortran && shape.len() > 1 {
        return Err("Fortran-ordered multi-dimensional .npy arrays are not supported.".into());
    }
    let (order, code) = descr.split_at(1);
    let size = match code {
        "b1" | "i1" | "u1" => 1,
        "i2" | "u2" => 2,
        "i4" | "u4" | "f4" => 4,
        "i8" | "u8" | "f8" => 8,
        _ => return Err(format!("Unsupported .npy dtype: \"{descr}\".")),
    };
    let elements: usize = if shape.is_empty() { 1 } else { shape.iter().product() };
    let name = match name.to_lowercase().strip_suffix(".npy") {
        Some(_) => name[..name.len() - 4].to_string(),
        None => name.to_string(),
    };
    if shape.len() > 2 {
        // The listing row the page shows for an array it cannot lay out as a table.
        sink.header(["array_name", "dtype", "shape", "elements", "bytes"].iter().map(|s| s.to_string()).collect())?;
        let shape_text = format!("[{}]", shape.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(","));
        sink.row(&[Cell::Text(name), Cell::Text(descr.clone()), Cell::Text(shape_text), Cell::Number(elements as f64), Cell::Number((elements * size) as f64)])?;
        return Ok(Outcome { table: String::new(), tables: Vec::new(), empty: false });
    }
    let little = order != ">";
    let value = |b: &[u8]| -> Cell {
        let mut bytes = [0u8; 8];
        bytes[..size].copy_from_slice(b);
        if !little && size > 1 {
            bytes[..size].reverse();
        }
        match code {
            "b1" | "u1" => Cell::Number(bytes[0] as f64),
            "i1" => Cell::Number(bytes[0] as i8 as f64),
            "i2" => Cell::Number(i16::from_le_bytes([bytes[0], bytes[1]]) as f64),
            "u2" => Cell::Number(u16::from_le_bytes([bytes[0], bytes[1]]) as f64),
            "i4" => Cell::Number(i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64),
            "u4" => Cell::Number(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64),
            "f4" => Cell::Number(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64),
            "f8" => Cell::Number(f64::from_le_bytes(bytes)),
            // `toCell` writes a BigInt's digits.
            "i8" => Cell::Text(i64::from_le_bytes(bytes).to_string()),
            _ => Cell::Text(u64::from_le_bytes(bytes).to_string()),
        }
    };
    let columns = if shape.len() == 2 { shape[1] } else { 1 };
    let rows = if shape.len() == 2 { shape[0] } else { elements };
    sink.header(if shape.len() == 2 { (0..columns).map(|i| format!("col_{i}")).collect() } else { vec![name] })?;
    let mut buffer = vec![0u8; columns * size];
    let mut cells = Vec::with_capacity(columns);
    for _ in 0..rows {
        file.read_exact(&mut buffer).map_err(|_| "The .npy file ends before its data.".to_string())?;
        cells.clear();
        cells.extend(buffer.chunks_exact(size).map(value));
        sink.row(&cells)?;
    }
    Ok(Outcome { table: String::new(), tables: Vec::new(), empty: columns == 0 })
}
