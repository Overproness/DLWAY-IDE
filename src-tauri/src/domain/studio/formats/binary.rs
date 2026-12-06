//! What calamine does not give for the binary workbook formats.
//!
//! - `.xls`: a sheet's declared range (the BIFF `DIMENSIONS` record), which SheetJS uses as the sheet's range (a sheet
//!   whose cells start at C4 but declares B3:E7 has an empty first column and an empty first row). calamine reads the
//!   record and drops it, so it is read here from the workbook stream.
//! - `.xls` written by SheetJS (web apps' "export to Excel") pads its allocation table with end-of-chain marks where
//!   the format says "free"; the compound-file reader calamine uses refuses that, though Excel opens such files. The
//!   bytes are mended in memory before calamine reads them.
//! - `.xlsb`: Excel's compact cell records (`BrtShort…`, which leave out the column) are not read by calamine, which
//!   skips them without a word. A workbook that has them is refused natively (the page's parser reads it), rather than
//!   read with cells missing.

use std::io::{Cursor, Read};

/// `.xls` bytes with an allocation table calamine accepts.
pub fn mended_xls(mut bytes: Vec<u8>) -> Vec<u8> {
    const END_OF_CHAIN: u32 = 0xFFFF_FFFE;
    const FREE: u32 = 0xFFFF_FFFF;
    let u16_at = |b: &[u8], at: usize| b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]]));
    let u32_at = |b: &[u8], at: usize| b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]));
    let Some(shift) = u16_at(&bytes, 0x1E) else { return bytes };
    if !(7..=16).contains(&shift) {
        return bytes;
    }
    let size = 1usize << shift;
    let sectors = bytes.len().saturating_sub(size).div_ceil(size);
    let fat_count = u32_at(&bytes, 0x2C).unwrap_or(0) as usize;
    // The allocation table's own sectors: 109 named in the header, the rest in a chain of DIFAT sectors.
    let mut fat_sectors: Vec<u32> = (0..fat_count.min(109)).filter_map(|i| u32_at(&bytes, 0x4C + 4 * i)).collect();
    let mut difat = u32_at(&bytes, 0x44).unwrap_or(FREE);
    let per_sector = size / 4;
    let mut guard = 0;
    while fat_sectors.len() < fat_count && difat < 0xFFFF_FFFA && guard < 1_000_000 {
        let start = (difat as usize + 1) * size;
        for i in 0..per_sector - 1 {
            if fat_sectors.len() < fat_count {
                if let Some(id) = u32_at(&bytes, start + 4 * i) {
                    fat_sectors.push(id);
                }
            }
        }
        difat = u32_at(&bytes, start + 4 * (per_sector - 1)).unwrap_or(FREE);
        guard += 1;
    }
    for (k, sector) in fat_sectors.iter().enumerate() {
        let start = (*sector as usize + 1) * size;
        for j in 0..per_sector {
            let index = k * per_sector + j;
            let at = start + 4 * j;
            if index >= sectors && u32_at(&bytes, at) == Some(END_OF_CHAIN) {
                bytes[at..at + 4].copy_from_slice(&FREE.to_le_bytes());
            }
        }
    }
    bytes
}

/// A sheet of an `.xls`: its name and its declared range (zero-based, inclusive: top, left, bottom, right), `None`
/// when the sheet declares none (SheetJS then gives an empty table).
#[derive(Clone, Debug, PartialEq)]
pub struct XlsSheet {
    pub name: String,
    pub range: Option<(u32, u32, u32, u32)>,
}

/// The declared range of each sheet of an `.xls`, in the workbook's order.
pub fn xls_sheets(bytes: &[u8]) -> Result<Vec<XlsSheet>, String> {
    let mut file = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|e| format!("The workbook could not be read: {e}"))?;
    let mut stream = Vec::new();
    let name = if file.exists("/Workbook") { "/Workbook" } else { "/Book" };
    file.open_stream(name).and_then(|mut s| s.read_to_end(&mut stream)).map_err(|e| format!("The workbook could not be read: {e}"))?;
    let records = |from: usize| {
        let stream = &stream;
        let mut at = from;
        std::iter::from_fn(move || {
            let head = stream.get(at..at + 4)?;
            let kind = u16::from_le_bytes([head[0], head[1]]);
            let length = u16::from_le_bytes([head[2], head[3]]) as usize;
            let data = stream.get(at + 4..at + 4 + length)?;
            at += 4 + length;
            Some((kind, data))
        })
    };
    let mut biff8 = true;
    let mut sheets = Vec::new();
    for (kind, data) in records(0) {
        match kind {
            // BOF of the workbook globals: the BIFF version.
            0x0809 if data.len() >= 2 => biff8 = u16::from_le_bytes([data[0], data[1]]) >= 0x0600,
            // BOUNDSHEET: where the sheet starts and its name.
            0x0085 if data.len() >= 8 => {
                let position = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
                let count = data[6] as usize;
                let name = if biff8 {
                    let wide = data.get(7).map(|f| f & 1 == 1).unwrap_or(false);
                    let chars = &data[8.min(data.len())..];
                    if wide {
                        String::from_utf16_lossy(&chars.chunks_exact(2).take(count).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())
                    } else {
                        chars.iter().take(count).map(|b| *b as char).collect()
                    }
                } else {
                    data[7.min(data.len())..].iter().take(count).map(|b| *b as char).collect()
                };
                sheets.push((name, position));
            }
            0x000A => break,
            _ => {}
        }
    }
    Ok(sheets
        .into_iter()
        .map(|(name, position)| {
            let mut depth = 0;
            let mut range = None;
            for (kind, data) in records(position) {
                match kind {
                    0x0809 => depth += 1,
                    0x000A => {
                        depth -= 1;
                        if depth <= 0 {
                            break;
                        }
                    }
                    0x0200 if depth == 1 => {
                        let (r1, r2, c1, c2) = if biff8 && data.len() >= 12 {
                            (
                                u32::from_le_bytes([data[0], data[1], data[2], data[3]]),
                                u32::from_le_bytes([data[4], data[5], data[6], data[7]]),
                                u16::from_le_bytes([data[8], data[9]]) as u32,
                                u16::from_le_bytes([data[10], data[11]]) as u32,
                            )
                        } else if data.len() >= 8 {
                            (
                                u16::from_le_bytes([data[0], data[1]]) as u32,
                                u16::from_le_bytes([data[2], data[3]]) as u32,
                                u16::from_le_bytes([data[4], data[5]]) as u32,
                                u16::from_le_bytes([data[6], data[7]]) as u32,
                            )
                        } else {
                            continue;
                        };
                        // The record's last row and column are one past the end; SheetJS keeps the range only when
                        // both are past the first.
                        range = (r2 > 0 && c2 > 0 && r1 < r2 && c1 < c2).then(|| (r1, c1, r2 - 1, c2 - 1));
                    }
                    _ => {}
                }
            }
            XlsSheet { name, range }
        })
        .collect())
}

/// Whether an `.xlsb` has compact cell records in any sheet.
pub fn xlsb_has_short_cells(path: &std::path::Path) -> Result<bool, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("The workbook could not be opened: {e}"))?;
    let names: Vec<String> = archive.file_names().filter(|n| n.starts_with("xl/worksheets/") && n.ends_with(".bin")).map(str::to_string).collect();
    for name in names {
        let mut part = archive.by_name(&name).map_err(|e| e.to_string())?;
        let mut reader = std::io::BufReader::new(&mut part);
        loop {
            let Some(kind) = varint(&mut reader, 2) else { break };
            let Some(length) = varint(&mut reader, 4) else { break };
            // BrtShortBlank … BrtShortIsst.
            if (0x0C..=0x12).contains(&kind) {
                return Ok(true);
            }
            if std::io::copy(&mut (&mut reader).take(length as u64), &mut std::io::sink()).map_err(|e| e.to_string())? < length as u64 {
                break;
            }
        }
    }
    Ok(false)
}

/// A record's type (at most 2 bytes) or length (at most 4), 7 bits a byte, low first.
fn varint(reader: &mut impl Read, most: usize) -> Option<u32> {
    let mut value = 0u32;
    for i in 0..most {
        let mut byte = [0u8];
        reader.read_exact(&mut byte).ok()?;
        value |= ((byte[0] & 0x7F) as u32) << (7 * i);
        if byte[0] & 0x80 == 0 {
            return Some(value);
        }
    }
    Some(value)
}
