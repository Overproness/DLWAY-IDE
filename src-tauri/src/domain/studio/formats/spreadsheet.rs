//! Workbooks (`.xlsx .xlsm .xlsb .xls .ods`) read with `calamine` into the table the web parser gives
//! (`parseXlsx` in `lib/dataHub/parse/xlsx.ts`, SheetJS 0.20.3):
//!
//! - the sheet asked for, else the first;
//! - the sheet's range is its declared dimension (`<dimension ref="A1:D9">`), else the cells' extent; the range's first
//!   row is the header (each cell's text, trimmed; empty → `column`), every later row is a row, blank rows included;
//! - numbers stay numbers, booleans are `true`/`false`, errors are empty, dates are the ISO text SheetJS gives
//!   ([`super::js`]).
//!
//! `.xlsx` and `.xlsb` are streamed cell by cell, so a large workbook is never held in memory; `.xls` (at most 65,536
//! rows) and `.ods` are read a sheet at a time.

use std::fs::File;
use std::io::{BufReader, Cursor, Read};
use std::path::Path;

use calamine::{open_workbook, Data, Ods, Reader, SheetType, SheetVisible, Xls, Xlsb, Xlsx, XlsxError};

use super::binary;
use super::js::{format_is_date, implicit_format, iso_duration_days, numdate, number_to_string, parse_date, parse_date_code, Dates};
use super::table::Cell;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Xlsx,
    Xlsb,
    Xls,
    Ods,
}

/// What the file is, from its content (a workbook is often named for the program that made it, not its format).
pub fn detect(path: &Path) -> Result<Kind, String> {
    let mut head = [0u8; 8];
    let mut file = File::open(path).map_err(|e| format!("The file could not be opened: {e}"))?;
    let read = file.read(&mut head).map_err(|e| e.to_string())?;
    if read == 8 && head == [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1] {
        return Ok(Kind::Xls);
    }
    if read >= 4 && head[..4] == *b"PK\x03\x04" {
        let mut archive = zip::ZipArchive::new(File::open(path).map_err(|e| e.to_string())?).map_err(|e| format!("The workbook could not be opened: {e}"))?;
        if archive.by_name("xl/workbook.bin").is_ok() {
            return Ok(Kind::Xlsb);
        }
        if archive.by_name("xl/workbook.xml").is_ok() {
            return Ok(Kind::Xlsx);
        }
        if archive.by_name("content.xml").is_ok() {
            return Ok(Kind::Ods);
        }
    }
    Err("This file is not an Excel or OpenDocument workbook.".into())
}

/// A sheet of a workbook, for a sheet picker.
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetInfo {
    pub name: String,
    pub visible: bool,
    /// `false` for chart, dialog and macro sheets (they have no table).
    pub worksheet: bool,
    /// From the sheet's declared dimension, header row included; `None` where the format does not declare one.
    pub rows: Option<u64>,
    pub columns: Option<u64>,
}

fn open_error(e: impl std::fmt::Display) -> String {
    format!("The workbook could not be read: {e}")
}

/// The workbook's sheets, in order.
pub fn sheets(path: &Path) -> Result<Vec<SheetInfo>, String> {
    let kind = detect(path)?;
    let describe = |meta: &[calamine::Sheet]| -> Vec<SheetInfo> {
        meta.iter()
            .map(|s| SheetInfo { name: s.name.clone(), visible: s.visible == SheetVisible::Visible, worksheet: s.typ == SheetType::WorkSheet, rows: None, columns: None })
            .collect()
    };
    let size = |d: calamine::Dimensions| -> (Option<u64>, Option<u64>) {
        if d.start == d.end {
            (None, None)
        } else {
            (Some((d.end.0 - d.start.0 + 1) as u64), Some((d.end.1 - d.start.1 + 1) as u64))
        }
    };
    match kind {
        Kind::Xlsx => {
            let mut workbook: Xlsx<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            let mut list = describe(workbook.sheets_metadata());
            for sheet in list.iter_mut().filter(|s| s.worksheet) {
                if let Ok(reader) = workbook.worksheet_cells_reader(&sheet.name) {
                    (sheet.rows, sheet.columns) = size(reader.dimensions());
                }
            }
            Ok(list)
        }
        Kind::Xlsb => {
            let mut workbook: Xlsb<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            let mut list = describe(workbook.sheets_metadata());
            for sheet in list.iter_mut().filter(|s| s.worksheet) {
                if let Ok(reader) = workbook.worksheet_cells_reader(&sheet.name) {
                    (sheet.rows, sheet.columns) = size(reader.dimensions());
                }
            }
            Ok(list)
        }
        Kind::Xls => {
            let bytes = xls_bytes(path)?;
            let workbook = Xls::new(Cursor::new(bytes.as_slice())).map_err(open_error)?;
            let mut list = describe(workbook.sheets_metadata());
            let declared = binary::xls_sheets(&bytes).unwrap_or_default();
            for (i, sheet) in list.iter_mut().enumerate() {
                if let Some((top, left, bottom, right)) = xls_range(&declared, &sheet.name, i).flatten() {
                    (sheet.rows, sheet.columns) = (Some((bottom - top + 1) as u64), Some((right - left + 1) as u64));
                }
            }
            Ok(list)
        }
        Kind::Ods => {
            let workbook: Ods<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            Ok(describe(workbook.sheets_metadata()))
        }
    }
}

/// Where the rows of a sheet go.
pub trait Sink {
    /// Once, before any row: the web parser's headers.
    fn header(&mut self, headers: Vec<String>) -> Result<(), String>;
    /// Each data row, as wide as the headers.
    fn row(&mut self, cells: &[Cell]) -> Result<(), String>;
}

/// What was read.
#[derive(Clone, Debug)]
pub struct Outcome {
    pub kind: Kind,
    pub sheet: String,
    pub sheet_names: Vec<String>,
    /// The sheet had no cells (the web parser gives no headers and no rows).
    pub empty: bool,
}

/// Reads one sheet (the one named, else the first) into `sink`.
pub fn read(path: &Path, sheet: Option<&str>, dates: &Dates, sink: &mut dyn Sink) -> Result<Outcome, String> {
    let kind = detect(path)?;
    let choose = |names: &[String]| -> Result<String, String> {
        match sheet {
            Some(wanted) if names.iter().any(|n| n == wanted) => Ok(wanted.to_string()),
            _ => names.first().cloned().ok_or_else(|| "The workbook has no sheets.".to_string()),
        }
    };
    let (sheet, sheet_names, empty) = match kind {
        Kind::Xlsx => {
            let mut workbook: Xlsx<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            let names = workbook.sheet_names();
            let name = choose(&names)?;
            let empty = match stream_xlsx(&mut workbook, &name, dates, sink) {
                Err(Streamed::OutOfOrder) => {
                    // Cells not in row order (a few writers do this): read the sheet whole instead.
                    let one_four = workbook.has_1904_epoch();
                    let range = workbook.worksheet_range(&name).map_err(open_error)?;
                    from_range(&range, None, sink, |d| cell(kind, d, one_four, dates))?
                }
                Err(Streamed::Failed(e)) => return Err(e),
                Ok(empty) => empty,
            };
            (name, names, empty)
        }
        Kind::Xlsb => {
            if binary::xlsb_has_short_cells(path)? {
                return Err(SHORT_CELLS.into());
            }
            let mut workbook: Xlsb<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            let names = workbook.sheet_names();
            let name = choose(&names)?;
            let one_four = workbook.has_1904_epoch();
            let empty = match stream_xlsb(&mut workbook, &name, one_four, dates, sink) {
                Err(Streamed::OutOfOrder) => {
                    let range = workbook.worksheet_range(&name).map_err(open_error)?;
                    from_range(&range, None, sink, |d| cell(kind, d, one_four, dates))?
                }
                Err(Streamed::Failed(e)) => return Err(e),
                Ok(empty) => empty,
            };
            (name, names, empty)
        }
        Kind::Xls => {
            let bytes = xls_bytes(path)?;
            let mut workbook = Xls::new(Cursor::new(bytes.as_slice())).map_err(open_error)?;
            let names = workbook.sheet_names();
            let name = choose(&names)?;
            let index = names.iter().position(|n| *n == name).unwrap_or(0);
            let one_four = workbook.has_1904_epoch();
            let range = workbook.worksheet_range(&name).map_err(open_error)?;
            let declared = binary::xls_sheets(&bytes)?;
            // SheetJS reads an .xls sheet within its declared range; a sheet that declares none is an empty table.
            let empty = match xls_range(&declared, &name, index) {
                Some(Some((top, left, bottom, right))) => from_range(&range, Some(Area { top, left, bottom, right }), sink, |d| cell(kind, d, one_four, dates))?,
                Some(None) => true,
                None => from_range(&range, None, sink, |d| cell(kind, d, one_four, dates))?,
            };
            (name, names, empty)
        }
        Kind::Ods => {
            let mut workbook: Ods<BufReader<File>> = open_workbook(path).map_err(open_error)?;
            let names = workbook.sheet_names();
            let name = choose(&names)?;
            let range = workbook.worksheet_range(&name).map_err(open_error)?;
            let empty = from_range(&range, None, sink, |d| cell(kind, d, false, dates))?;
            (name, names, empty)
        }
    };
    Ok(Outcome { kind, sheet, sheet_names, empty })
}

const SHORT_CELLS: &str = "This .xlsb workbook stores its cells in a compact form the native reader does not read yet; the page's reader reads it.";

/// An `.xls` file's bytes, mended where SheetJS wrote them loosely ([`binary::mended_xls`]).
fn xls_bytes(path: &Path) -> Result<Vec<u8>, String> {
    Ok(binary::mended_xls(std::fs::read(path).map_err(|e| format!("The file could not be opened: {e}"))?))
}

/// The declared range of an `.xls` sheet, found by name, else by position; `None` when the sheet is not found.
fn xls_range(declared: &[binary::XlsSheet], name: &str, index: usize) -> Option<Option<(u32, u32, u32, u32)>> {
    declared.iter().find(|s| s.name == name).or_else(|| declared.get(index)).map(|s| s.range)
}

/// A cell as the web parser gives it. `date_format`: for `.xlsx`, whether SheetJS reads the cell's number format as a
/// date (other formats: whether calamine does).
fn cell_with(kind: Kind, value: Data, date_format: Option<bool>, one_four: bool, dates: &Dates) -> Cell {
    let offset = if one_four { 1462.0 } else { 0.0 };
    let serial = |v: f64, date: bool| -> Cell {
        if !date {
            return Cell::Number(v);
        }
        match kind {
            Kind::Xlsx | Kind::Ods => match numdate(v + offset) {
                Some(face) => dates.iso(face).map(Cell::Text).unwrap_or(Cell::Number(v + offset)),
                None => Cell::Number(v + offset),
            },
            Kind::Xls | Kind::Xlsb => parse_date_code(v + offset).and_then(|face| dates.iso(face)).map(Cell::Text).unwrap_or(Cell::Number(v)),
        }
    };
    match value {
        Data::Empty | Data::Error(_) => Cell::Empty,
        Data::String(s) => Cell::Text(s),
        Data::Bool(b) => Cell::Text(if b { "true" } else { "false" }.into()),
        Data::Int(i) => serial(i as f64, date_format.unwrap_or(false)),
        Data::Float(f) => serial(f, date_format.unwrap_or(false)),
        Data::DateTime(d) => serial(d.as_f64(), date_format.unwrap_or(true)),
        Data::DateTimeIso(text) => parse_date(&text, one_four).and_then(|face| dates.iso(face)).map(Cell::Text).unwrap_or(Cell::Text(text)),
        Data::DurationIso(text) => iso_duration_days(&text).and_then(numdate).and_then(|face| dates.iso(face)).map(Cell::Text).unwrap_or(Cell::Text(text)),
    }
}

fn cell(kind: Kind, value: &Data, one_four: bool, dates: &Dates) -> Cell {
    cell_with(kind, value.clone(), None, one_four, dates)
}

/// `String(h ?? "").trim() || "column"`.
fn header_text(cell: &Cell) -> String {
    let text = match cell {
        Cell::Empty => String::new(),
        Cell::Number(n) => number_to_string(*n),
        Cell::Text(t) => t.clone(),
    };
    // JavaScript's trim: Unicode white space and line ends, and the byte-order mark (not U+0085).
    let trimmed = text.trim_matches(|c: char| c == '\u{FEFF}' || (c.is_whitespace() && c != '\u{0085}'));
    if trimmed.is_empty() {
        "column".into()
    } else {
        trimmed.into()
    }
}

/// The part of the sheet that becomes the table, inclusive, zero-based.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    top: u32,
    left: u32,
    bottom: u32,
    right: u32,
}

/// Cells in row order become the header and the rows; blank rows inside the area are rows.
struct Assembler<'s> {
    area: Area,
    row: u32,
    cells: Vec<Cell>,
    sink: &'s mut dyn Sink,
}

enum Streamed {
    OutOfOrder,
    Failed(String),
}

impl From<String> for Streamed {
    fn from(e: String) -> Self {
        Streamed::Failed(e)
    }
}

impl<'s> Assembler<'s> {
    fn new(area: Area, sink: &'s mut dyn Sink) -> Self {
        let width = (area.right - area.left + 1) as usize;
        Assembler { area, row: area.top, cells: vec![Cell::Empty; width], sink }
    }

    /// `false` once the area is behind.
    fn put(&mut self, row: u32, column: u32, cell: Cell) -> Result<bool, Streamed> {
        if row > self.area.bottom {
            return Ok(false);
        }
        if row < self.area.top || column < self.area.left || column > self.area.right {
            return Ok(true);
        }
        if row < self.row {
            return Err(Streamed::OutOfOrder);
        }
        while row > self.row {
            self.emit()?;
        }
        self.cells[(column - self.area.left) as usize] = cell;
        Ok(true)
    }

    fn emit(&mut self) -> Result<(), String> {
        if self.row == self.area.top {
            self.sink.header(self.cells.iter().map(header_text).collect())?;
        } else {
            self.sink.row(&self.cells)?;
        }
        for c in self.cells.iter_mut() {
            *c = Cell::Empty;
        }
        self.row += 1;
        Ok(())
    }

    fn finish(mut self) -> Result<(), String> {
        while self.row <= self.area.bottom {
            self.emit()?;
        }
        Ok(())
    }
}

/// SheetJS keeps a declared dimension only when it names a range (`A1:D9`); a single cell (`A1`, what most writers
/// declare for an empty sheet) or none at all means the extent of the cells.
fn declared(d: calamine::Dimensions) -> Option<Area> {
    (d.start != d.end && d.start.0 <= d.end.0 && d.start.1 <= d.end.1).then_some(Area { top: d.start.0, left: d.start.1, bottom: d.end.0, right: d.end.1 })
}

fn grow(area: &mut Option<Area>, row: u32, column: u32) {
    match area {
        None => *area = Some(Area { top: row, left: column, bottom: row, right: column }),
        Some(a) => {
            a.top = a.top.min(row);
            a.left = a.left.min(column);
            a.bottom = a.bottom.max(row);
            a.right = a.right.max(column);
        }
    }
}

/// Whether SheetJS reads each of the workbook's cell formats (by style id) as a date.
fn date_styles(styles: &[calamine::Style]) -> Vec<bool> {
    styles
        .iter()
        .map(|style| match &style.number_format {
            None => false,
            Some(format) => {
                let id = format.format_id.unwrap_or(0);
                // calamine names "General" for a built-in id it has no text for; SheetJS has one for more ids.
                let code = if format.format_code == "General" && id != 0 { implicit_format(id).unwrap_or("General") } else { &format.format_code };
                format_is_date(code)
            }
        })
        .collect()
}

fn stream_xlsx(workbook: &mut Xlsx<BufReader<File>>, name: &str, dates: &Dates, sink: &mut dyn Sink) -> Result<bool, Streamed> {
    let one_four = workbook.has_1904_epoch();
    let area = {
        let mut reader = match workbook.worksheet_cells_reader(name) {
            Ok(reader) => reader,
            // A chart sheet: SheetJS gives an empty table.
            Err(XlsxError::NotAWorksheet(_)) => return Ok(true),
            Err(e) => return Err(Streamed::Failed(open_error(e))),
        };
        match declared(reader.dimensions()) {
            Some(area) => Some(area),
            None => {
                let mut extent = None;
                while let Some(c) = reader.next_cell().map_err(|e| Streamed::Failed(open_error(e)))? {
                    if !matches!(c.get_value(), calamine::DataRef::Empty) {
                        let (r, col) = c.get_position();
                        grow(&mut extent, r, col);
                    }
                }
                extent
            }
        }
    };
    let Some(area) = area else { return Ok(true) };
    let mut reader = workbook.worksheet_cells_reader(name).map_err(|e| Streamed::Failed(open_error(e)))?;
    let is_date = date_styles(reader.styles());
    let mut assembler = Assembler::new(area, sink);
    while let Some((c, style)) = reader.next_cell_with_style_id().map_err(|e| Streamed::Failed(open_error(e)))? {
        let (row, column) = c.get_position();
        let date = is_date.get(style).copied().unwrap_or(false);
        let value = cell_with(Kind::Xlsx, Data::from(c.get_value().clone()), Some(date), one_four, dates);
        if !assembler.put(row, column, value)? {
            break;
        }
    }
    assembler.finish()?;
    Ok(false)
}

fn stream_xlsb(workbook: &mut Xlsb<BufReader<File>>, name: &str, one_four: bool, dates: &Dates, sink: &mut dyn Sink) -> Result<bool, Streamed> {
    let area = {
        let mut reader = workbook.worksheet_cells_reader(name).map_err(|e| Streamed::Failed(open_error(e)))?;
        match declared(reader.dimensions()) {
            Some(area) => Some(area),
            None => {
                let mut extent = None;
                while let Some(c) = reader.next_cell().map_err(|e| Streamed::Failed(open_error(e)))? {
                    if !matches!(c.get_value(), calamine::DataRef::Empty) {
                        let (r, col) = c.get_position();
                        grow(&mut extent, r, col);
                    }
                }
                extent
            }
        }
    };
    let Some(area) = area else { return Ok(true) };
    let mut reader = workbook.worksheet_cells_reader(name).map_err(|e| Streamed::Failed(open_error(e)))?;
    let mut assembler = Assembler::new(area, sink);
    while let Some(c) = reader.next_cell().map_err(|e| Streamed::Failed(open_error(e)))? {
        let (row, column) = c.get_position();
        let value = cell_with(Kind::Xlsb, Data::from(c.get_value().clone()), None, one_four, dates);
        if !assembler.put(row, column, value)? {
            break;
        }
    }
    assembler.finish()?;
    Ok(false)
}

/// A sheet read whole, within `area`, else within the extent of its cells. Returns whether it was empty.
fn from_range(range: &calamine::Range<Data>, area: Option<Area>, sink: &mut dyn Sink, convert: impl Fn(&Data) -> Cell) -> Result<bool, String> {
    let area = match area {
        Some(area) => area,
        None => {
            let Some(start) = range.start() else { return Ok(true) };
            let mut extent = None;
            for (r, c, value) in range.used_cells() {
                if !matches!(value, Data::Empty) {
                    grow(&mut extent, start.0 + r as u32, start.1 + c as u32);
                }
            }
            let Some(area) = extent else { return Ok(true) };
            area
        }
    };
    let mut assembler = Assembler::new(area, sink);
    for row in area.top..=area.bottom {
        for column in area.left..=area.right {
            if let Some(value) = range.get_value((row, column)) {
                if !matches!(value, Data::Empty) {
                    assembler.put(row, column, convert(value)).map_err(|e| match e {
                        Streamed::Failed(e) => e,
                        Streamed::OutOfOrder => "The sheet could not be read in order.".into(),
                    })?;
                }
            }
        }
    }
    assembler.finish()?;
    Ok(false)
}
