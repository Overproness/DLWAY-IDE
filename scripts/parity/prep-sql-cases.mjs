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
export const FIXTURES = {
    series: seriesCsv(),
    moments: momentsCsv(),
    // Text only, with a repeat, an empty cell and a quote: for the steps that turn a table around.
    words: ['k,a,b', 'x,one,p', "y,,q'r", 'x,three,', ',four,t', 'z,six,v', ''].join('\n'),
    // Addresses written as four numbers and as one whole number, with an empty cell, a padded one and a cell that is no address.
    addresses: ['id,ip,n', '1,10.0.0.1,167772161', '2,192.168.1.255,3232236031', '3, 8.8.8.8 ,134744072', '4,,', '5,not an ip,7', '6,255.255.255.255,4294967295', '7,0.0.0.0,0', ''].join('\n'),
    // Addresses the fold does not take (a group that is no number, a short and a long address, spaces round a group) and whole numbers written as text (a leading number with letters after it, a sign, a decimal, past 32 bits): held to PrepFlow's Python only.
    addresses2: ['id,ip,m', '1,1.2.3,12abc', '2,1.2.3.4.5, 7', '3, 1 . 2 . 3 . 4 ,+5', '4,999.1.1.1,x', '5,a.b.c.d,', '6,01.002.3.4,3.9', '7,256.0.0.1,-1', '8,1.2.3.4,4294967296', '9,0.0.0.255,  ', ''].join('\n'),
    // Text that is and is not a number or a yes/no (spaces round it, thousands commas, an exponent, a sign, a bare point, a word), and decimals, for the Data type step.
    numbers: ['id,code,thousands,note,amount', '1,12,"1,234.50",yes,10.5', '2, 7 ,12,No,3', '3,A-1,0, Y ,', '4,"1,234",,maybe,-2', '5,,abc,,100', '6,1e3,"1 000",1,0.1', '7,-2.9,3.,0.0,3.333333', '8,  ,-0,on,7', '9,+5,"1,2,3",OFF,8', '10,.5,7,true,9', ''].join('\n'),
    // Gaps in numbers that run in order, for the steps that fill them from the rows around.
    gaps: ['id,a,b', ...[1, '', '', 4.5, 5, '', 9, 11, '', ''].map((v, i) => `${i + 1},${v},${i % 3 === 0 ? '' : (i * i) / 4}`), ''].join('\n'),
    // Dates written as text: a day in one cell and a day with a time in another, so the engine keeps the column as text (a column of days only is read as dates). One empty cell in each column, a span across a leap day, a month end and a year end.
    timeline: ['id,start,finish', '1,2024-01-05,2024-02-29', '2,2024-01-31,2024-01-07 08:30', '3,2023-12-31 23:59,2024-01-01', '4,,2024-03-01', '5,2024-03-10,', '6,2024-02-29,2025-02-28', '7,2024-05-15 10:00,2024-05-15 10:45', '8,2023-01-31,2023-04-30', '9,2024-12-31,2024-01-01', '10,2020-02-29 12:00,2024-02-28 12:01', ''].join('\n'),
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
    // A case may carry `prepflowPython: false` to say that PrepFlow's remote Python runtime writes the step another way than the JavaScript step; none does now. The nine steps the first run of these cases
    // found (Split dataset, Hashing encode, Polynomial features, the random samplers, the outlier steps, the target and weight-of-evidence encoders) were brought to the step's own result on 10 December
    // (docs/mvs/decisions.md D-47), and prep-pandas.py runs every case through the runtime.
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
];
