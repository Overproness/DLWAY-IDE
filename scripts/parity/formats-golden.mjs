#!/usr/bin/env node
// Golden tables of the web's parsers for the formats read natively (docs/mvs/decisions.md D-25). The fixture
// files in src-tauri/tests/fixtures/formats/ are read by the vendored parsers (lib/dataHub/parse/xlsx.ts with SheetJS
// 0.20.3; sqlite.ts with sql.js; arrow.ts with apache-arrow; npy.ts), loaded with the same resolver as the build, typed
// as `readableTable` types a parsed table (all numbers → DOUBLE, else VARCHAR, empty → null, a number in a text column
// → String(n)), and written to src-tauri/tests/fixtures/formats_golden.json.
// The Rust test (`golden` in src-tauri/src/domain/studio/formats/mod.rs) converts the same files natively and compares
// the Parquet table with these, cell for cell.
//
// Dates depend on the time zone (SheetJS writes a date as the computer's local time, in UTC); the golden pins
// Asia/Karachi, a zone whose 1899 offset (local mean time, +4:28:12) differs from today's, and the Rust test asks for
// the same zone.
//
//   node scripts/parity/formats-golden.mjs              read the fixtures, write the golden file
//   node scripts/parity/formats-golden.mjs --fixtures   (re)make the fixture files first
//   node scripts/parity/formats-golden.mjs --check      fail when the golden file differs (the web parser changed)
process.env.TZ = 'Asia/Karachi';

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { studioDefines, studioResolver } from '../vite-studio.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const VENDOR = join(ROOT, 'src', 'studio', 'vendor');
const FIXTURES = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'formats');
const OUT = join(ROOT, 'src-tauri', 'tests', 'fixtures', 'formats_golden.json');
const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { zipSync, unzipSync, strToU8 } = require('fflate');

// ── Fixture workbooks ────────────────────────────────────────────────────────

/** One sheet with every kind of cell, written by SheetJS in each format. */
function typesWorkbook() {
    const ws = {};
    const s = (v) => ({ t: 's', v });
    const n = (v, z) => (z ? { t: 'n', v, z } : { t: 'n', v });
    const b = (v) => ({ t: 'b', v });
    const e = (v) => ({ t: 'e', v });
    const header = [s('id'), s('  name '), null, s('amount'), s('when'), s('flag'), s('id'), n(2024), s('mixed'), s('note'), s('Note'), s('time'), s('pct')];
    const rows = [
        [n(1), s('a, b'), null, n(1.5), n(45306.4375, 'yyyy-mm-dd hh:mm'), b(true), n(10), s('x'), n(3), null, s('alpha'), n(1.5, '[h]:mm:ss'), n(0.25, '0.00%')],
        [n(2), s('quote "x"'), null, n(-0), n(0.395833333333333, 'h:mm'), b(false), null, n(3), s('three'), s(''), s('beta'), n(0.5, 'h:mm:ss'), n(1, '0%')],
        [n(3), s('line1\nline2'), s('stray'), n(0.1 + 0.2), n(45306, 'm/d/yy'), e(0x2a), n(12.5), n(1e21), n(0.1 + 0.2), null, null, null, n(-0.125, '0.00%')],
        [n(4), s('ünï©ødé 日本'), null, n(1e21), n(60.5, 'm/d/yy'), e(0x00), null, n(0.1 + 0.2), n(-7), null, s('gamma'), n(2, '[h]:mm:ss'), null],
        null,
        [n(6), s('  padded  '), null, n(1e-7), n(1.25, 'yyyy-mm-dd hh:mm:ss'), e(0x07), n(14), s(''), s('6'), null, s('delta'), null, n(0.5, '0.00%')],
        [n(7), s(''), null, null, n(45306.123456789, 'yyyy-mm-dd hh:mm:ss.000'), b(true), null, null, null, null, null, null, null],
        [n(8), s('=not a formula'), null, n(123456789.123), n(3e6, 'yyyy-mm-dd'), null, n(16), s('8'), n(8), null, s('eta'), null, null],
        [n(9), s('tab\there'), null, n(-2.5e-10), n(2958465.5, 'yyyy-mm-dd'), b(false), null, null, n(1e-7), null, null, null, null],
        [n(10), s('last'), null, n(42), n(-1, 'yyyy-mm-dd'), null, n(20), null, s(' spaced '), null, s('theta'), n(0.999999, 'h:mm:ss'), null],
    ];
    [header, ...rows].forEach((row, r) => {
        if (!row) return;
        row.forEach((cell, c) => {
            if (cell) ws[XLSX.utils.encode_cell({ r, c })] = cell;
        });
    });
    // Two blank rows past the last cell, inside the declared range.
    ws['!ref'] = 'A1:M14';

    const second = {};
    second.C4 = s('first');
    second.D4 = s('second');
    second.E4 = s('third');
    second.C5 = n(1);
    second.E5 = s('one');
    second.D7 = n(2.5);
    second['!ref'] = 'B3:E7';

    const hidden = { A1: s('secret'), A2: n(1), '!ref': 'A1:A2' };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Types');
    XLSX.utils.book_append_sheet(wb, second, 'Second');
    XLSX.utils.book_append_sheet(wb, hidden, 'Hidden');
    wb.Workbook = { Sheets: [{ name: 'Types' }, { name: 'Second' }, { name: 'Hidden', Hidden: 1 }] };
    return wb;
}

function date1904Workbook() {
    const ws = {
        A1: { t: 's', v: 'when' },
        B1: { t: 's', v: 'n' },
        A2: { t: 'n', v: 43843.5, z: 'yyyy-mm-dd hh:mm' },
        B2: { t: 'n', v: 1 },
        A3: { t: 'n', v: 0.25, z: 'h:mm' },
        B3: { t: 'n', v: 2 },
        '!ref': 'A1:B3',
    };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Dates');
    wb.Workbook = { WBProps: { date1904: true } };
    return wb;
}

const xml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A workbook as Excel writes one (shared strings with rich text, styles with built-in and custom number formats,
 *  inline and formula strings, styled empty cells, a missing row, cells past the dimension), written part by part. */
function excelLike({ date1904 = false } = {}) {
    const strings = [
        '<si><t>name</t></si>',
        '<si><r><t xml:space="preserve">Rich </t></r><r><rPr><b/></rPr><t>header</t></r></si>',
        '<si><t xml:space="preserve">  spaced  </t></si>',
        '<si><t>carriage_x000D_return</t></si>',
        '<si><t/></si>',
        '<si><t>plain</t></si>',
        '<si><t>&lt;tag&gt; &amp; "quotes"</t></si>',
    ];
    const styles = xml(`<styleSheet xmlns="${MAIN}">
<numFmts count="4"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="0.00%"/><numFmt numFmtId="166" formatCode="[$-409]h:mm\\ AM/PM;@"/><numFmt numFmtId="167" formatCode="&quot;Total: &quot;0"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="11">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="46" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="27" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`);
    const sheet1 = xml(`<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><dimension ref="A1:H9"/><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1"><v>7</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="str"><f>"when"</f><v>when</v></c><c r="G1" t="inlineStr"><is><t>inline</t></is></c><c r="H1" t="s"><v>0</v></c></row>
<row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2"><v>1</v></c><c r="C2" s="1"><v>45306</v></c><c r="D2" s="2"><v>45306.5</v></c><c r="E2" s="3"><v>0.125</v></c><c r="F2" s="4"><v>0.75</v></c><c r="G2" s="5"><v>45306.25</v></c><c r="H2" s="6"><v>1.25</v></c></row>
<row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3" t="b"><v>1</v></c><c r="C3" s="7"><v>99</v></c><c r="D3" s="8"><v>45306</v></c><c r="E3" s="9"><v>3.14159</v></c><c r="F3" s="10"><v>12</v></c><c r="G3" t="e"><v>#N/A</v></c><c r="H3" t="str"><f>A3&amp;"!"</f><v>x!</v></c></row>
<row r="4"><c r="A4" t="s"><v>6</v></c><c r="B4"><f>B2*2</f><v>2</v></c><c r="C4" s="1"/><c r="D4" t="d"><v>2024-02-03T04:05:06</v></c><c r="E4" t="inlineStr"><is><r><t>in</t></r><r><t>line</t></r></is></c><c r="F4" t="b"><v>0</v></c><c r="G4" t="e"><v>#DIV/0!</v></c><c r="H4"><v>1E+21</v></c></row>
<row r="6"><c r="A6" t="s"><v>2</v></c><c r="B6"><v>-0.000001</v></c><c r="I6" t="s"><v>5</v></c></row>
<row r="7" spans="1:8"><c r="C7" s="2"/><c r="D7" s="2"/></row>
<row r="8"><c r="A8" t="s"><v>4</v></c><c r="B8"><v>3</v></c><c r="C8" s="1"><v>1</v></c><c r="D8" s="2"><v>60</v></c></row>
<row r="12"><c r="A12" t="s"><v>5</v></c></row>
</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`);
    // No dimension: the extent of the cells (B2:D5).
    const sheet2 = xml(`<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><sheetData>
<row r="2"><c r="B2" t="s"><v>0</v></c><c r="C2" t="s"><v>5</v></c></row>
<row r="3"><c r="C3"><v>1.5</v></c><c r="D3" t="s"><v>5</v></c></row>
<row r="5"><c r="B5"><v>7</v></c></row>
</sheetData></worksheet>`);
    // Rows out of order (a few writers do this).
    const sheet3 = xml(`<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><dimension ref="A1:B3"/><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>5</v></c></row>
<row r="3"><c r="A3"><v>3</v></c><c r="B3" t="s"><v>6</v></c></row>
<row r="2"><c r="A2"><v>2</v></c><c r="B2" t="b"><v>1</v></c></row>
</sheetData></worksheet>`);
    const sheets = [
        ['Excel', sheet1],
        ['No dimension', sheet2],
        ['Out of order', sheet3],
    ];
    const files = {
        '[Content_Types].xml': xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`),
        '_rels/.rels': xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
        'xl/workbook.xml': xml(`<workbook xmlns="${MAIN}" xmlns:r="${REL}"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets>${sheets.map(([name], i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
        'xl/_rels/workbook.xml.rels': xml(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId90" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId91" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
        'xl/styles.xml': styles,
        'xl/sharedStrings.xml': xml(`<sst xmlns="${MAIN}" count="${strings.length}" uniqueCount="${strings.length}">${strings.join('')}</sst>`),
    };
    sheets.forEach(([, body], i) => {
        files[`xl/worksheets/sheet${i + 1}.xml`] = body;
    });
    const zipped = {};
    for (const [name, text] of Object.entries(files)) zipped[name] = [strToU8(text), { mtime: new Date(Date.UTC(2026, 11, 5)) }];
    return Buffer.from(zipSync(zipped, { level: 6 }));
}

/** The same workbook for OpenDocument, with its dates as date cells: SheetJS writes a number with a date format to
 *  .ods as a plain number, which is not how a spreadsheet program writes a date. */
function odsWorkbook() {
    const wb = typesWorkbook();
    for (const ws of Object.values(wb.Sheets)) {
        for (const [ref, cell] of Object.entries(ws)) {
            if (ref.startsWith('!') || cell.t !== 'n' || !cell.z || !XLSX.SSF.is_date(cell.z)) continue;
            const face = (cell.v > 60 ? cell.v : cell.v + 1) * 86400000 + Date.UTC(1899, 11, 30);
            if (cell.v >= 60 && cell.v < 61) continue;
            ws[ref] = { t: 'd', v: new Date(face) };
        }
    }
    return wb;
}

/** An .xlsb with Excel's compact cell records (BrtShort…, no column) written out in full (with the column), which is
 *  the form calamine reads. */
function longCells(bytes) {
    const files = unzipSync(new Uint8Array(bytes));
    for (const name of Object.keys(files)) {
        if (!/^xl\/worksheets\/.*\.bin$/.test(name)) continue;
        const bin = files[name];
        const out = [];
        let i = 0;
        let column = -1;
        const read = (most) => {
            let v = 0;
            for (let k = 0; k < most; k++) {
                const b = bin[i++];
                v |= (b & 0x7f) << (7 * k);
                if (!(b & 0x80)) break;
            }
            return v;
        };
        const write = (v, into) => {
            do {
                let b = v & 0x7f;
                v >>>= 7;
                if (v) b |= 0x80;
                into.push(b);
            } while (v);
        };
        while (i < bin.length) {
            let type = read(2);
            const length = read(4);
            let data = bin.subarray(i, i + length);
            i += length;
            if (type === 0x00) column = -1;
            else if (type >= 0x01 && type <= 0x0b && length >= 4) column = data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24);
            else if (type >= 0x0c && type <= 0x12) {
                column += 1;
                type -= 0x0b;
                const full = new Uint8Array(length + 4);
                new DataView(full.buffer).setUint32(0, column, true);
                full.set(data, 4);
                data = full;
            }
            const head = [];
            write(type, head);
            write(data.length, head);
            out.push(Uint8Array.from(head), data);
        }
        const total = out.reduce((s, a) => s + a.length, 0);
        const joined = new Uint8Array(total);
        let at = 0;
        for (const a of out) {
            joined.set(a, at);
            at += a.length;
        }
        files[name] = joined;
    }
    return Buffer.from(zipSync(files, { level: 6 }));
}

// ── Fixture SQLite database, Arrow files and NumPy arrays (F4) ─────────────

const SQL_WASM = (file) => join(ROOT, 'node_modules', 'sql.js', 'dist', file);

/** Tables sorted as SQLite sorts names (capitals first), an empty one, one whose name needs quoting. */
async function sqliteDatabase() {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs({ locateFile: SQL_WASM });
    const db = new SQL.Database();
    db.run(`CREATE TABLE people (id INTEGER, name TEXT, score REAL, photo BLOB, mixed, code TEXT, big INTEGER);
        INSERT INTO people VALUES (1, 'Ada', 3.5, x'000102', 1, '007', 9007199254740993);
        INSERT INTO people VALUES (2, NULL, 0.30000000000000004, NULL, 'two', '8', -3);
        INSERT INTO people VALUES (3, 'Zoë', -1e300, x'', 3.5, NULL, NULL);
        INSERT INTO people VALUES (NULL, '', NULL, NULL, NULL, '', 0);
        CREATE TABLE Zeta (k INTEGER, label TEXT);
        INSERT INTO Zeta VALUES (10, 'first by name'), (11, 'x');
        CREATE TABLE empty_t (a INTEGER, b TEXT);
        CREATE TABLE "we""ird" ("a b" TEXT, "c""d" REAL);
        INSERT INTO "we""ird" VALUES ('q', 1.25);`);
    const bytes = Buffer.from(db.export());
    db.close();
    return bytes;
}

/** Every column type the native reader takes, with nulls; in a file and (two batches) in a stream. */
async function arrowFiles() {
    const A = await import('apache-arrow');
    const table = new A.Table({
        i32: A.vectorFromArray([1, -2, null, 4], new A.Int32()),
        f64: A.vectorFromArray([1.5, null, 3.25, -0.1], new A.Float64()),
        s: A.vectorFromArray(['a', null, 'ç', ''], new A.Utf8()),
        b: A.vectorFromArray([true, false, null, true], new A.Bool()),
        i64: A.vectorFromArray([1n, 9007199254740993n, null, -5n], new A.Int64()),
        i64safe: A.vectorFromArray([1n, -9007199254740991n, null, 0n], new A.Int64()),
        d: A.vectorFromArray([new Date(Date.UTC(2020, 0, 2)), null, new Date(Date.UTC(1969, 11, 31)), new Date(0)], new A.DateDay()),
        dms: A.vectorFromArray([new Date(Date.UTC(2020, 0, 2, 1)), null, new Date(-86400000), new Date(0)], new A.DateMillisecond()),
        ts: A.vectorFromArray([1577934245000, null, -2000, 0], new A.TimestampSecond()),
        tms: A.vectorFromArray([new Date(Date.UTC(2020, 0, 2, 3, 4, 5, 678)), null, new Date(-1500), new Date(0)], new A.TimestampMillisecond()),
        tus: A.vectorFromArray([1577934245678.5, null, -1500.25, 0], new A.TimestampMicrosecond()),
        tns: A.vectorFromArray([1577934245678.5, null, -1.5, 0], new A.TimestampNanosecond()),
        t32: A.vectorFromArray([1000, null, 5, 0], new A.TimeMillisecond()),
        t64: A.vectorFromArray([1000n, null, 5n, 0n], new A.TimeMicrosecond()),
        u64: A.vectorFromArray([1n, 18446744073709551615n, null, 0n], new A.Uint64()),
        u8: A.vectorFromArray([0, 255, null, 7], new A.Uint8()),
        f32: A.vectorFromArray([0.1, null, -2.5, 1e30], new A.Float32()),
        dict: A.vectorFromArray(['x', 'y', null, 'x'], new A.Dictionary(new A.Utf8(), new A.Int32())),
        n: A.vectorFromArray([null, null, null, null], new A.Null()),
    });
    return { file: Buffer.from(A.tableToIPC(table, 'file')), stream: Buffer.from(A.tableToIPC(table.concat(table), 'stream')) };
}

/** An .npy file: the version 1.0 header, padded to 64 bytes, then the data. */
function npy(descr, shape, data, { fortran = false } = {}) {
    const dims = shape.length === 1 ? `${shape[0]},` : shape.join(', ');
    let header = `{'descr': '${descr}', 'fortran_order': ${fortran ? 'True' : 'False'}, 'shape': (${dims}), }`;
    header += ' '.repeat(64 - ((10 + header.length + 1) % 64)) + '\n';
    const head = Buffer.alloc(10);
    head.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]);
    head.writeUInt16LE(header.length, 8);
    return Buffer.concat([head, Buffer.from(header, 'latin1'), Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

function bigEndian(values, bytes, write) {
    const out = Buffer.alloc(values.length * bytes);
    values.forEach((v, i) => write.call(out, v, i * bytes));
    return out;
}

async function makeOtherFixtures() {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(join(FIXTURES, 'tables.sqlite'), await sqliteDatabase());
    const arrow = await arrowFiles();
    writeFileSync(join(FIXTURES, 'types.arrow'), arrow.file);
    writeFileSync(join(FIXTURES, 'types-stream.arrow'), arrow.stream);
    writeFileSync(join(FIXTURES, 'measure.npy'), npy('<f8', [5], new Float64Array([1.5, -2, 0, 1e-7, 123456789.125])));
    writeFileSync(join(FIXTURES, 'grid.npy'), npy('<i4', [3, 4], new Int32Array([0, 1, 2, 3, -4, 5, 6, 7, 8, 9, 2147483647, -2147483648])));
    writeFileSync(join(FIXTURES, 'big.npy'), npy('<i8', [3], new BigInt64Array([1n, 4611686018427387904n, -3n])));
    writeFileSync(join(FIXTURES, 'unsigned.npy'), npy('<u8', [2], new BigUint64Array([18446744073709551615n, 2n])));
    writeFileSync(join(FIXTURES, 'flags.npy'), npy('|b1', [4], new Uint8Array([1, 0, 0, 1])));
    writeFileSync(join(FIXTURES, 'small.npy'), npy('|u1', [2, 2], new Uint8Array([0, 255, 7, 8])));
    writeFileSync(join(FIXTURES, 'swapped.npy'), npy('>i2', [3], bigEndian([1, -2, 300], 2, Buffer.prototype.writeInt16BE)));
    writeFileSync(join(FIXTURES, 'halves.npy'), npy('<f4', [2, 3], new Float32Array([0.1, -0.5, 1e20, 3, 0, -7.25])));
    writeFileSync(join(FIXTURES, 'scalar.npy'), npy('<u2', [], new Uint16Array([65535])));
    writeFileSync(join(FIXTURES, 'cube.npy'), npy('<f4', [2, 3, 4], new Float32Array(24).map((_, i) => i / 4)));
}

function makeFixtures() {
    mkdirSync(FIXTURES, { recursive: true });
    const types = typesWorkbook();
    for (const bookType of ['xlsx', 'xlsm', 'xlsb', 'xls']) {
        writeFileSync(join(FIXTURES, `types.${bookType}`), XLSX.write(types, { bookType, type: 'buffer', compression: true }));
    }
    writeFileSync(join(FIXTURES, 'types.ods'), XLSX.write(odsWorkbook(), { bookType: 'ods', type: 'buffer', compression: true }));
    writeFileSync(join(FIXTURES, 'types-long.xlsb'), longCells(readFileSync(join(FIXTURES, 'types.xlsb'))));
    writeFileSync(join(FIXTURES, 'date1904.xlsx'), XLSX.write(date1904Workbook(), { bookType: 'xlsx', type: 'buffer', compression: true }));
    writeFileSync(join(FIXTURES, 'excel-like.xlsx'), excelLike());
    writeFileSync(join(FIXTURES, 'excel-like-1904.xlsx'), excelLike({ date1904: true }));
    const iris = join(ROOT, '..', 'DLWAY', '.research-validation', 'datahub-fixtures', 'iris-actual.xlsx');
    if (existsSync(iris)) writeFileSync(join(FIXTURES, 'iris.xlsx'), readFileSync(iris));
}

// ── The cases: a file and the sheet asked for (null: the parser's default) ──

const CASES = [
    ...['types.xlsx', 'types.xlsm', 'types.xlsb', 'types-long.xlsb', 'types.xls', 'types.ods'].flatMap((file) => [
        [file, null],
        [file, 'Second'],
        [file, 'Hidden'],
    ]),
    ['types.xlsx', 'Not a sheet'],
    ['date1904.xlsx', null],
    ['excel-like.xlsx', null],
    ['excel-like.xlsx', 'No dimension'],
    ['excel-like.xlsx', 'Out of order'],
    ['excel-like-1904.xlsx', null],
    ['iris.xlsx', null],
    ['tables.sqlite', null],
    ['tables.sqlite', 'people'],
    ['tables.sqlite', 'empty_t'],
    ['tables.sqlite', 'we"ird'],
    ['types.arrow', null],
    ['types-stream.arrow', null],
    ...['measure', 'grid', 'big', 'unsigned', 'flags', 'small', 'swapped', 'halves', 'scalar', 'cube'].map((name) => [`${name}.npy`, null]),
];

/** `readableTable`'s types and the cells as its CSV round trip leaves them. */
function typed({ headers, rows }) {
    const types = headers.map((_, i) => {
        const present = rows.map((row) => row[i]).filter((cell) => cell !== null && cell !== '' && cell !== undefined);
        return present.length && present.every((cell) => typeof cell === 'number') ? 'DOUBLE' : 'VARCHAR';
    });
    const cells = rows.map((row) =>
        headers.map((_, i) => {
            const cell = row[i];
            if (cell === null || cell === '' || cell === undefined) return null;
            return types[i] === 'DOUBLE' ? cell : String(cell);
        }),
    );
    return { types, rows: cells };
}

if (process.argv.includes('--fixtures') || !existsSync(join(FIXTURES, 'types.xlsx'))) makeFixtures();
if (process.argv.includes('--fixtures') || !existsSync(join(FIXTURES, 'tables.sqlite'))) await makeOtherFixtures();

const server = await createServer({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    plugins: [studioResolver()],
    define: studioDefines(),
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
});

try {
    const parse = (name) => server.ssrLoadModule(join(VENDOR, 'lib', 'dataHub', 'parse', `${name}.ts`));
    const { parseXlsx } = await parse('xlsx');
    const { parseSqlite } = await parse('sqlite');
    const { parseArrow } = await parse('arrow');
    const { parseNpy } = await parse('npy');
    // Each parser as the page calls it (binaryDispatch.ts; the import's worker passes the file's name), with the
    // sheet or table it reads and the ones it lists.
    const read = async (file, buffer, sheet) => {
        const extension = file.slice(file.lastIndexOf('.') + 1);
        if (extension === 'sqlite') {
            const parsed = await parseSqlite(buffer, { tableName: sheet ?? undefined, locateFile: SQL_WASM });
            return { ...parsed, activeSheet: sheet ?? parsed.tableNames[0] ?? '', sheetNames: parsed.tableNames };
        }
        if (extension === 'arrow') return { ...parseArrow(buffer), activeSheet: '', sheetNames: [] };
        if (extension === 'npy') return { ...parseNpy(buffer, file), activeSheet: '', sheetNames: [] };
        return parseXlsx(buffer, sheet ?? undefined);
    };
    const out = [];
    for (const [file, sheet] of CASES) {
        const path = join(FIXTURES, file);
        if (!existsSync(path)) continue;
        const bytes = readFileSync(path);
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        try {
            const parsed = await read(file, buffer, sheet);
            const { types, rows } = typed(parsed);
            out.push({ file, sheet, activeSheet: parsed.activeSheet, sheetNames: parsed.sheetNames, headers: parsed.headers, types, rows });
        } catch (e) {
            out.push({ file, sheet, error: String(e?.message ?? e) });
        }
    }
    const text = `${JSON.stringify({ timeZone: process.env.TZ, cases: out }, null, 1)}\n`;
    if (process.argv.includes('--check')) {
        if (readFileSync(OUT, 'utf8') !== text) {
            console.error('formats-golden: the web parser now gives other tables than the golden file. Run without --check, then the Rust golden test.');
            process.exit(1);
        }
        console.log(`formats-golden: ${out.length} cases match the golden file`);
    } else {
        writeFileSync(OUT, text);
        console.log(`formats-golden: ${out.length} cases written to ${OUT.slice(ROOT.length)}`);
        for (const c of out) console.log(`  ${c.file} ${c.sheet ?? '(first)'}: ${c.error ?? `${c.headers.length} columns, ${c.rows.length} rows`}`);
    }
} finally {
    await server.close();
}
