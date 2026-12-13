// The cases of scripts/parity/prep-sql.mjs: one fixture table (text with spaces, case and non-ASCII letters, empty
// cells, negative and fractional numbers, booleans, a quoted comma, a duplicate row) and steps with settings a person
// would choose in the Transform window. `ordered: false` compares the rows as a set (grouping does not keep an order).

export const FIXTURE_CSV = [
    'id,name,city,amount,qty,flag,note,code',
    '1,Alice,Lahore,10.5,3,true,  hello ,A-1',
    '2,bob,lahore,,5,false,world,B-2',
    '3,Çelik,Karachi,7.25,,true,,C-3',
    '4,Alice,Lahore,10.5,3,true,  hello ,A-1',
    '5,Dana,Islamabad,-2,0,false,x,D-4',
    '6,,Karachi,100,7,,Ünïcode text,E-5',
    '7,eve,KARACHI,0.1,2,true,"comma, inside",F-6',
    '8,Frank,Lahore,3.333333,1,false,end ,G-7',
    // Text that sorts differently by language, case and digits (docs/mvs/decisions.md D-28: ignoring case first, then exactly, by code point).
    '9,İstanbul,Zurich,1,1,true,x,H-8',
    '10,istanbul,zurich,2,2,false,Z10,I-9',
    '11,Éclair,Eclair,3,3,true,z9,J-10',
    '12,zebra,Z10,4,4,false,a b,K-11',
    '13,Zebra,z9,5,5,true,A  B,L-12',
    '',
].join('\n');

// More tables, for the steps that need dates, a target, an event, places or channels (a case names one with `fixture`). Made here from a seeded stream, so the file is the same on every run.
function stream(seed) {
    let s = seed;
    return () => {
        s = (Math.imul(1103515245, s) + 12345) & 0x7fffffff;
        return s / 0x7fffffff;
    };
}
function seriesCsv() {
    const next = stream(20261210);
    const lines = ['id,who,grp,amt,qty,dur,ev,evn,ax,ay,az,session,p,y,lat,lon,lat2,lon2'];
    for (let i = 1; i <= 36; i++) {
        const ev = i % 13 === 0 ? '' : next() < 0.6 ? 'true' : 'false';
        const num = (scale, digits = 2) => (Math.round((next() - 0.5) * 2 * scale * 10 ** digits) / 10 ** digits).toString();
        lines.push([
            i, `u${1 + (i % 4)}`, ['a', 'b', 'c'][i % 3], i % 10 === 0 ? '' : (Math.round(next() * 5000) / 100).toString(), i % 7,
            i % 12 === 0 ? '' : (Math.round(next() * 110) / 10 + 0.5).toString(), ev, ev === '' ? '' : ev === 'true' ? 1 : 0,
            num(10), i % 17 === 0 ? '' : num(10), num(10), ['A', 'B', 'C'][i % 3], i % 15 === 0 ? '' : ((Math.round(next() * 9000) + 1) / 10000).toString(),
            next() < 0.4 ? 1 : 0, i % 16 === 0 ? '' : num(60), num(170), num(60), i % 14 === 0 ? '' : num(170),
        ].join(','));
    }
    return `${lines.join('\n')}\n`;
}
// Dates and times: a case that uses it is not run through pandas (the JavaScript table holds a date as milliseconds, pandas reads it as text).
function momentsCsv() {
    const next = stream(7);
    const pad = (n) => String(n).padStart(2, '0');
    const lines = ['id,who,day,day2,at'];
    let minutes = 0;
    for (let i = 1; i <= 36; i++) {
        minutes += 1 + Math.floor(next() * (i % 6 === 0 ? 240 : 40));
        const at = i % 10 === 0 ? '' : `2024-03-0${1 + Math.floor(minutes / 1440)} ${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}:00`;
        const day = i % 9 === 0 ? '' : `2024-01-${pad(1 + (i % 28))}`;
        const day2 = day === '' || i % 11 === 0 ? '' : `2024-01-${pad(Math.min(28, 1 + (i % 28) + Math.floor(next() * 5)))}`;
        lines.push([i, `u${1 + (i % 4)}`, day, day2, at].join(','));
    }
    return `${lines.join('\n')}\n`;
}
// Baskets of items bought together (14 baskets of one to four items, in the order they were put in) and the pages a visitor went through (12 visits of three to five pages, the time in seconds): for
// the steps that read a basket or a visit (docs/mvs/decisions.md D-58).
function basketsCsv() {
    const items = ['milk', 'bread', 'eggs', 'jam', 'tea'];
    const lines = ['basket,item,pos'];
    let pos = 0;
    for (let b = 0; b < 14; b++) for (let k = 0; k < 1 + (b % 4); k++) lines.push(`o${b},${items[(b + k * (1 + (b % 2))) % items.length]},${pos++}`);
    return `${lines.join('\n')}\n`;
}
function clicksCsv() {
    const pages = ['home', 'search', 'item', 'cart', 'pay', 'help'];
    const lines = ['session,ts,page,amount'];
    for (let v = 0; v < 12; v++) for (let k = 0; k < 3 + (v % 3); k++) lines.push(`s${v},${100 * v + ((k * 7 + v) % 13) * 10},${pages[(v + k * (1 + (v % 3))) % pages.length]},${((v * 3 + k) % 7) * 1.5}`);
    return `${lines.join('\n')}\n`;
}

// Waveforms: each a JSON array of numbers in a cell (D-61).
function wavesCsv() {
    const wave = (n, seed) => JSON.stringify(Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 7 + seed) * 1e6) / 1e6));
    const quote = (text) => `"${text.replace(/"/g, '""')}"`;
    const rows = [[1, wave(441, 0), 'a'], [2, wave(200, 1), 'b'], [3, '', 'c'], [4, 'not a waveform', 'd'], [5, wave(10, 2), 'e']];
    return `${['id,wave,who', ...rows.map(([id, w, who]) => `${id},${w === '' ? '' : quote(w)},${who}`)].join('\n')}\n`;
}
// A label and the probability of each of two classes, for the label-noise step (D-61).
// Features of two classes (the minority about a third), a text and a split of train, validation and test, for the resampling steps (D-62): decimals only, since SMOTE gives a whole-number column a fraction.
function imbalancedCsv(withSplit) {
    const next = stream(withSplit ? 62 : 61);
    const lines = [withSplit ? 'a,b,c,y,note,split' : 'a,b,c,y,note'];
    for (let i = 0; i < 60; i++) {
        const minority = next() < 0.3;
        const shift = minority ? 2.5 : 0;
        const row = [Math.round((next() * 4 + shift) * 1000) / 1000, i % 17 === 5 ? '' : Math.round((next() * 3 - shift) * 1000) / 1000, Math.round(next() * 2000) / 1000, minority ? 'm' : 'M', `n${i % 5}`];
        if (withSplit) row.push(i % 10 < 6 ? 'train' : i % 10 < 8 ? 'val' : 'test');
        lines.push(row.join(','));
    }
    return `${lines.join('\n')}\n`;
}
function labelsCsv() {
    const lines = ['id,label,p_a,p_b,junk'];
    for (let i = 0; i < 30; i++) {
        const pa = i % 13 === 0 ? '' : Math.round((((i * 37) % 100) / 100) * 1e3) / 1e3;
        lines.push([i, i % 9 === 8 ? '' : i % 3 === 0 ? 'b' : 'a', pa, Math.round((((i * 53) % 100) / 100) * 1e3) / 1e3, `j${i}`].join(','));
    }
    return `${lines.join('\n')}\n`;
}

export const FIXTURES = {
    series: seriesCsv(),
    baskets: basketsCsv(),
    clicks: clicksCsv(),
    // The rows of a table of constraints (a coefficient for each of two variables, a sign and a limit), and the ties of a graph with a missing end, a missing strength and two nodes that are alone.
    constraints: ['a,b,sign,limit,label', '1,1,<=,40,labour', '2,1,<=,60,material', '1,0,>=,2,minimum of a', '0,1,<=,30,market of b', ''].join('\n'),
    ties: ['src,dst,w,tag', 'a,b,1,x', 'b,c,2,x', 'c,a,1,y', 'c,d,5,y', 'd,e,1,x', 'e,f,2,y', 'f,d,1,x', 'a,,1,y', ',b,1,x', 'g,h,,y', 'h,g,3,x', 'e,c,4,y', ''].join('\n'),
    moments: momentsCsv(),
    // Text only, with a repeat, an empty cell and a quote: for the steps that turn a table around.
    words: ['k,a,b', 'x,one,p', "y,,q'r", 'x,three,', ',four,t', 'z,six,v', ''].join('\n'),
    // Addresses written as four numbers and as one whole number, with an empty cell, a padded one and a cell that is no address.
    addresses: ['id,ip,n', '1,10.0.0.1,167772161', '2,192.168.1.255,3232236031', '3, 8.8.8.8 ,134744072', '4,,', '5,not an ip,7', '6,255.255.255.255,4294967295', '7,0.0.0.0,0', ''].join('\n'),
    // Addresses the fold does not take (a group that is no number, a short and a long address, spaces round a group) and whole numbers written as text (a leading number with letters after it, a sign, a decimal, past 32 bits): held to PrepFlow's Python only.
    addresses2: ['id,ip,m', '1,1.2.3,12abc', '2,1.2.3.4.5, 7', '3, 1 . 2 . 3 . 4 ,+5', '4,999.1.1.1,x', '5,a.b.c.d,', '6,01.002.3.4,3.9', '7,256.0.0.1,-1', '8,1.2.3.4,4294967296', '9,0.0.0.255,  ', ''].join('\n'),
    // Text that is and is not a number or a yes/no (spaces round it, thousands commas, an exponent, a sign, a bare point, a word), and decimals, for the Data type step.
    numbers: ['id,code,thousands,note,amount', '1,12,"1,234.50",yes,10.5', '2, 7 ,12,No,3', '3,A-1,0, Y ,', '4,"1,234",,maybe,-2', '5,,abc,,100', '6,1e3,"1 000",1,0.1', '7,-2.9,3.,0.0,3.333333', '8,  ,-0,on,7', '9,+5,"1,2,3",OFF,8', '10,.5,7,true,9', ''].join('\n'),
    // Every column is read as text (the name starts with `text`, prep-sql.mjs): numbers written as text, a code with leading zeros, a text of true and false, and a text that is a word, for Automated Schema Discovery.
    textNumbers: ['id,n,price,code,flag,tag', '1,10,1.5,007,true,a', '2,2.50,,010,false,b', '3,,3,123,true,c', '4,-3,4.25,9,false,', '5,0,0.1,500,true,d', ''].join('\n'),
    // Every column is read as text, like `textNumbers` (prep-sql.mjs): a column of numbers written as text (`count`), a column of words each with a number (`room`, which a browser's Date.parse places as a date in 2001 but which is no date), a column of days and numbers and words (`mixed`), and a column of days (`day`). For Automated Schema Discovery (D-66, docs/mvs/decisions.md).
    lookalikes: ['id,count,room,mixed,day', '1,12,Room 5,2024-01-05,2024-01-05', '2,7,Room 12,12,2024-02-29', '3,,Room 7,x,', '4,300,Room 1,2024-03-01 10:00,2024-03-01', '5,0,Room 99,,2024-12-31', ''].join('\n'),
    // Numbers written with separators and spaces, beside a whole number and a column of words and numbers, for the Data type step and Automated Schema Discovery (a text with a digit in it that a browser may read as a date: PrepFlow's Python reads it the way the browser does since D-66).
    separated: ['id,thousands,note', '1,"1,234.50",yes', '2,12,No', '3,0, Y ', '4,,maybe', '5,abc,', '6,"1 000",1', '7,3.,0.0', '8,-0,on', '9,"1,2,3",OFF', '10,7,true', ''].join('\n'),
    // Gaps in numbers that run in order, for the steps that fill them from the rows around.
    gaps: ['id,a,b', ...[1, '', '', 4.5, 5, '', 9, 11, '', ''].map((v, i) => `${i + 1},${v},${i % 3 === 0 ? '' : (i * i) / 4}`), ''].join('\n'),
    // Dates written as text: a day in one cell and a day with a time in another, so the engine keeps the column as text (a column of days only is read as dates). One empty cell in each column, a span across a leap day, a month end and a year end.
    timeline: ['id,start,finish', '1,2024-01-05,2024-02-29', '2,2024-01-31,2024-01-07 08:30', '3,2023-12-31 23:59,2024-01-01', '4,,2024-03-01', '5,2024-03-10,', '6,2024-02-29,2025-02-28', '7,2024-05-15 10:00,2024-05-15 10:45', '8,2023-01-31,2023-04-30', '9,2024-12-31,2024-01-01', '10,2020-02-29 12:00,2024-02-28 12:01', ''].join('\n'),
    // Dates the engine reads as dates (D-65, docs/mvs/decisions.md): `day` is days only (DATE), `at` is days with a time (TIMESTAMP); empty cells in both, a leap day, a number with gaps and a label that repeats.
    calendar: ['id,day,at,v,grp', '1,2024-01-05,2024-01-05 10:11:12,1.5,a', '2,2024-01-06,2024-01-06 00:00:00,,a', '3,,2024-01-07 23:59:59,3,b', '4,2024-01-08,,4.5,b', '5,2024-01-09,2024-01-09 12:00:00,5,c', '6,,,,c', '7,2024-02-29,2024-02-29 08:30:00,7,a', ''].join('\n'),
    // Times to look up (days and moments with a Z, so they stay text): the left table of the as-of join, against the right table of the case.
    ticks: ['id,at', '1,2024-01-01', '2,2024-01-02', '3,2024-01-05T11:59:59Z', '4,2024-01-05T12:00:00Z', '5,', '6,2024-01-09', '7,2024-03-01', '8,2023-12-31', '9,2024-01-05', ''].join('\n'),
    // Plain web addresses and empty cells.
    links: ['id,link', '1,https://www.example.com', '2,http://localhost:3000/path/to?utm_source=news&utm_medium=email#top', '3,', '4,https://example.org/a/b/c?x=1&x=2&flag#frag', '5,HTTP://Example.COM:8080/', '6,https://example.com/?q=1', ''].join('\n'),
    // Sentences with names, places, amounts, dates, an address and a phone number, a repeat, an empty cell, accents and another language; a place written right and wrong; a code. For the text steps that read a cell on its own.
    texts: [
        'id,review,place,tag',
        '1,Running quickly and happily,Paris,A-12',
        '2,The cats were running to Paris on 5 March 2024,paris,b-7',
        '3,,Parys,C-3',
        '4,"Jane Wilson paid $12.50 to Acme Corp; email jane@example.org",Lahore,D-44',
        '5,"terrible, not good at all",Lahor,e-5',
        '6,Machine learning models need clean data; clean data makes machine learning faster.,Lahore,F-6',
        '7,"bonjour le monde, c\'est la vie",Karachi,G-77',
        '8,The cats were running to Paris on 5 March 2024,Karchi,',
        '9,Ünïcode café near Zürich,Paris,I-9',
        '10,Call +1 555 123 4567 about 15% off,,J-10',
        '11,"[""running"",""cats"",""jumped""]",Paris,K-11',
        '12,Gas bus was across the glass,Ashcraft,L-12',
        '13,Its sums,---,M-13',
        '',
    ].join('\n'),
    // Sales by region and quarter, with empty cells and a region that has no sale in a quarter.
    sales: ['region,quarter,sales,units,note', 'East,Q1,100.5,3,a', 'East,Q2,200,4,', 'West,Q1,50.25,1,b', 'West,Q3,,,c', ',Q1,10,2,d', 'East,Q1,7,5,e', 'North,,30,1,f', 'North,Q4,-5.5,0,g', 'South,Q2,42,7,h', ''].join('\n'),
    // For the steps that read a whole table (D-61): documents of JSON and XML, a tree of people (ids as text, so pandas does not read them as decimals; a parent that is not in the table, two roots), waveforms as texts of numbers (one empty, one not a waveform), and a label with
    // the probability of two classes (an empty label, an empty probability).
    payloads: ['id,payload,tag', '1,"{""a"":1,""b"":{""c"":""x""},""list"":[1,2,3]}",p', '2,"[{""k"":1,""s"":""u""},{""k"":2,""s"":""v""}]",q', '3,{bad json,r', '4,,s', '5,"{""a"":2.5,""b"":{""c"":""y""},""list"":[]}",u', ''].join('\n'),
    tree: ['id,parent,name,note', 'n1,,Chair,a', 'n2,n1,Vice,b', 'n3,n1,Ops,c', 'n4,n2,Analyst,d', 'n5,n3,Clerk,e', 'n6,n3,Intern,f', 'n7,n99,Lost,g', 'n8,,Founder,h', ''].join('\n'),
    waves: wavesCsv(),
    labels: labelsCsv(),
    // Two or more tables for the steps that read them (D-62, `with`): two versions of a table, three tables laid out alike, customers and their orders, a dimension and a fresh extract, people and a registry (dates written as words, which the engine keeps as text), and places and a table of gazetteer places.
    older: ['id,name,qty,price', '1,Ann,3,10.5', '2,Bob,5,7', '3,Cy,1,', '4,Dee,2,4.25', '5,Eve,9,1', ''].join('\n'),
    newer: ['id,name,qty,price', '1,Ann,3,10.5', '2,Bobby,5,7', '3,Cy,2,3', '5,Eve,9,1', '6,Fay,4,8', ''].join('\n'),
    regionsA: ['region,sales,units', 'North,10,1', 'South,20,2', 'East,30,', ''].join('\n'),
    regionsB: ['region,sales,units', 'south,5,1', 'North,7,4', 'West,9,2', ''].join('\n'),
    regionsC: ['region,sales,units', 'North,1,1', 'East,2,2', ''].join('\n'),
    customers: ['id,name,total', '1,Ann,5', '2,Bob,6', '3,Cy,7', '4,Dee,', ''].join('\n'),
    orders: ['cust,amount,note', '1,10,a', '1,20.5,b', '2,3,', '2,,c', '9,100,d', ',1,e', ''].join('\n'),
    dimension: ['id,name,city', '1,Ann,Lahore', '2,Bob,Karachi', '3,Cy,Quetta', ''].join('\n'),
    extract: ['id,name,city', '1,Ann,Multan', '2,Bob,Karachi', '4,Dee,Peshawar', ''].join('\n'),
    people: ['id,name,city,born', '1,Alice Smith,Lahore,5 Jan 1990', '2,Bob Jones,Karachi,2 Mar 1985', '3,Carol White,Quetta,30 Nov 1970', '4,Dan Brown,Multan,2 Feb 2000', ''].join('\n'),
    registry: ['rid,full_name,town,dob', '10,Alice Smyth,Lahore,5 Jan 1990', '11,Robert Jones,Karachi,2 Mar 1985', '12,Carol White,Quetta,3 Nov 1970', '13,Zed Zulu,Gwadar,9 Sep 1999', ''].join('\n'),
    homes: ['id,city,country', '1,Springfield,US', '2,Lahore,Pakistan', '3,Nowhereville,', '4,Karachi,', '5,,US', '6,Springfeld,US', ''].join('\n'),
    places: ['name,lat,lon,country,population', 'Springfield,39.8,-89.6,US,100000', 'Springfield,42.1,-72.6,US,150000', 'Lahore,31.5,74.3,Pakistan,11000000', 'Karachi,24.9,67.0,Pakistan,15000000', ''].join('\n'),
    imbalanced: imbalancedCsv(false),
    imbalancedSplit: imbalancedCsv(true),
};

// The right table of an as-of join, as the step is given it (a snapshot of a table: numbers as one array of doubles with a mask of empty cells, everything else as text). Prices at some times; two rows at the same time.
function snapshot(rows) {
    const names = ['ts', 'price', 'label'];
    const price = Float64Array.from(rows.map((r) => r[1] ?? 0));
    return {
        columnNames: names,
        columnTypes: ['string', 'float64', 'string'],
        numericColumns: { price },
        stringColumns: { ts: rows.map((r) => r[0]), label: rows.map((r) => r[2]) },
        nullMasks: { price: Uint8Array.from(rows.map((r) => (r[1] == null ? 1 : 0))) },
        rowCount: rows.length,
    };
}
const QUOTES = snapshot([['2024-01-03', 10.5, 'a'], ['2024-01-01', 9, 'b'], ['2024-01-05T12:00:00Z', 11.25, 'noon'], ['2024-01-05', 12, 'first'], ['2024-01-05', 13, 'second'], [null, 1, 'no time'], ['2024-01-10', null, 'no price']]);

// A reference table for Relational features: the orders of the customers u1 to u6 (and of a group a to d), as the step holds a table in its settings.
function REFERENCE(aggFn, sourceColumn, newColumnName, key = 'who') {
    const keys = key === 'who' ? ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'] : ['a', 'b', 'c', 'd'];
    const rows = Array.from({ length: 30 }, (_, i) => ({ code: keys[i % keys.length], total: i % 8 === 0 ? null : 10 + i * 1.5, items: 1 + (i % 4) }));
    return {
        sourceDatasetSnapshot: {
            columnNames: ['code', 'total', 'items'],
            columnTypes: ['string', 'float64', 'float64'],
            numericColumns: { total: Float64Array.from(rows.map((r) => r.total ?? 0)), items: Float64Array.from(rows.map((r) => r.items)) },
            stringColumns: { code: rows.map((r) => r.code) },
            nullMasks: { total: Uint8Array.from(rows.map((r) => (r.total === null ? 1 : 0))), items: new Uint8Array(rows.length) },
            rowCount: rows.length,
        },
        sourceJoinKey: 'code',
        sourceColumn,
        aggFn,
        newColumnName,
    };
}

export const CASES = [
    { name: 'keep two columns', step: 'column-select', params: { action: 'keep', columns: ['name', 'amount'] } },
    { name: 'remove a column', step: 'column-select', params: { action: 'remove', columns: ['note'] } },
    { name: 'rename a column', step: 'rename-column', params: { renames: [{ oldName: 'city', newName: 'town' }] } },
    { name: 'reorder columns', step: 'reorder-columns', params: { orderedColumns: ['code', 'id'] } },
    { name: 'filter: greater than', step: 'filter-rows', params: { conditions: [{ column: 'amount', operator: 'gt', value: '5' }], logic: 'AND', action: 'keep' } },
    { name: 'filter: contains, or empty', step: 'filter-rows', params: { conditions: [{ column: 'city', operator: 'contains', value: 'lah' }, { column: 'name', operator: 'is_null' }], logic: 'OR', action: 'keep' } },
    { name: 'filter: remove between', step: 'filter-rows', params: { conditions: [{ column: 'qty', operator: 'between', value: '1', valueTo: '3' }], logic: 'AND', action: 'remove' } },
    { name: 'filter: in a list', step: 'filter-rows', params: { conditions: [{ column: 'city', operator: 'in_list', values: ['Lahore', 'Karachi'] }], logic: 'AND', action: 'keep' } },
    { name: 'sort descending', step: 'sort-rows', params: { columns: [{ column: 'amount', direction: 'desc' }] } },
    { name: 'sort by two keys', step: 'sort-rows', params: { columns: [{ column: 'city', direction: 'asc' }, { column: 'id', direction: 'desc' }] } },
    { name: 'drop rows missing any', step: 'drop-missing-rows', params: { how: 'any', columns: ['amount', 'qty'] } },
    { name: 'drop rows missing all', step: 'drop-missing-rows', params: { how: 'all', columns: ['name', 'flag'] } },
    { name: 'trim both sides', step: 'trim-whitespace', params: { columns: ['note'], mode: 'both' } },
    { name: 'lowercase', step: 'normalize-case', params: { columns: ['city'], to: 'lowercase' } },
    { name: 'uppercase', step: 'normalize-case', params: { columns: ['name'], to: 'uppercase' } },
    { name: 'cast to number', step: 'cast-type', params: { columns: { code: { targetType: 'float64', onFailure: 'null' }, qty: { targetType: 'string', onFailure: 'null' } } } },
    { name: 'cast to whole number and true/false', step: 'cast-type', params: { columns: { amount: { targetType: 'int64', onFailure: 'null' }, flag: { targetType: 'boolean', onFailure: 'null' } } } },
    { name: 'whole numbers to true/false', step: 'cast-type', params: { columns: { qty: { targetType: 'boolean', onFailure: 'null' } } } },
    { name: 'cast text that is not a number, and text with spaces and commas', step: 'cast-type', params: { columns: { code: { targetType: 'int64', onFailure: 'null' }, thousands: { targetType: 'float64', onFailure: 'null' }, note: { targetType: 'boolean', onFailure: 'null' }, amount: { targetType: 'string', onFailure: 'null' } } }, fixture: 'numbers' },
    { name: 'remove duplicates on two columns', step: 'deduplicate-rows', params: { columns: ['name', 'city'], keepFirst: true } },
    { name: 'sort names, then number', step: 'sort-rows', params: { columns: [{ column: 'name', direction: 'asc' }, { column: 'id', direction: 'asc' }] } },
    { name: 'sort names descending, then number', step: 'sort-rows', params: { columns: [{ column: 'name', direction: 'desc' }, { column: 'id', direction: 'asc' }] } },
    { name: 'sort notes with digits and spaces', step: 'sort-rows', params: { columns: [{ column: 'note', direction: 'asc' }, { column: 'id', direction: 'asc' }] } },
    { name: 'sort a number, then names', step: 'sort-rows', params: { columns: [{ column: 'amount', direction: 'asc' }, { column: 'name', direction: 'desc' }, { column: 'id', direction: 'asc' }] } },
    { name: 'every calculation by city, with a group of empty cells', step: 'aggregate-group-by', params: { groupByColumns: ['city'], aggregations: ['count', 'count_all', 'count_null', 'count_distinct', 'sum', 'avg', 'min', 'max', 'median', 'std_dev', 'std_dev_pop', 'var', 'var_pop', 'product', 'range', 'first', 'last'].map((fn) => ({ column: 'amount', function: fn, outputName: `a_${fn}` })).concat([{ column: 'amount', function: 'percentile', arg: 0.5, outputName: 'a_percentile' }]) }, ordered: false },
    { name: 'sum and count by city', step: 'aggregate-group-by', params: { groupByColumns: ['city'], aggregations: [{ column: 'amount', function: 'sum', outputName: 'total' }, { column: 'id', function: 'count', outputName: 'n' }] }, ordered: false },
    { name: 'standardize values', step: 'standardize-values', params: { column: 'city', mappings: [{ fromValues: ['lahore', 'LAHORE'], toValue: 'Lahore' }], unmappedBehavior: 'leave_as_is' } },
    { name: 'hash a column', step: 'hash-column', params: { columns: ['code'] } },
    { name: 'keep the top three rows', step: 'keep-rows', params: { action: 'keep', part: 'top', count: 3 } },
    { name: 'reverse the rows', step: 'reverse-rows', params: {} },
    { name: 'count the rows', step: 'count-rows', params: {} },
    { name: 'index column', step: 'index-column', params: {} },
    { name: 'duplicate a column', step: 'duplicate-column', params: { column: 'name', outputName: 'name copy' } },
    { name: 'round to one decimal', step: 'round-numbers', params: { columns: ['amount'], decimals: 1 } },
    { name: 'multiply a column', step: 'column-math', params: { columns: ['qty'], operation: 'multiply', value: 2 } },
    { name: 'find and replace', step: 'find-replace', params: { columns: ['city'], find: 'Lahore', replaceWith: 'LHR' } },
    { name: 'merge two columns', step: 'merge-columns', params: { columns: ['name', 'city'], separator: '-', resultColumnName: 'who' } },
    { name: 'merge, keeping empty cells', step: 'merge-columns', params: { columns: ['name', 'note'], separator: '/', resultColumnName: 'who', skipEmpty: false, removeOriginal: true } },
    { name: 'split on a delimiter', step: 'split-column', params: { column: 'code', delimiter: '-', resultColumnNames: ['letter', 'number'] } },
    { name: 'clean column names', step: 'sanitize-column-names', params: {} },
    { name: 'running total', step: 'running-total', params: { column: 'qty' } },
    { name: 'rank', step: 'rank-column', params: { column: 'amount', direction: 'desc' } },
    { name: 'percent of total', step: 'percent-of-total', params: { column: 'amount' } },
    { name: 'fill down', step: 'fill-forward-backward', params: { columns: ['amount', 'name'], direction: 'forward' } },
    { name: 'derived column', step: 'derive-column', params: { outputName: 'double', formulaExpression: '[amount] * 2' } },
    { name: 'drop constant columns', step: 'drop-constant-columns', params: {} },
    { name: 'keep duplicates', step: 'keep-duplicates', params: { columns: ['name'] } },
    { name: 'unpivot', step: 'melt', params: { idColumns: ['id'], valueColumns: ['amount', 'qty'] }, ordered: false },
    { name: 'conditional column', step: 'conditional-column', params: { column: 'amount', operator: 'gt', value: '5', thenValue: 'big', elseValue: 'small', outputName: 'size' } },
    { name: 'conditional column on text', step: 'conditional-column', params: { column: 'city', operator: 'eq', value: 'Lahore', thenValue: '1', elseValue: '0', outputName: 'is lahore' } },
    { name: 'drop empty rows and columns', step: 'drop-empty-records', params: { direction: 'both', threshold: 1 } },
    { name: 'remove cells that are not numbers', step: 'remove-errors', params: { columns: ['code'], as: 'number' } },
    { name: 'bins of ten', step: 'bin', params: { columns: ['amount'], method: 'size', binSize: 10 } },
    // docs/mvs/decisions.md D-37: the time-series tools and the constant fill.
    { name: 'lag two numbers by one row', step: 'lag-lead', params: { columns: ['amount', 'qty'], periods: 1, fillValue: 0 } },
    { name: 'lead by two rows, no fill', step: 'lag-lead', params: { columns: ['amount'], periods: -2, fillValue: null } },
    { name: 'rolling mean of three numbers', step: 'rolling-window', params: { columns: ['amount'], window: 3, fn: 'mean', minPeriods: 1 } },
    { name: 'rolling spread of four numbers, at least two', step: 'rolling-window', params: { columns: ['amount', 'qty'], window: 4, fn: 'std', minPeriods: 2 } },
    { name: 'rolling median', step: 'rolling-window', params: { columns: ['qty'], window: 5, fn: 'median', minPeriods: 1 } },
    { name: 'difference', step: 'difference-series', params: { columns: ['amount', 'qty'], order: 1, seasonalPeriod: 0, suffix: '_diff' } },
    { name: 'difference twice, with a season of three', step: 'difference-series', params: { columns: ['qty'], order: 2, seasonalPeriod: 3, suffix: '_d2' } },
    { name: 'fill empty numbers with a number', step: 'impute-constant', params: { columns: ['amount', 'qty'], fillValue: '0' } },
    { name: 'fill empty text', step: 'impute-constant', params: { columns: ['name', 'note'], fillValue: 'Unknown' } },
    { name: 'explode a delimited column to rows', step: 'explode-to-rows', params: { column: 'code', delimiter: '-', trimWhitespace: true, dropEmpty: true } },
    { name: 'explode a sentence into words, keeping empty ones', step: 'explode-to-rows', params: { column: 'note', delimiter: ' ', trimWhitespace: false, dropEmpty: false } },
    // docs/mvs/decisions.md D-40: the steps that learn from the data (the table has no split column here: the live proof of the folders covers one).
    { name: 'z-score of two columns', step: 'z-score-standardization', params: { columns: ['amount', 'qty'] } },
    { name: 'z-score without the spread', step: 'z-score-standardization', params: { columns: ['amount'], withStd: false } },
    { name: 'min-max to a range', step: 'min-max-scaling', params: { columns: ['amount', 'qty'], targetMin: -1, targetMax: 1 } },
    { name: 'clip the outliers', step: 'winsorize', params: { lowerPercentile: 0.1, upperPercentile: 0.9, columns: ['amount', 'qty'] } },
    { name: 'flag by percentile', step: 'percentile-flag', params: { column: 'amount', cutoffs: [0.25, 0.75], labels: ['low', 'mid', 'high'], outputColumn: 'band' } },
    { name: 'fill with the mean', step: 'impute-statistic', params: { strategy: 'mean', columns: ['amount', 'qty'] } },
    { name: 'fill with the median', step: 'impute-statistic', params: { strategy: 'median', columns: ['amount', 'qty'] } },
    { name: 'fill with the most common', step: 'impute-statistic', params: { strategy: 'mode', columns: ['name', 'qty', 'flag'] } },
    { name: 'fill with a method for each column', step: 'impute-statistic', params: { columnStrategies: { amount: 'median', qty: 'mean', city: 'mode' } } },
    { name: 'encode a column as places', step: 'ordinal-encode', params: { columns: ['city'], unknownValue: -1 } },
    { name: 'encode a column in a given order', step: 'ordinal-encode', params: { columns: ['city'], ordered: { city: ['Zurich', 'Lahore', 'Karachi'] }, unknownValue: 99 } },
    { name: 'encode a column as shares', step: 'frequency-encode', params: { columns: ['city'], normalize: true } },
    { name: 'encode true/false as shares', step: 'frequency-encode', params: { columns: ['flag'], normalize: true } },
    { name: 'encode true/false as places', step: 'ordinal-encode', params: { columns: ['flag'] } },
    { name: 'z-score without centering', step: 'z-score-standardization', params: { columns: ['qty'], withMean: false } },
    { name: 'min-max of a column to a reversed range', step: 'min-max-scaling', params: { columns: ['qty'], targetMin: 5, targetMax: 2 } },
    { name: 'clip at the ends', step: 'winsorize', params: { lowerPercentile: 0, upperPercentile: 1, columns: ['amount'] } },
    { name: 'flag by one percentile, named labels', step: 'percentile-flag', params: { column: 'qty', cutoffs: [0.5], labels: ['below', 'above'] } },
    { name: 'encode a column as counts', step: 'frequency-encode', params: { columns: ['city', 'flag'], normalize: false } },
    { name: 'one-hot a column', step: 'one-hot-encode', params: { columns: ['city'] } },
    { name: 'one-hot two columns, dropping the first', step: 'one-hot-encode', params: { columns: ['flag', 'city'], dropFirst: true } },
    { name: 'one-hot every text column', step: 'one-hot-encode', params: {} },
    { name: 'group rare cities by share', step: 'rare-label-grouping', params: { columns: ['city'], threshold: 0.3, thresholdType: 'fraction' } },
    { name: 'group rare names by count', step: 'rare-label-grouping', params: { columns: ['name'], threshold: 2, thresholdType: 'count', replacementLabel: 'misc' } },
    // docs/mvs/decisions.md D-46 and plan 04: the text steps. Only `code` is plain ASCII, so these are folded there (a column with an accent stays in memory: the live tests of the folders cover that).
    { name: 'normalize the words of a delimited cell', step: 'normalize-delimited-tokens', params: { column: 'code', delimiter: '-', outputDelimiter: '+', mappings: [{ fromValues: ['a', 'b', 'c'], toValue: 'Low' }, { fromValues: ['1', '2'], toValue: 'One' }], unmappedBehavior: 'leave_as_is', dedupe: true } },
    { name: 'normalize, dropping the words with no mapping', step: 'normalize-delimited-tokens', params: { column: 'code', delimiter: '-', outputDelimiter: ' ', mappings: [{ fromValues: ['A', 'D'], toValue: 'x' }], unmappedBehavior: 'drop_token', dedupe: false } },
    { name: 'remove stopwords of my own', step: 'remove-stopwords', params: { column: 'code', language: 'english', customStopwords: ['a-1', 'B-2', 'x'], outputFormat: 'joined' } },
    { name: 'remove stopwords, written as a list', step: 'remove-stopwords', params: { column: 'code', language: 'english', customStopwords: ['c-3'], outputFormat: 'array-json' } },
    // A case may carry `prepflowPython: false` to say that PrepFlow's remote Python runtime writes the step another way than the JavaScript step; one does now (PCA, below, D-60). The nine steps the first run of these cases
    // found (Split dataset, Hashing encode, Polynomial features, the random samplers, the outlier steps, the target and weight-of-evidence encoders) were brought to the step's own result on 10 December
    // (docs/mvs/decisions.md D-47), and prep-pandas.py runs every case through the runtime but that one.
    // docs/mvs/decisions.md D-47: the steps that make a table from their settings, turn one around, split it, or work out a statistic. The tables are the ones named by `fixture`.
    { name: 'a calendar for a year', step: 'generate-date-table', params: { startDate: '2024-01-01', endDate: '2024-12-31' } },
    { name: 'a calendar with a fiscal year, holidays and a retail pattern', step: 'generate-date-table', params: { startDate: '2023-12-25', endDate: '2024-02-10', fiscalStartMonth: '4', fiscalNaming: 'start', weekStartsOn: '0', holidays: '2023-12-25 Christmas; 2024-01-01 New Year', today: '2024-01-02', retailPattern: '4-4-5', retailYearEndMonth: '1', retailYearEndWeekday: '6', retailYearEndMode: 'nearest' } },
    { name: 'random data from the example columns', step: 'generate-random-data', params: { rows: 60, seed: 7 } },
    { name: 'random data, another seed and size', step: 'generate-random-data', params: { rows: 25, seed: 99 } },
    { name: 'sample size for two means', step: 'sample-size-calculator', params: {} },
    { name: 'sample size for two shares', step: 'sample-size-calculator', params: { calculation: 'sample-size-proportions', share1: 0.2, share2: 0.35, alpha: 0.01, power: 0.9 } },
    { name: 'smallest difference that can be seen', step: 'sample-size-calculator', params: { calculation: 'minimum-detectable-effect', standardDeviation: 12, perGroup: 100 } },
    { name: 'power of a test of means', step: 'sample-size-calculator', params: { calculation: 'power-means', difference: 3, standardDeviation: 8, perGroup: 50 } },
    { name: 'turn a table of text around', step: 'transpose', params: {}, fixture: 'words' },
    { name: 'turn it around, the first column as headers', step: 'transpose', params: { firstColumnAsHeaders: true }, fixture: 'words' },
    { name: 'make the headers a row', step: 'demote-header', params: {}, fixture: 'words' },
    { name: 'split into train, validation and test', step: 'split-dataset', params: { randomSeed: 7 }, fixture: 'series' },
    { name: 'split in order, 80/10/10', step: 'split-dataset', params: { splitMode: 'sequential', trainFraction: 0.8, valFraction: 0.1 }, fixture: 'series' },
    { name: 'split by rows, random', step: 'row-split', params: { mode: 'random', seed: 3 }, fixture: 'series' },
    { name: 'a survival curve', step: 'kaplan-meier', params: { durationColumn: ['dur'], eventColumn: ['ev'] }, fixture: 'series' },
    { name: 'a survival curve by group, the event as 0 and 1', step: 'kaplan-meier', params: { durationColumn: ['dur'], eventColumn: ['evn'], groupColumn: ['grp'] }, fixture: 'series' },
    { name: 'magnitude of three channels', step: 'signal-magnitude', params: { columns: ['ax', 'ay', 'az'], outputColumn: 'size' }, fixture: 'series' },
    { name: 'magnitude with the average taken out of each session', step: 'signal-magnitude', params: { columns: ['ax', 'ay', 'az'], removeMean: true, sessionColumn: ['session'], outputColumn: 'm3' }, fixture: 'series' },
    { name: 'distance between two places', step: 'geo-calculate', params: { operation: 'distance', latColumn: 'lat', lonColumn: 'lon', lat2Column: 'lat2', lon2Column: 'lon2', unit: 'mi' }, fixture: 'series' },
    { name: 'distance from a fixed place, in metres', step: 'geo-calculate', params: { operation: 'distance', latColumn: 'lat', lonColumn: 'lon', fixedLat: 51.5, fixedLon: -0.12, unit: 'm', outputName: 'metres' }, fixture: 'series' },
    { name: 'bearing to a place', step: 'geo-calculate', params: { operation: 'bearing', latColumn: 'lat', lonColumn: 'lon', lat2Column: 'lat2', lon2Column: 'lon2' }, fixture: 'series' },
    { name: 'map positions to web mercator', step: 'geo-calculate', params: { operation: 'mercator', latColumn: 'lat', lonColumn: 'lon' }, fixture: 'series' },
    { name: 'hash text into buckets', step: 'hashing-encode', params: { columns: ['city', 'code'], numBits: 4 } },
    { name: 'under-sample to the smallest class', step: 'random-undersample', params: { _targetColumn: 'city', randomSeed: 5 } },
    { name: 'over-sample to the largest class', step: 'random-oversample', params: { _targetColumn: 'city', randomSeed: 5 } },
    { name: 'dates into parts', step: 'extract-date-parts', params: { columns: ['day', 'at'], components: ['year', 'quarter', 'month', 'week', 'day', 'weekday', 'weekday_name', 'month_name', 'is_weekend', 'hour', 'minute'] }, fixture: 'moments', pandas: false },
    { name: 'dates into parts, the dates removed', step: 'extract-date-parts', params: { components: ['year', 'month', 'day'], removeOriginal: true }, fixture: 'moments', pandas: false },
    { name: 'fill empty dates down', step: 'fill-datetime', params: { direction: 'forward' }, fixture: 'moments', pandas: false },
    { name: 'fill empty dates up', step: 'fill-datetime', params: { direction: 'backward', columns: ['day'] }, fixture: 'moments', pandas: false },
    { name: 'sessions by user, a 30 minute gap', step: 'sessionize', params: { userColumns: ['who'], timeColumn: ['at'], gap: 30, unit: 'minutes' }, fixture: 'moments', pandas: false },
    { name: 'one row for each day between two dates', step: 'expand-rows', params: { mode: 'dates', startColumn: 'day', endColumn: 'day2', unit: 'day' }, fixture: 'moments', pandas: false },
    { name: 'one row for each count', step: 'expand-rows', params: { mode: 'count', countColumn: 'qty' }, fixture: 'series' },
    { name: 'lorenz curve', step: 'lorenz-curve', params: { valueColumn: ['amt'], output: 'curve' }, fixture: 'series' },
    { name: 'lorenz curve, summary', step: 'lorenz-curve', params: { valueColumn: ['amt'], output: 'summary' }, fixture: 'series' },
    { name: 'correlations of the number columns', step: 'correlation-matrix', params: { columns: ['amt', 'qty', 'ax', 'ay'] }, fixture: 'series' },
    { name: 'adjust p-values (Holm)', step: 'adjust-p-values', params: { pColumn: 'p', method: 'holm', alpha: 0.05 }, fixture: 'series' },
    { name: 'adjust p-values (Benjamini-Hochberg)', step: 'adjust-p-values', params: { pColumn: 'p', method: 'benjamini-hochberg', alpha: 0.1 }, fixture: 'series' },
    { name: 'flag outliers by z-score', step: 'outlier-flag', params: { method: 'zscore', mode: 'flag', threshold: 1.5, columns: ['amt', 'ax'] }, fixture: 'series' },
    { name: 'remove outliers by IQR', step: 'outlier-flag', params: { method: 'iqr', mode: 'remove', threshold: 1.5, columns: ['amt', 'ay'] }, fixture: 'series' },
    { name: 'cap outliers by z-score', step: 'outlier-treatment', params: { method: 'z_score', zThreshold: 1.5, action: 'cap_values', columns: ['amt', 'ax'] }, fixture: 'series' },
    { name: 'winsorize outliers', step: 'outlier-treatment', params: { method: 'percentile_winsorize', winsorizeLowerPct: 5, winsorizeUpperPct: 95, action: 'remove_rows', columns: ['ax'] }, fixture: 'series' },
    { name: 'encode a column by the mean of the target', step: 'target-encode', params: { columns: ['grp', 'session'], _targetColumn: 'amt', smoothingK: 5 }, fixture: 'series' },
    { name: 'encode a column by weight of evidence', step: 'woe-encode', params: { columns: ['grp', 'who'], _targetColumn: 'y' }, fixture: 'series' },
    { name: 'powers and products of two numbers', step: 'polynomial-features', params: { columns: ['ax', 'ay'], degree: 2 }, fixture: 'series' },
    { name: 'powers of three numbers, products only', step: 'polynomial-features', params: { columns: ['ax', 'ay', 'az'], degree: 3, interactionOnly: true, maxFeatures: 20 }, fixture: 'series' },
    { name: 'check that nothing is empty', step: 'assert-not-null', params: { columns: ['amt', 'ax'] }, fixture: 'series' },
    { name: 'check that a column is unique', step: 'assert-unique', params: { columns: ['id'] }, fixture: 'series' },
    { name: 'check that a pair is unique', step: 'assert-unique', params: { columns: ['grp', 'qty'], compoundKey: true }, fixture: 'series' },
    { name: 'check that numbers are in a range', step: 'assert-range', params: { columns: ['amt', 'ax'], min: -5, max: 40, inclusive: true }, fixture: 'series' },
    { name: 'a random sample of five', step: 'sample-rows', params: { method: 'random', sizeBy: 'count', count: 5, seed: 3 }, fixture: 'series' },
    { name: 'the first ten rows as a sample', step: 'sample-rows', params: { method: 'first', sizeBy: 'count', count: 10 }, fixture: 'series' },
    { name: 'a column of numbers', step: 'generate-sequence', params: { kind: 'numbers', columnName: 'n', start: 1, stop: 20, step: 3 } },
    { name: 'a column of dates', step: 'generate-sequence', params: { kind: 'dates', columnName: 'd', startDate: '2024-01-29', endDate: '2024-04-02', unit: 'week' } },
    { name: 'a table from a description', step: 'create-table', params: { columns: 'a: text\nb: whole number\nc: number\nd: true/false\ne: date', rows: 3 } },
    { name: 'two custom columns', step: 'derive-columns', params: { formulas: 'double = [amount] * 2\nquad = [double] * 2' } },
    { name: 'replace cells that are not numbers', step: 'replace-errors', params: { columns: ['note'], as: 'number', replaceWith: 'N/A' } },
    { name: 'interpolate linearly, edges carried on', step: 'interpolate-numeric', params: { method: 'linear', edges: 'extrapolate' }, fixture: 'gaps' },
    { name: 'interpolate linearly, edges left empty', step: 'interpolate-numeric', params: { method: 'linear', edges: 'empty', columns: ['a'] }, fixture: 'gaps' },
    { name: 'interpolate by a curve through three points', step: 'interpolate-numeric', params: { method: 'quadratic', edges: 'empty' }, fixture: 'gaps' },
    { name: 'interpolate by a curve, edges carried on', step: 'interpolate-numeric', params: { method: 'quadratic', edges: 'extrapolate', columns: ['b'] }, fixture: 'gaps' },
    { name: 'address to a whole number', step: 'ip-convert', params: { column: 'ip', direction: 'to-int' }, fixture: 'addresses' },
    { name: 'address to a whole number, in a new column', step: 'ip-convert', params: { column: 'ip', direction: 'to-int', newColumnName: 'as_number' }, fixture: 'addresses' },
    { name: 'address to a whole number, the direction left out', step: 'ip-convert', params: { column: 'ip' }, fixture: 'addresses' },
    { name: 'whole number to an address', step: 'ip-convert', params: { column: 'n', direction: 'to-string', newColumnName: 'address' }, fixture: 'addresses' },
    { name: 'address to a whole number, in a table the fold does not take', step: 'ip-convert', params: { column: 'ip', direction: 'to-int' }, fixture: 'addresses2', inMemory: true },
    { name: 'whole number written as text to an address', step: 'ip-convert', params: { column: 'm', direction: 'to-string' }, fixture: 'addresses2', inMemory: true },
    { name: 'filter by criteria: a number', step: 'advanced-filter', params: { criteria: 'amount > 5' } },
    { name: 'filter by criteria: a word, or a wildcard', step: 'advanced-filter', params: { criteria: 'city = lahore\ncity = *ach*' } },
    { name: 'filter by criteria: two tests in a row, no repeats', step: 'advanced-filter', params: { criteria: 'city = Karachi; qty >= 1\ncity = Zurich', uniqueOnly: true, keepColumns: ['city', 'qty'] } },
    { name: 'add a row', step: 'add-rows', params: { rows: [{ values: { id: 100, name: 'zed', amount: 1.5, qty: 9 } }] } },
    { name: 'format a column (a display setting: the values stay)', step: 'format-column', params: { column: 'code', formatKind: 'text' } },
    { name: 'add the file and line of each row', step: 'add-row-origin', params: { source: 'sales.csv' } },
    { name: 'add the file and line, first line 1, other names', step: 'add-row-origin', params: { source: 'x', fileColumn: 'from', lineColumn: 'row', firstLine: 1 } },
    { name: 'add the line only', step: 'add-row-origin', params: { source: 'x', fileColumn: '', lineColumn: 'row', firstLine: 10 } },
    { name: 'time between dates in days', step: 'date-difference', params: { startColumn: ['start'], endColumn: ['finish'], unit: 'day' }, fixture: 'timeline', pandas: false },
    { name: 'time between dates in hours and minutes', step: 'date-difference', params: { startColumn: ['start'], endColumn: ['finish'], unit: 'hour', outputName: 'hours' }, fixture: 'timeline', pandas: false },
    { name: 'time between dates in whole months', step: 'date-difference', params: { startColumn: ['start'], endColumn: ['finish'], unit: 'month' }, fixture: 'timeline', pandas: false },
    { name: 'time between dates in calendar months', step: 'date-difference', params: { startColumn: ['start'], endColumn: ['finish'], unit: 'month', monthCount: 'calendar' }, fixture: 'timeline', pandas: false },
    { name: 'time between dates in years, the other way round', step: 'date-difference', params: { startColumn: ['finish'], endColumn: ['start'], unit: 'year' }, fixture: 'timeline', pandas: false },
    { name: 'web address: every part', step: 'url-parse', params: { column: 'link', extract: ['hostname', 'pathname', 'protocol', 'port', 'search', 'hash', 'origin'] }, fixture: 'links' },
    { name: 'web address: the host and two query values', step: 'url-parse', params: { column: 'link', extract: ['hostname', 'param:x', 'param:utm_source'] }, fixture: 'links' },
    { name: 'as-of join: the last row not after each time', step: 'as-of-join', params: { leftTimestampColumn: 'at', rightDatasetSnapshot: QUOTES, rightTimestampColumn: 'ts', rightColumns: ['price', 'label'] }, fixture: 'ticks', pandas: false },
    { name: 'as-of join: within a day', step: 'as-of-join', params: { leftTimestampColumn: 'at', rightDatasetSnapshot: QUOTES, rightTimestampColumn: 'ts', rightColumns: ['price'], tolerance: 86400000 }, fixture: 'ticks', pandas: false },
    { name: 'pivot: sum of sales by region and quarter', step: 'pivot', params: { indexColumn: 'region', pivotColumn: 'quarter', valueColumn: 'sales', aggFn: 'sum' }, fixture: 'sales' },
    { name: 'pivot: average, empty places as 0', step: 'pivot', params: { indexColumn: 'region', pivotColumn: 'quarter', valueColumn: 'sales', aggFn: 'mean', fillValue: '0' }, fixture: 'sales' },
    { name: 'pivot: largest units', step: 'pivot', params: { indexColumn: 'region', pivotColumn: 'quarter', valueColumn: 'units', aggFn: 'max' }, fixture: 'sales' },
    { name: 'pivot: count of notes, filled with 0', step: 'pivot', params: { indexColumn: 'region', pivotColumn: 'quarter', valueColumn: 'note', aggFn: 'count', fillValue: '0' }, fixture: 'sales' },
    // The text steps that give each cell its answer from that cell alone (docs/mvs/decisions.md D-56): the step's own code is run on the distinct texts and the answers go into the query.
    { name: 'stem the words of a review', step: 'stem', params: { column: 'review' }, fixture: 'texts' },
    { name: 'stem, the simple algorithm, as a list', step: 'stem', params: { column: 'review', algorithm: 'simple', outputFormat: 'array-json' }, fixture: 'texts' },
    { name: 'stem the strings of a list written in a cell', step: 'stem', params: { column: 'review', algorithm: 'simple' }, fixture: 'texts' },
    { name: 'the number of a code, by a pattern', step: 'regex-extract', params: { column: 'tag', pattern: '([A-Za-z])-(\\d+)', groupIndex: 2, newColumnName: 'number' }, fixture: 'texts' },
    { name: 'the letter of a code, the code removed', step: 'regex-extract', params: { column: 'tag', pattern: '^([a-z])-', flags: 'i', groupIndex: 1, newColumnName: 'letter', removeOriginal: true }, fixture: 'texts' },
    { name: 'tokens by hashing', step: 'tokenize', params: { column: 'review', scheme: 'wordpiece-hashing', vocabSize: 100, sequenceLength: 6 }, fixture: 'texts' },
    { name: 'tokens by words of the table', step: 'tokenize', params: { column: 'review', scheme: 'whitespace', vocabSize: 20, sequenceLength: 5, newColumnName: 'ids' }, fixture: 'texts' },
    { name: 'tokens by characters, the code removed', step: 'tokenize', params: { column: 'tag', scheme: 'character', vocabSize: 50, sequenceLength: 8, removeOriginal: true, newColumnName: 'chars' }, fixture: 'texts' },
    { name: 'text tokens, stemmed, without short words', step: 'text-tokens', params: { column: 'review', language: 'en', stem: true, minLength: 3 }, fixture: 'texts' },
    { name: 'language of each text', step: 'detect-language', params: { column: 'review' }, fixture: 'texts' },
    { name: 'sentiment of each text', step: 'score-sentiment', params: { column: 'review', outputName: 'mood' }, fixture: 'texts' },
    { name: 'a Soundex code beside every text column', step: 'phonetic-fingerprint', params: { algorithm: 'soundex', mode: 'add-column' }, fixture: 'texts' },
    { name: 'a Soundex code beside the place', step: 'phonetic-fingerprint', params: { algorithm: 'soundex', mode: 'add-column', columns: ['place'] }, fixture: 'texts' },
    // A step that stays in memory with these settings is still held to PrepFlow's Python (`inMemory`): the spellings that sound alike turned into the commonest.
    { name: 'places that sound alike, turned into the commonest', step: 'phonetic-fingerprint', params: { algorithm: 'soundex', mode: 'cluster', columns: ['place'] }, fixture: 'texts', inMemory: true },
    { name: 'correct the place against a list', step: 'dictionary-replace', params: { columns: ['place'], source: 'list', dictionary: 'Paris\nLahore\nKarachi', maxDistance: 1, reportColumn: 'fixes' }, fixture: 'texts' },
    { name: 'correct the place against the places seen twice', step: 'dictionary-replace', params: { columns: ['place'], source: 'column', dictionaryColumn: 'place', minCount: 2 }, fixture: 'texts' },
    { name: 'correct the words of a review against a list', step: 'dictionary-replace', params: { columns: ['review'], source: 'list', level: 'word', dictionary: 'running\nhappily\nterrible\nproduct', maxDistance: 2, reportColumn: 'fixes' }, fixture: 'texts' },
    { name: 'the key phrases of each review', step: 'extract-keywords', params: { column: 'review', method: 'rake', output: 'rows', top: 3 }, fixture: 'texts' },
    { name: 'people, places and amounts found in a review', step: 'tag-text', params: { column: 'review', operation: 'entities' }, fixture: 'texts' },
    { name: 'parts of speech of a review', step: 'tag-text', params: { column: 'review', operation: 'pos', outputName: 'pos' }, fixture: 'texts' },
    { name: 'phrases from a dictionary, labelled', step: 'tag-text', params: { column: 'review', operation: 'dictionary', dictionary: 'machine learning = TOPIC\nparis = CITY' }, fixture: 'texts' },
    { name: 'pivot: the first note, a word for empty places', step: 'pivot', params: { indexColumn: 'quarter', pivotColumn: 'region', valueColumn: 'note', aggFn: 'first', fillValue: 'n/a' }, fixture: 'sales' },
    // A saved recipe run in place folds when every step of it folds: the steps one after the other, a step switched off skipped, the values given to its parameters put in, a recipe inside a recipe.
    { name: 'a saved recipe: keep the positive amounts, double them, turn the rows round', step: 'use-recipe', params: { recipe: { id: 'r1', name: 'Tidy', steps: [{ id: 'a', transformId: 'filter-rows', enabled: true, params: { conditions: [{ column: 'amount', operator: 'gt', value: '0' }], logic: 'AND', action: 'keep' } }, { id: 'b', transformId: 'derive-column', enabled: true, params: { outputName: 'double', formulaExpression: '[amount] * 2' } }, { id: 'c', transformId: 'reverse-rows', enabled: true, params: {} }] } } },
    { name: 'a saved recipe with a parameter and a step switched off', step: 'use-recipe', params: { recipe: { id: 'r2', name: 'Bigger', steps: [{ id: 'a', transformId: 'filter-rows', enabled: true, params: { conditions: [{ column: 'qty', operator: 'gt', value: '{{minimum}}' }], logic: 'AND', action: 'keep' } }, { id: 'b', transformId: 'derive-column', enabled: false, params: { outputName: 'never', formulaExpression: '[qty] + 1' } }, { id: 'c', transformId: 'index-column', enabled: true, params: {} }], parameters: [{ name: 'minimum', type: 'string', default: '1' }], values: { minimum: '2' }, follow: 'latest' } } },
    { name: 'a saved recipe inside a saved recipe', step: 'use-recipe', params: { recipe: { id: 'r3', name: 'Outer', steps: [{ id: 'a', transformId: 'use-recipe', enabled: true, params: { recipe: { id: 'r4', name: 'Inner', steps: [{ id: 'x', transformId: 'derive-column', enabled: true, params: { outputName: 'total', formulaExpression: '[amount] * [qty]' } }] } } }, { id: 'b', transformId: 'filter-rows', enabled: true, params: { conditions: [{ column: 'total', operator: 'gt', value: '10' }], logic: 'AND', action: 'keep' } }] } } },
    // Steps that turn the table into a report from the few columns they read (docs/mvs/decisions.md D-58, foldReport.ts): the columns are read, the step's own code is run on them and the report goes into the query as values.
    { name: 'descriptive statistics of three columns', step: 'describe-statistics', params: { columns: ['amt', 'qty', 'dur'] }, fixture: 'series' },
    // With no column named the step counts a column of true and false as a number column (its statistics all empty), which the Data Hub's generated pandas leaves out: this case, whose table has such a column, is held to the step and the SQL only.
    { name: 'descriptive statistics of every number column, one row each, a 90% level', step: 'describe-statistics', params: { columns: [], layout: 'columns-down', confidence: 0.9 }, fixture: 'series', pandas: false },
    { name: 'descriptive statistics of every number column of a table with none of true and false', step: 'describe-statistics', params: { columns: [] }, fixture: 'sales' },
    { name: 'a t-test of two columns', step: 'statistical-test', params: { test: 't-test-welch', valueColumn: ['amt'], secondColumn: ['dur'] }, fixture: 'series' },
    { name: 'one-way analysis of variance by group', step: 'statistical-test', params: { test: 'anova-one-way', valueColumn: ['amt'], groupColumn: ['grp'] }, fixture: 'series' },
    { name: 'a chi-square test of two kinds of text', step: 'statistical-test', params: { test: 'chi-square-independence', valueColumn: ['grp'], secondColumn: ['who'] }, fixture: 'series' },
    { name: 'regression coefficients', step: 'regression-analysis', params: { targetColumn: ['amt'], featureColumns: ['dur', 'ax'], output: 'coefficients' }, fixture: 'series' },
    { name: 'regression summary', step: 'regression-analysis', params: { targetColumn: ['amt'], featureColumns: ['dur', 'ax'], output: 'summary' }, fixture: 'series' },
    { name: 'regression with the fitted columns written into the table', step: 'regression-analysis', params: { targetColumn: ['amt'], featureColumns: ['dur'], output: 'predictions' }, fixture: 'series' },
    { name: 'which distribution a column looks like', step: 'fit-distribution', params: { valueColumn: ['dur'] }, fixture: 'series' },
    { name: 'the points of a Q-Q plot', step: 'fit-distribution', params: { valueColumn: ['dur'], output: 'qq', distribution: 'best' }, fixture: 'series' },
    { name: 'a bootstrap interval for the median', step: 'bootstrap-interval', params: { valueColumn: ['amt'], statistic: 'median', resamples: 300, seed: 5 }, fixture: 'series' },
    { name: 'autocorrelation of a series', step: 'autocorrelation', params: { column: ['ax'], lags: 6 }, fixture: 'series' },
    { name: 'a straight-line forecast', step: 'forecast-series', params: { valueColumn: ['ax'], horizon: 4, method: 'linear' }, fixture: 'series' },
    { name: 'a smoothing forecast, how well it fits', step: 'forecast-series', params: { valueColumn: ['ax'], horizon: 4, seasonLength: 3, output: 'accuracy' }, fixture: 'series' },
    { name: 'how many clusters, k-means', step: 'cluster-quality', params: { columns: ['ax', 'ay', 'az'], kMin: 2, kMax: 4, seed: 1, restarts: 3 }, fixture: 'series' },
    { name: 'how many clusters, over every number column', step: 'cluster-quality', params: { columns: [], algorithm: 'hierarchical', kMin: 2, kMax: 3, seed: 1 }, fixture: 'series' },
    { name: 'the spectrum of two channels, the sessions by their usual column', step: 'signal-spectrum', params: { columns: ['ax', 'ay'], sampleRateHz: 20, segmentSamples: 8 }, fixture: 'series' },
    { name: 'a spectrogram of a channel', step: 'signal-spectrogram', params: { columns: ['ax'], sampleRateHz: 20, segmentSamples: 8, overlap: 0.5 }, fixture: 'series' },
    { name: 'window features of two channels', step: 'signal-window-features', params: { columns: ['ax', 'ay'], sampleRateHz: 20, windowSeconds: 0.5, hopSeconds: 0.25, features: ['mean', 'std'] }, fixture: 'series' },
    { name: 'the best mix under three limits', step: 'linear-solver', params: { variableColumns: ['a', 'b'], senseColumn: ['sign'], limitColumn: ['limit'], objective: [3, 2] }, fixture: 'constraints' },
    { name: 'which limits bind', step: 'linear-solver', params: { variableColumns: ['a', 'b'], senseColumn: ['sign'], limitColumn: ['limit'], objective: [3, 2], report: 'constraints' }, fixture: 'constraints' },
    { name: 'centralities of a graph', step: 'graph-analysis', params: { sourceColumn: ['src'], targetColumn: ['dst'], weightColumn: ['w'] }, fixture: 'ties' },
    { name: 'routes from a node', step: 'shortest-paths', params: { sourceColumn: ['src'], targetColumn: ['dst'], from: 'a', directed: true }, fixture: 'ties' },
    { name: 'items bought together', step: 'association-rules', params: { mode: 'baskets', transactionColumn: ['basket'], itemColumn: ['item'], minSupport: 0.1 }, fixture: 'baskets' },
    { name: 'sequences in an order', step: 'association-rules', params: { mode: 'sequences', transactionColumn: ['basket'], itemColumn: ['item'], orderColumn: ['pos'], minSupport: 0.1 }, fixture: 'baskets' },
    { name: 'the step from each page to the next', step: 'event-paths', params: { sessionColumn: ['session'], timeColumn: ['ts'], eventColumn: ['page'] }, fixture: 'clicks' },
    { name: 'windows of a minute for each visit', step: 'event-windows', params: { timeColumn: ['ts'], keyColumns: ['session'], unit: 'seconds', size: 60, valueColumns: ['amount'], functions: ['sum', 'max'] }, fixture: 'clicks' },
    { name: 'the words of each topic', step: 'topic-model', params: { column: ['review'], topics: 2, words: 3, seed: 5, iterations: 30, minCount: 1, output: 'terms' }, fixture: 'texts' },
    { name: 'the topic of each text, written into the table', step: 'topic-model', params: { column: ['review'], topics: 2, seed: 5, iterations: 30, minCount: 1 }, fixture: 'texts' },
    // Steps that keep every row and write columns into the table (D-59, foldReport.ts `keepsRows`): the step's own code runs on the columns it reads, and the columns it added or changed are joined back onto
    // the table by the rows' own order. A recording is given as its rate here (the `series` table has the sessions A, B, C one row in three and no time column).
    { name: 'remove a straight-line drift from a channel', step: 'signal-detrend', params: { columns: ['ax'], sampleRateHz: 20 }, fixture: 'series' },
    { name: 'calibrate two channels, written over', step: 'signal-calibrate', params: { columns: ['ax', 'ay'], gain: 0.5, offset: 2, output: 'replace', sampleRateHz: 20 }, fixture: 'series' },
    { name: 'a low-pass filter, forward and back', step: 'signal-filter', params: { columns: ['ax'], kind: 'lowpass', cutoffHz: 4, order: 2, sampleRateHz: 20 }, fixture: 'series' },
    { name: 'a moving average of a channel with an empty cell', step: 'signal-smooth', params: { columns: ['ay'], windowSamples: 3, sampleRateHz: 20 }, fixture: 'series' },
    { name: 'remove spikes from a channel, with the marks', step: 'signal-despike', params: { columns: ['ax'], windowSamples: 3, sigmas: 2, sampleRateHz: 20 }, fixture: 'series' },
    { name: 'the envelope of a channel', step: 'signal-envelope', params: { columns: ['ax'], method: 'rms', windowSamples: 3, sampleRateHz: 20 }, fixture: 'series' },
    { name: 'the peaks of a channel', step: 'signal-peaks', params: { columns: ['ax'], sampleRateHz: 20 }, fixture: 'series' },
    { name: 'a series split into trend, season and remainder', step: 'decompose-series', params: { column: ['ax'], period: 4, method: 'classical' }, fixture: 'series' },
    { name: 'where the level of a series shifts', step: 'detect-changepoints', params: { column: ['ax'], minSize: 4 }, fixture: 'series' },
    { name: 'fill a column of numbers down from its first cells', step: 'fill-series', params: { column: 'amt', seedRows: 2 }, fixture: 'series' },
    { name: 'the nearest text and the near-duplicate groups', step: 'text-similarity', params: { column: ['review'], threshold: 0.4 }, fixture: 'texts' },
    { name: 'empty cells filled from the nearest rows', step: 'impute-model', params: { columns: ['amt', 'dur'], predictors: ['qty', 'ax'], neighbors: 3 }, fixture: 'series' },
    { name: 'empty cells filled by a straight line', step: 'impute-model', params: { columns: ['dur'], method: 'regression', predictors: ['qty', 'ax', 'az'] }, fixture: 'series' },
    { name: 'the discount that reaches a total', step: 'goal-seek', params: { formula: 'SUM([ax]) * (1 - u) + SUM([az])', variable: 'u', target: 5, guess: 0.1 }, fixture: 'series' },
    { name: 'a what-if table of one input', step: 'what-if-table', params: { formula: 'AVG([ax]) * q + SUM([az])', variable: 'q', values: [1, 2, 3] }, fixture: 'series' },
    { name: 'drift against the table the reference was learned from', step: 'drift-detection', params: { columns: ['ax', 'ay'], bins: 6, threshold: 0.2 }, fixture: 'series' },
    // Text read as numbers (D-60, foldReport.ts, the same kind of fold): written over the column, or beside it; a date is left to the step in memory. The `numbers` table has text that is and is not a number.
    { name: 'text read as numbers, written over', step: 'parse-values', params: { columns: ['code'] }, fixture: 'numbers' },
    { name: 'text read as numbers, in new columns beside the ones read', step: 'parse-values', params: { columns: ['code', 'thousands'], suffix: '_num', decimal: '.' }, fixture: 'numbers' },
    { name: 'text that cannot be read stays as it was', step: 'parse-values', params: { columns: ['code'], onFailure: 'keep' }, fixture: 'numbers' },
    // Dates as a fold's result (D-65): the dates the step reads are written into the query as the dates they are (DATE when every one is a whole day, else TIMESTAMP); a text that is no date is empty.
    { name: 'dates are read, a text that is no date is empty', step: 'parse-values', params: { columns: ['code'], kind: 'date' }, fixture: 'numbers', pandas: false },
    { name: 'days and moments written as text are read as dates, written over', step: 'parse-values', params: { columns: ['start', 'finish'], kind: 'date' }, fixture: 'timeline', pandas: false },
    { name: 'dates read into new columns beside the text', step: 'parse-values', params: { columns: ['start'], kind: 'date', suffix: '_date' }, fixture: 'timeline', pandas: false },
    // What a reference table says of each row by its key (D-60): the reference is in the step's settings, so these cases are not run through pandas (the JSON of the cases would hold a typed array).
    { name: 'the sum and count of a reference table by key', step: 'relational-features', params: { joinKey: 'who', aggregations: [REFERENCE('sum', 'total', 'orders_total'), REFERENCE('count', 'total', 'orders')] }, fixture: 'series', pandas: false },
    { name: 'the mean and the number of kinds', step: 'relational-features', params: { joinKey: 'grp', aggregations: [REFERENCE('mean', 'items', 'mean_items', 'grp'), REFERENCE('nunique', 'items', 'kinds', 'grp')] }, fixture: 'series', pandas: false },
    // Steps that learn from the rows of the train split (D-60, foldReport.ts `fitsOnTrainRows`): with no `split` column in the table they learn from every row, which the live proof of the folder covers with a split.
    { name: 'k-means over two channels', step: 'cluster-rows', params: { columns: ['ax', 'az'], k: 3 }, fixture: 'series' },
    { name: 'a hierarchical clustering', step: 'cluster-rows', params: { columns: ['ax', 'az'], algorithm: 'hierarchical', k: 3 }, fixture: 'series' },
    { name: 'the rows that do not fit the rest, by an isolation forest', step: 'detect-anomalies', params: { columns: ['ax', 'ay', 'az'] }, fixture: 'series' },
    { name: 'the rows farthest from the rest, by Mahalanobis distance', step: 'detect-anomalies', params: { columns: ['ax', 'az', 'qty'], method: 'mahalanobis', contamination: 0.1 }, fixture: 'series' },
    // PrepFlow's Python runtime writes the components pca_1, pca_2 (the step's own code: pca_0, pca_1), fills an empty cell with the median (the step: the mean) and does not scale, so it is not held to this case.
    { name: 'principal components of three columns', step: 'pca', params: { columns: ['ax', 'az', 'qty'], nComponents: 2, scale: true }, fixture: 'series', prepflowPython: false },
    { name: 'a projection that separates the classes', step: 'project-rows', params: { method: 'lda', target: ['y'], columns: ['ax', 'az'], components: 1 }, fixture: 'series' },
    { name: 'the columns that hardly vary or are mostly empty, taken out', step: 'select-features', params: { method: 'missing', columns: ['amt', 'dur', 'p', 'ax'], threshold: 0.05 }, fixture: 'series' },
    { name: 'the two columns that best tell the classes apart', step: 'select-features', params: { method: 'anova', target: ['y'], columns: ['ax', 'az', 'qty'], keepTop: 2 }, fixture: 'series' },
    { name: 'IF-THEN rules for the session', step: 'learn-rules', params: { target: ['session'], columns: ['ax', 'az'] }, fixture: 'series' },
    { name: 'resample to weeks, a count and a group', step: 'resample-series', params: { dateColumn: ['day'], period: 'week', aggregations: [{ column: 'id', function: 'count', outputName: 'rows' }], groupByColumns: ['who'] }, fixture: 'moments', pandas: false },
    // Steps that read the whole table and give a table of another shape (D-61, foldReport.ts): the step's own code runs on the table and its result goes into the query as values.
    { name: 'the second row becomes the names of the columns', step: 'promote-header', params: { rowIndex: 1 }, fixture: 'words' },
    { name: 'the first row becomes the names, a name that repeats', step: 'promote-header', params: { rowIndex: 0 }, fixture: 'numbers' },
    { name: 'the rows of a person merged, the first that is filled in', step: 'merge-duplicates', params: { columns: ['city'] } },
    { name: 'merged by rules for some fields and the rows counted', step: 'merge-duplicates', params: { columns: ['city'], defaultRule: 'newest', orderColumn: ['id'], rules: { name: 'longest', amount: 'sum', note: 'most-common' }, countColumn: 'merged' } },
    { name: 'merged on two columns, the largest of the rest', step: 'merge-duplicates', params: { columns: ['name', 'city'], defaultRule: 'max' } },
    // Dates as a fold's result (D-65): a column of dates the step fills, merges, forecasts by or promotes is written as the dates it holds.
    { name: 'a column of days filled from the rows above it', step: 'fill-series', params: { column: 'day' }, fixture: 'calendar', pandas: false },
    { name: 'a column of moments filled from the rows above it', step: 'fill-series', params: { column: 'at' }, fixture: 'calendar', pandas: false },
    { name: 'rows with the same label merged, the dates of the first that has one', step: 'merge-duplicates', params: { columns: ['grp'] }, fixture: 'calendar', pandas: false },
    { name: 'a series forecast by a column of days', step: 'forecast-series', params: { valueColumn: 'v', timeColumn: 'day', horizon: 3, method: 'linear' }, fixture: 'calendar', pandas: false },
    { name: 'the first row of a table of dates becomes the names of the columns', step: 'promote-header', params: { rowIndex: 0 }, fixture: 'timeline', pandas: false },
    { name: 'a channel resampled to a lower regular rate', step: 'signal-resample', params: { columns: ['ax'], targetRateHz: 10, method: 'linear', sampleRateHz: 20 }, fixture: 'series' },
    { name: 'a channel with an empty cell resampled to a higher rate', step: 'signal-resample', params: { columns: ['ay'], targetRateHz: 40, method: 'linear', sampleRateHz: 20 }, fixture: 'series' },
    { name: 'JSON: the fields become columns and an array becomes rows', step: 'parse-structured', params: { column: ['payload'] }, fixture: 'payloads' },
    { name: 'JSON: an array becomes columns, the text kept', step: 'parse-structured', params: { column: ['payload'], arrays: 'columns', keepOriginal: true }, fixture: 'payloads' },
    { name: 'JSON: an array kept as JSON, an empty one gives no row', step: 'parse-structured', params: { column: ['payload'], arrays: 'json', keepEmpty: false, separator: '_' }, fixture: 'payloads' },
    { name: 'JSON: a part picked by a path', step: 'parse-structured', params: { column: ['payload'], path: '$.b' }, fixture: 'payloads' },
    { name: 'a record of the columns of each row', step: 'build-structured', params: { format: 'json', scope: 'row', columns: ['id', 'qty', 'amount'], outputName: 'rec' } },
    { name: 'every column of each row, as XML, indented', step: 'build-structured', params: { format: 'xml', scope: 'row', columns: [], outputName: 'doc', pretty: true } },
    { name: 'the whole table as one document', step: 'build-structured', params: { format: 'json', scope: 'table', columns: ['id', 'city'], outputName: 'all' } },
    { name: 'a list for each group', step: 'build-structured', params: { format: 'json', scope: 'group', groupBy: ['city'], columns: ['qty', 'amount'], outputName: 'rows' } },
    { name: 'the path, the depth and the levels of a tree, a parent that is not in the table', step: 'flatten-hierarchy', params: { idColumn: ['id'], parentColumn: ['parent'], labelColumn: ['name'] }, fixture: 'tree' },
    { name: 'a tree with another separator and prefix', step: 'flatten-hierarchy', params: { idColumn: ['id'], parentColumn: ['parent'], labelColumn: ['name'], separator: '/', levelPrefix: 'L' }, fixture: 'tree' },
    // PrepFlow's Python follows the steps for the two waveform steps since D-63 (it used scipy's polyphase resampling and spectrogram): linear interpolation and the step's own mel filters; the texts of numbers are compared number by number (scripts/parity/prep-pandas.py), as Python writes a whole number as 2.0.
    { name: 'waveforms at 44.1 kHz brought to 16 kHz', step: 'resample-waveform', params: { column: 'wave', sourceSampleRate: 44100, targetSampleRate: 16000 }, fixture: 'waves' },
    { name: 'waveforms brought up to a higher rate', step: 'resample-waveform', params: { column: 'wave', sourceSampleRate: 8000, targetSampleRate: 16000 }, fixture: 'waves' },
    { name: 'a quality score and a mark for each label', step: 'label-noise-diagnostics', params: { labelColumn: 'label', probabilityColumns: ['p_a', 'p_b'] }, fixture: 'labels' },
    // A recipe run on each group, its tables stacked or a value of each group on its rows: the recipe is in the step's settings, so these cases are not run through pandas.
    { name: 'the rows of each city that meet a condition, stacked', step: 'apply-per-group', params: { mode: 'group', groupColumns: ['city'], recipe: { id: 'r1', name: 'Keep', steps: [{ id: 'a', transformId: 'filter-rows', enabled: true, params: { conditions: [{ column: 'qty', operator: 'gt', value: '1' }], logic: 'AND', action: 'keep' } }] }, output: 'stack' }, pandas: false },
    { name: 'a value of each city on its rows', step: 'apply-per-group', params: { mode: 'group', groupColumns: ['city'], recipe: { id: 'r2', name: 'Double', steps: [{ id: 'a', transformId: 'derive-column', enabled: true, params: { outputName: 'dbl', formulaExpression: '[qty] * 2' } }] }, output: 'value', resultColumn: 'first_dbl' }, pandas: false },
    // Steps the graph hands to a worker, and the resamplers (D-62, foldReport.ts `inPage`): the step's own code runs in the page on a table small enough for it. The resamplers take the target as `_targetColumn`, which the graph puts in.
    // PrepFlow's Python runtime follows the steps for k-means and TF-IDF since D-63 (it used scikit-learn's KMeans, one `cluster` column, and TfidfVectorizer, its own tokens): the centres, the words and the weights are the step's.
    { name: 'k-means distances and a label, learned from every row', step: 'cluster-features', params: { columns: ['ax', 'az'], k: 3 }, fixture: 'series' },
    { name: 'k-means over every number column', step: 'cluster-features', params: { k: 4, maxIter: 30 }, fixture: 'series' },
    { name: 'TF-IDF of the reviews, scaled to length 1', step: 'tfidf-vectorize', params: { column: 'review', maxFeatures: 20 }, fixture: 'texts' },
    { name: 'TF-IDF with no damping or scaling', step: 'tfidf-vectorize', params: { column: 'review', maxFeatures: 12, sublinearTf: false, norm: 'none', outputPrefix: 'w' }, fixture: 'texts' },
    { name: 'the spellings of a place made one', step: 'fuzzy-cluster', params: { columns: ['place'], threshold: 2 }, fixture: 'texts' },
    { name: 'the spellings of every text column made one', step: 'fuzzy-cluster', params: { threshold: 1 }, fixture: 'texts' },
    { name: 'waveforms as log-mel spectrograms', step: 'mel-spectrogram', params: { column: 'wave', sampleRate: 16000, frameLength: 128, hopLength: 64, numMels: 10, fMax: 8000 }, fixture: 'waves' },
    // PrepFlow's Python runtime follows the steps for the resamplers, Data valuation and Label noise diagnostics (its SMOTE family used imbalanced-learn, which draws its own random numbers and keeps only the number columns, until D-63): the synthetic rows, the columns and the rows cleaned away are the step's.
    { name: 'SMOTE of the minority class', step: 'smote', params: { k: 3, targetRatio: 1, randomSeed: 7, _targetColumn: 'y' }, fixture: 'imbalanced' },
    { name: 'SMOTE of the train rows, the others as they were', step: 'smote', params: { k: 3, targetRatio: 0.8, randomSeed: 7, _targetColumn: 'y' }, fixture: 'imbalancedSplit' },
    { name: 'SMOTE then edited nearest neighbours', step: 'smote-enn', params: { k: 3, targetRatio: 1, ennK: 3, randomSeed: 7, _targetColumn: 'y' }, fixture: 'imbalanced' },
    { name: 'SMOTE then Tomek links, on the train rows', step: 'smote-tomek', params: { k: 3, targetRatio: 1, randomSeed: 7, _targetColumn: 'y' }, fixture: 'imbalancedSplit' },
    { name: 'NearMiss 1 keeps the majority rows nearest the minority', step: 'near-miss', params: { version: 1, n: 3, _targetColumn: 'y' }, fixture: 'imbalanced' },
    { name: 'NearMiss 2 on the train rows', step: 'near-miss', params: { version: 2, n: 3, _targetColumn: 'y' }, fixture: 'imbalancedSplit' },
    { name: 'a value for each row from its neighbours and its label', step: 'data-valuation', params: { k: 5, columns: ['a', 'b'], _targetColumn: 'y' }, fixture: 'imbalanced' },
    { name: 'a value for each row from the density of its neighbours', step: 'data-valuation', params: { k: 4 }, fixture: 'imbalanced' },
    // Automated Schema Discovery (D-63 and D-64, foldSchema.ts): a column the step gives another type is cast as the Data type step casts it, in SQL that the engine's own values are held to; a text of plain numbers is
    // cast to numbers, a code with leading zeros, true/false and words stay text. D-65: PrepFlow's Python runtime writes the step too (prep-pandas.py runs these cases through it, a text of every column read as text where the case says `allText`),
    // and a column the step calls a date is written as a date.
    { name: 'a text of plain numbers is cast to numbers; a code with leading zeros, a text of true and false and a word stay text', step: 'schema-discovery', params: {}, fixture: 'textNumbers' },
    { name: 'a code the settings call a whole number, a text of decimals called decimals', step: 'schema-discovery', params: { overrideTypes: { code: 'int64', n: 'float64' } }, fixture: 'textNumbers' },
    { name: 'a text of numbers with separators and spaces called a decimal number', step: 'schema-discovery', params: { overrideTypes: { thousands: 'float64' } }, fixture: 'separated' },
    { name: 'whole-number columns called decimals are cast, the others stay as they were', step: 'schema-discovery', params: {}, fixture: 'gaps' },
    { name: 'types given for columns that already have them', step: 'schema-discovery', params: { overrideTypes: { id: 'int64', a: 'float64' } }, fixture: 'gaps' },
    { name: 'columns of days and moments written as text are called dates', step: 'schema-discovery', params: {}, fixture: 'timeline' },
    { name: 'a column called a date by the settings', step: 'schema-discovery', params: { overrideTypes: { finish: 'datetime' } }, fixture: 'timeline' },
    { name: 'a column called a date whose texts are numbers: the numbers are no dates, so they become empty', step: 'schema-discovery', params: { overrideTypes: { count: 'datetime' } }, fixture: 'lookalikes' },
    { name: 'a column called a date whose texts are days, numbers and words: only the days stay', step: 'schema-discovery', params: { overrideTypes: { mixed: 'datetime' } }, fixture: 'lookalikes' },
    { name: 'a column of words with a number is kept as text, where a browser would place them as dates', step: 'schema-discovery', params: {}, fixture: 'lookalikes' },
    { name: 'a column of whole numbers called text, and one the settings call unknown', step: 'schema-discovery', params: { overrideTypes: { id: 'string', a: 'unknown' } }, fixture: 'gaps' },
    { name: 'columns the engine already holds as dates stay dates, the numbers beside them stay numbers', step: 'schema-discovery', params: {}, fixture: 'calendar', pandas: false },
    // Steps that read two tables or more (D-62, `with`): the step's own code runs on the tables and the report goes into the query as values.
    { name: 'the rows added, removed and changed between two versions of a table', step: 'compare-tables', params: { keyColumns: ['id'] }, fixture: 'older', with: ['newer'], pandas: false },
    { name: 'every row of two versions, the other way round, one column compared', step: 'compare-tables', params: { keyColumns: ['id'], show: 'all', secondIsNewer: false, compareColumns: ['qty'] }, fixture: 'older', with: ['newer'], pandas: false },
    { name: 'three tables of the same layout added up by the label in the first column', step: 'consolidate', params: { by: 'category', fn: 'sum' }, fixture: 'regionsA', with: ['regionsB', 'regionsC'], pandas: false },
    { name: 'tables averaged by position, the tables counted', step: 'consolidate', params: { by: 'position', fn: 'average', sourceColumnName: 'tables' }, fixture: 'regionsA', with: ['regionsB'], pandas: false },
    { name: 'what the orders say of each customer', step: 'blend-data', params: { keyPairs: [{ left: 'id', right: 'cust' }], aggregations: [{ column: 'amount', function: 'sum', outputName: 'spent' }, { column: '', function: 'count_all', outputName: 'orders' }, { column: 'note', function: 'count_distinct', outputName: 'notes' }] }, fixture: 'customers', with: ['orders'], pandas: false },
    { name: 'a dimension brought up to date, overwritten', step: 'scd-merge', params: { keyColumns: ['id'], scdType: '1' }, fixture: 'dimension', with: ['extract'], pandas: false },
    { name: 'a dimension with its history kept, the missing keys closed', step: 'scd-merge', params: { keyColumns: ['id'], scdType: '2', asOf: '2024-06-01', closeMissing: true, surrogateKeyColumn: 'sk' }, fixture: 'dimension', with: ['extract'], pandas: false },
    { name: 'the rows two tables describe in common', step: 'record-linkage', params: { fields: [{ left: 'name', right: 'full_name' }, { left: 'city', right: 'town' }, { left: 'born', right: 'dob' }] }, fixture: 'people', with: ['registry'], pandas: false },
    { name: 'the pairs of rows compared within a city', step: 'record-linkage', params: { fields: [{ left: 'name', right: 'full_name' }, { left: 'city', right: 'town' }], blockLeft: 'city', blockRight: 'town', keep: 'matches' }, fixture: 'people', with: ['registry'], pandas: false },
    { name: 'the coordinates of the place each row names, from a table of places and the built-in list', step: 'geocode-places', params: { cityColumn: 'city', countryColumn: 'country' }, fixture: 'homes', with: ['places'], pandas: false },
    { name: 'a place one letter wrong, no built-in list', step: 'geocode-places', params: { cityColumn: 'city', useBuiltIn: false, fuzzy: 1, outputName: 'g' }, fixture: 'homes', with: ['places'], pandas: false },
];
