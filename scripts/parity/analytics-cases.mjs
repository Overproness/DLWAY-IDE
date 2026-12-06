// The cases of scripts/parity/analytics-golden.mjs (docs/native-port/05 step 3): for each exported function of the web's
// analytics folders, inputs a person's data would give it. `[module, function, ...arguments]`; the module is the file
// under the vendored `lib/` without `.ts`. Data are fixed (a seeded generator), so the golden file only changes when the
// web's code does.

let seed = 20261205;
/** A fixed pseudo-random number in [0, 1). */
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const normal = () => {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
};

const A = [2.5, 3.1, 4.7, 1.2, 5.5, 3.3, 2.2, 6.1, 4.4, 3.9];
const B = [3.0, 2.8, 5.1, 4.2, 6.3, 2.9, 3.7, 5.5];
const TIES = [1, 2, 2, 3, 3, 3, 4, 5, 5, 6];
const POSITIVE = [0.8, 1.9, 2.4, 3.3, 0.5, 4.1, 2.2, 1.7, 3.8, 2.9, 1.1, 5.6];
const SKEWED = Array.from({ length: 60 }, () => round(Math.exp(normal() * 0.6 + 1), 4));
const NORMALS = Array.from({ length: 80 }, () => round(10 + 2 * normal(), 4));
const XS = Array.from({ length: 40 }, (_, i) => i + 1);
const YS = XS.map((x) => round(3 + 1.7 * x + 4 * normal(), 3));
const PAIRS = { x: XS, y: YS };
const SPD = [
    [4, 1, 0.5],
    [1, 3, 0.2],
    [0.5, 0.2, 2],
];
const SQUARE = [
    [2, -1, 0, 3],
    [1, 3, 2, -2],
    [0, 1, 4, 1],
    [5, 0, -1, 2],
];
const DESIGN = XS.slice(0, 20).map((x, i) => [1, x, round(Math.sin(i) * 3, 3)]);
const DESIGN_Y = DESIGN.map(([, x, s]) => round(2 + 0.5 * x - 1.2 * s + normal() * 0.4, 3));
const COLLINEAR = XS.slice(0, 8).map((x) => [1, x, 2 * x]);
const UPPER = [
    [2, 1, -1],
    [0, 3, 2],
    [0, 0, 4],
];
const COVARIANCE = [
    [4, 2, 0.6, 0.1],
    [2, 3, 0.4, 0.2],
    [0.6, 0.4, 1, 0.05],
    [0.1, 0.2, 0.05, 0.5],
];
const SERIES = Array.from({ length: 48 }, (_, t) => round(20 + 0.4 * t + 5 * Math.sin((2 * Math.PI * t) / 12) + normal(), 3));
const GROUPS = [
    { name: 'north', values: [12.1, 13.4, 11.8, 12.9, 14.2] },
    { name: 'south', values: [15.2, 14.8, 16.1, 15.5] },
    { name: 'east', values: [11.2, 12.0, 10.9, 11.7, 12.3, 11.5] },
];
const TWO_WAY_ONE = [
    [[4.1], [5.2], [6.3]],
    [[3.9], [5.8], [6.1]],
    [[4.5], [5.1], [7.0]],
    [[4.0], [5.5], [6.6]],
];
const TWO_WAY_REPLICATED = [
    [[4.1, 4.4, 3.9], [5.2, 5.6, 5.0]],
    [[3.9, 4.2, 4.0], [5.8, 6.1, 5.7]],
    [[4.5, 4.8, 4.3], [5.1, 5.3, 4.9]],
];
const COUNTS = [
    [20, 15, 25],
    [30, 35, 15],
];
const TWO_BY_TWO = [
    [12, 5],
    [7, 16],
];

const grid = (fn, rows) => rows.map((args) => ['stats/distributions', fn, ...args]);


// ---- lib/text (docs/native-port/17 step A1): texts of many kinds, languages and scripts.
const TEXTS = [
    'I love this product! It works perfectly and the delivery was fast.',
    'Terrible service. The package arrived late and the box was damaged :(',
    "The battery isn't great, but the screen is AMAZING!!!",
    'Not bad at all, honestly. Kinda slow at times though?? 👍',
    'Dr. Smith arrived at 5 p.m. on Jan. 5th. He said the results were "very good".',
    'Contact us at help@example.com or visit https://example.com/faq (open 9:30-17:00).',
    'Prices rose 3.5% to $1,250.99 in 2024 — the third rise since March.',
    "We've been running, jumping and swimming; relational generalizations aren't easy.",
    'Der Hund ist nicht in dem Haus, aber die Katze schläft auf dem Sofa.',
    "Le service était très mauvais et je ne suis pas content de l'hôtel.",
    'El producto llegó rápido y funciona muy bien, ¡estoy feliz!',
    'Il prodotto è arrivato in ritardo ma la qualità è buona.',
    'O produto chegou rápido e é muito bom, recomendo.',
    'Het product is goed maar de levering was traag en ik ben niet blij.',
    'Det är en bra produkt och jag är nöjd med den.',
    'Jeg er ikke fornøyd med pakken, den kom for sent.',
    'Tämä tuote on hyvä ja olen tyytyväinen siihen.',
    'Это очень хороший продукт, и я доволен покупкой.',
    'Це дуже хороший продукт, і я задоволений покупкою.',
    '我们今天去北京大学参观了图书馆。这个产品非常好！',
    '東京で新しいレストランを見つけました。とても美味しかったです。',
    '이 제품은 정말 좋습니다. 배송도 빨랐어요.',
    'هذا المنتج جيد جدا وأنا سعيد به',
    'यह उत्पाद बहुत अच्छा है।',
    'Το προϊόν είναι πολύ καλό.',
    'המוצר הזה מצוין.',
    'สินค้านี้ดีมากและจัดส่งเร็ว',
    'THE CONSTRUCTOR WAS GREAT but the __proto__ field was broken',
    'the constructor called',
    '',
    '   ',
    '12345 67.8 1,000',
    "It's a can't-miss deal: don’t wait! ❤️ ❤ :) :-( <3",
    'Ünïcödé ŞTRÁNGE Ǆungla İstanbul ΣΟΦΟΣ ﬁnance',
];
/** The texts the desktop splits into words natively (not Chinese, Japanese or Thai: src-tauri text::tokenize::page_only). */
const SPACED = TEXTS.filter((t) => !/[\u3040-\u30ff\u3400-\u9fff\u0e00-\u0eff]/u.test(t));
const CORPUS = [
    'fast delivery and great price',
    'the delivery was late and the box was damaged',
    'great price, great quality, fast delivery',
    'refund requested because the item was damaged',
    'customer support never answered my refund request',
    'great quality and fast shipping',
    'the item was damaged in shipping',
    'support answered quickly and the refund arrived',
    'price is fair and quality is great',
    'late delivery, damaged box, no refund',
];
const CORPUS_LABELS = ['good', 'bad', 'good', 'bad', 'bad', 'good', 'bad', 'good', 'good', 'bad'];
const CORPUS_WORDS = CORPUS.map((t) => t.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !['the', 'and', 'was', 'for'].includes(w)));

// Pictures for lib/vision (docs/native-port/17 step A5), from their own generator so the data above stay as they are.
let pixelSeed = 77;
const pixel = () => ((pixelSeed = (pixelSeed * 1103515245 + 12345) % 2147483648) / 2147483648);
/** A grey picture: a slope, a bright square, noise, and some salt and pepper. */
const grayPicture = (width, height) => ({
    width,
    height,
    channels: 1,
    data: Array.from({ length: width * height }, (_, i) => {
        const x = i % width;
        const y = Math.floor(i / width);
        const r = pixel();
        if (r < 0.03) return 0;
        if (r > 0.97) return 255;
        const square = x > width / 3 && x < (2 * width) / 3 && y > height / 3 && y < (2 * height) / 3 ? 90 : 0;
        return Math.min(255, Math.round(40 + (120 * x) / width + square + 30 * pixel()));
    }),
});
/** A colour picture: three different planes and a varying alpha. */
const colourPicture = (width, height) => ({
    width,
    height,
    channels: 4,
    data: Array.from({ length: width * height * 4 }, (_, i) => {
        const p = Math.floor(i / 4);
        const x = p % width;
        const y = Math.floor(p / width);
        switch (i % 4) {
            case 0: return Math.round(255 * pixel());
            case 1: return Math.round((255 * x) / width);
            case 2: return (x - width / 2) ** 2 + (y - height / 2) ** 2 < 20 ? 230 : 20 + Math.round(40 * pixel());
            default: return 128 + Math.round(127 * pixel());
        }
    }),
});
const GRAY = grayPicture(23, 17);
const WIDE = grayPicture(40, 24);
const COLOUR = colourPicture(19, 13);
const TINY = grayPicture(3, 2);
const ONE = colourPicture(1, 1);
const FLAT = { width: 6, height: 4, channels: 1, data: new Array(24).fill(77) };
const PICTURE_STEPS = [
    [[GRAY, COLOUR, TINY, ONE], [{ op: 'gaussian_blur', size: 5, sigma: 0 }, { op: 'gaussian_blur', size: 3, sigma: 0 }, { op: 'gaussian_blur', size: 9, sigma: 0 }, { op: 'gaussian_blur', size: 7, sigma: 1.3 }, { op: 'gaussian_blur', size: 1, sigma: 0 }]],
    [[GRAY, COLOUR, TINY], [{ op: 'box_blur', size: 3 }, { op: 'box_blur', size: 5 }]],
    [[GRAY, COLOUR, TINY, WIDE], [{ op: 'median_blur', size: 3 }, { op: 'median_blur', size: 5 }, { op: 'median_blur', size: 7 }]],
    [[GRAY, COLOUR], [{ op: 'unsharp', size: 5, sigma: 1.5, amount: 1 }, { op: 'unsharp', size: 3, sigma: 0.8, amount: 2.5 }]],
    [[GRAY, COLOUR, TINY], [{ op: 'bilateral', diameter: 9, sigmaColor: 75, sigmaSpace: 75 }, { op: 'bilateral', diameter: 5, sigmaColor: 20, sigmaSpace: 3 }]],
    [[GRAY, COLOUR], [{ op: 'sobel', direction: 'magnitude', size: 3, gain: 0.25 }, { op: 'sobel', direction: 'x', size: 5, gain: 0.05 }, { op: 'sobel', direction: 'y', size: 3, gain: 1 }, { op: 'scharr', direction: 'magnitude', gain: 0.0625 }, { op: 'scharr', direction: 'y', gain: 0.1 }, { op: 'laplacian', gain: 1 }, { op: 'laplacian', gain: 0.35 }]],
    [[GRAY, WIDE, COLOUR, TINY], [{ op: 'canny', low: 50, high: 150, l2: false, auto: false }, { op: 'canny', low: 20, high: 60, l2: true, auto: false }, { op: 'canny', low: 0, high: 0, l2: false, auto: true }, { op: 'canny', low: 150, high: 50, l2: false, auto: false }]],
    [[GRAY, COLOUR, FLAT], [{ op: 'threshold', mode: 'otsu', value: 0 }, { op: 'threshold', mode: 'otsu_inv', value: 0 }, { op: 'threshold', mode: 'binary', value: 100 }, { op: 'threshold', mode: 'binary_inv', value: 128.7 }]],
    [[GRAY, WIDE], [{ op: 'adaptive_threshold', method: 'mean', blockSize: 11, c: 2, invert: false }, { op: 'adaptive_threshold', method: 'gaussian', blockSize: 11, c: -3, invert: true }, { op: 'adaptive_threshold', method: 'gaussian', blockSize: 5, c: 2.5, invert: false }]],
    [[GRAY, WIDE], [
        { op: 'morphology', kind: 'open', shape: 'ellipse', size: 3, iterations: 1 },
        { op: 'morphology', kind: 'close', shape: 'rect', size: 5, iterations: 2 },
        { op: 'morphology', kind: 'gradient', shape: 'cross', size: 3, iterations: 1 },
        { op: 'morphology', kind: 'tophat', shape: 'ellipse', size: 5, iterations: 1 },
        { op: 'morphology', kind: 'blackhat', shape: 'rect', size: 3, iterations: 1 },
        { op: 'morphology', kind: 'erode', shape: 'ellipse', size: 7, iterations: 1 },
        { op: 'morphology', kind: 'dilate', shape: 'cross', size: 5, iterations: 3 },
    ]],
    [[GRAY, COLOUR, FLAT], [{ op: 'equalize' }]],
    [[WIDE, GRAY, TINY], [{ op: 'clahe', clipLimit: 2, tiles: 8 }, { op: 'clahe', clipLimit: 4, tiles: 3 }, { op: 'clahe', clipLimit: 1, tiles: 1 }]],
    [[GRAY], [{ op: 'gaussian_blur', size: 4, sigma: 0 }, { op: 'morphology', kind: 'open', shape: 'rect', size: 3, iterations: 0 }, { op: 'sobel', direction: 'x', size: 7, gain: 1 }]],
];

export const CASES = [
    // ---- special functions
    ...[0.1, 0.5, 1, 2.5, 7, 30.3, 171.5].map((x) => ['stats/special', 'lgamma', x]),
    ...[-2.5, 0.3, 1, 4, 6.5, 12].map((x) => ['stats/special', 'gamma', x]),
    ['stats/special', 'lchoose', 20, 7],
    ['stats/special', 'lchoose', 100.5, 30],
    ...[[0.5, 0.2], [2, 1.5], [5, 9], [30, 25], [3, 0], [1, 1e6]].flatMap(([a, x]) => [
        ['stats/special', 'gammaP', a, x],
        ['stats/special', 'gammaQ', a, x],
    ]),
    ...[[0.2, 2, 3], [0.5, 0.5, 0.5], [0.9, 10, 2], [0.01, 1, 40], [0.7, 30, 30]].map((args) => ['stats/special', 'betaI', ...args]),
    ...[-3, -0.5, 0, 0.3, 1.2, 4].flatMap((x) => [
        ['stats/special', 'erf', x],
        ['stats/special', 'erfc', x],
        ['stats/special', 'normalCdf', x],
        ['stats/special', 'normalPdf', x],
    ]),
    ...[1e-10, 0.001, 0.025, 0.3, 0.5, 0.8, 0.975, 0.99999, 0, 1].map((p) => ['stats/special', 'normalInv', p]),

    // ---- descriptive
    ...['sum', 'mean', 'variance', 'stdev', 'standardError', 'sortedCopy', 'geometricMean', 'harmonicMean', 'averageDeviation', 'sumOfSquaredDeviations', 'sumOfSquares', 'skewness', 'skewnessPopulation', 'kurtosis', 'modeFirst'].flatMap((fn) => [A, TIES, SKEWED, [7]].map((xs) => ['stats/descriptive', fn, xs])),
    ['stats/descriptive', 'variance', A, true],
    ['stats/descriptive', 'stdev', TIES, true],
    ['stats/descriptive', 'mean', []],
    ...[0, 0.1, 0.25, 0.5, 0.9, 1].flatMap((p) => [
        ['stats/descriptive', 'percentileInc', [...A].sort((a, b) => a - b), p],
        ['stats/descriptive', 'percentileExc', [...A].sort((a, b) => a - b), p],
    ]),
    ...[0, 1, 2, 3, 4].flatMap((q) => [
        ['stats/descriptive', 'quartileInc', [...TIES].sort((a, b) => a - b), q],
        ['stats/descriptive', 'quartileExc', [...TIES].sort((a, b) => a - b), q],
    ]),
    ...[1, 3, 10, 11].flatMap((k) => [
        ['stats/descriptive', 'kth', A, k, true],
        ['stats/descriptive', 'kth', A, k, false],
    ]),
    ...[3.3, 4, 1.2, 6.1, 7].flatMap((x) => [
        ['stats/descriptive', 'percentRank', A, x],
        ['stats/descriptive', 'percentRank', A, x, true, 4],
    ]),
    ...[3, 5, 1].flatMap((x) => [
        ['stats/descriptive', 'rankEq', TIES, x],
        ['stats/descriptive', 'rankEq', TIES, x, true],
        ['stats/descriptive', 'rankAvg', TIES, x],
        ['stats/descriptive', 'rankAvg', TIES, x, true],
    ]),
    ['stats/descriptive', 'trimmedMean', SKEWED, 0.2],
    ['stats/descriptive', 'trimmedMean', A, 0],
    ['stats/descriptive', 'pairsOf', [1, null, 3, 4, 5], [2, 3, null, 5]],
    ...['covariance', 'pearson', 'rSquared', 'slope', 'intercept', 'standardErrorOfEstimate'].map((fn) => ['stats/descriptive', fn, PAIRS]),
    ['stats/descriptive', 'covariance', PAIRS, true],
    ['stats/descriptive', 'forecastLinear', 45, PAIRS],
    ['stats/descriptive', 'standardize', 12, 10, 2],
    ['stats/descriptive', 'standardize', 12, 10, 0],

    // ---- distributions
    ...grid('normalDist', [[1.5, 0, 1, true], [1.5, 0, 1, false], [-2, 3, 2.5, true], [7, 3, 2.5, false]]),
    ...grid('normalInverse', [[0.3, 10, 2], [0.975, 0, 1]]),
    ...grid('tCdf', [[0, 5], [1.7, 3], [-2.2, 12], [4, 1.5], [0.4, 120]]),
    ...grid('tPdf', [[0, 5], [1.7, 3], [-2.2, 12]]),
    ...grid('tTwoTail', [[2.1, 9], [-0.6, 30]]),
    ...grid('tRightTail', [[2.1, 9], [-0.6, 30]]),
    ...grid('tInverse', [[0.025, 9], [0.5, 4], [0.9, 2.5], [0.999, 50]]),
    ...grid('tInverseTwoTail', [[0.05, 9], [0.2, 30], [1, 5]]),
    ...grid('chiSquareCdf', [[3.2, 4], [0.5, 1], [25, 12], [0, 3]]),
    ...grid('chiSquareRightTail', [[3.2, 4], [25, 12]]),
    ...grid('chiSquarePdf', [[3.2, 4], [0, 2], [0, 1], [0, 5], [10, 7]]),
    ...grid('chiSquareInverse', [[0.95, 4], [0.1, 1], [0.5, 30]]),
    ...grid('chiSquareInverseRightTail', [[0.05, 4], [0.01, 10]]),
    ...grid('fCdf', [[2.5, 3, 12], [0.4, 5, 5], [0, 2, 2]]),
    ...grid('fRightTail', [[2.5, 3, 12], [0.4, 5, 5]]),
    ...grid('fPdf', [[2.5, 3, 12], [0, 2, 9], [0, 1, 9], [0, 4, 9]]),
    ...grid('fInverse', [[0.95, 3, 12], [0.5, 10, 20]]),
    ...grid('fInverseRightTail', [[0.05, 3, 12]]),
    ...grid('gammaCdf', [[2, 3, 1.5], [0.5, 0.5, 2]]),
    ...grid('gammaPdf', [[2, 3, 1.5], [0, 1, 2], [0, 0.5, 2], [0, 3, 2]]),
    ...grid('gammaInverse', [[0.6, 3, 1.5], [0.05, 0.8, 4]]),
    ...grid('exponentialCdf', [[1.2, 0.7], [-1, 2]]),
    ...grid('exponentialPdf', [[1.2, 0.7], [-1, 2]]),
    ...grid('betaCdf', [[0.3, 2, 5], [3, 2, 5, 1, 6]]),
    ...grid('betaPdf', [[0.3, 2, 5], [3, 2, 5, 1, 6], [1.5, 2, 2]]),
    ...grid('betaInverse', [[0.4, 2, 5], [0.8, 2, 5, 1, 6]]),
    ...grid('weibullCdf', [[1.3, 2, 1.5], [0, 2, 1]]),
    ...grid('weibullPdf', [[1.3, 2, 1.5], [-1, 2, 1]]),
    ...grid('lognormalCdf', [[4, 1, 0.5], [0, 1, 1]]),
    ...grid('lognormalPdf', [[4, 1, 0.5]]),
    ...grid('lognormalInverse', [[0.3, 1, 0.5]]),
    ...grid('binomialPmf', [[3, 10, 0.3], [0, 5, 0], [5, 5, 1], [11, 10, 0.5]]),
    ...grid('binomialCdf', [[3, 10, 0.3], [-1, 5, 0.5], [10, 10, 0.4]]),
    ...grid('binomialInverse', [[20, 0.4, 0.75], [10, 0.5, 0.001]]),
    ...grid('poissonPmf', [[4, 2.5], [-1, 2]]),
    ...grid('poissonCdf', [[4, 2.5], [0, 7]]),
    ...grid('hypergeometricPmf', [[2, 5, 8, 20], [9, 5, 8, 20]]),
    ...grid('hypergeometricCdf', [[2, 5, 8, 20], [4.7, 5, 8, 20]]),
    ...grid('negativeBinomialPmf', [[3, 4, 0.6]]),
    ...grid('negativeBinomialCdf', [[3, 4, 0.6]]),
    ...grid('confidenceNormal', [[0.05, 2.5, 50]]),
    ...grid('confidenceT', [[0.05, 2.5, 50], [0.1, 1, 5]]),

    // ---- linear algebra
    ['stats/linalg', 'transpose', SQUARE],
    ['stats/linalg', 'transpose', []],
    ['stats/linalg', 'identity', 3],
    ['stats/linalg', 'multiply', SQUARE, SPD.concat([[1, 1, 1]]).map((r, i) => r.concat([i]))],
    ['stats/linalg', 'multiplyVector', SQUARE, [1, -2, 0.5, 3]],
    ['stats/linalg', 'qrSolve', DESIGN, DESIGN_Y],
    ['stats/linalg', 'qrSolve', COLLINEAR, [1, 3, 2, 5, 4, 6, 8, 7]],
    ['stats/linalg', 'backSubstitute', UPPER, [3, -1, 8]],
    ['stats/linalg', 'invertUpper', UPPER],
    ['stats/linalg', 'xtxInverse', UPPER],
    ['stats/linalg', 'choleskySolve', SPD, [1, 2, 3]],
    ['stats/linalg', 'choleskySolve', [[1, 2], [2, 1]], [1, 1]],
    ['stats/linalg', 'invert', SQUARE],
    ['stats/linalg', 'invert', [[1, 2], [2, 4]]],
    ['stats/eigen', 'symmetricEigen', COVARIANCE],
    ['stats/eigen', 'symmetricEigen', SPD],

    // ---- hypothesis tests
    ...['tTestUnequalVariance', 'tTestEqualVariance', 'tTestPaired'].flatMap((fn) => [
        ['stats/tests', fn, A, B],
        ['stats/tests', fn, NORMALS.slice(0, 30), NORMALS.slice(30, 60), 0.01],
    ]),
    ['stats/tests', 'tTestOneSample', A, 3.5],
    ['stats/tests', 'tTestOneSample', NORMALS, 10, 0.1],
    ['stats/tests', 'zTestTwoSample', A, B, 2, 1.5],
    ['stats/tests', 'zTestOneSample', A, 3.5],
    ['stats/tests', 'zTestOneSample', A, 3.5, 1.2],
    ['stats/tests', 'fTest', A, B],
    ['stats/tests', 'fTest', B, A],
    ['stats/tests', 'anovaOneWay', GROUPS],
    ['stats/tests', 'anovaOneWay', GROUPS, 0.01],
    ['stats/tests', 'anovaTwoWay', TWO_WAY_ONE],
    ['stats/tests', 'anovaTwoWay', TWO_WAY_REPLICATED],
    ['stats/tests', 'chiSquareIndependence', COUNTS],
    ['stats/tests', 'chiSquareIndependence', TWO_BY_TWO, true],
    ['stats/tests', 'chiSquareIndependence', TWO_BY_TWO],
    ['stats/tests', 'chiSquareGoodnessOfFit', [18, 22, 30, 30], [25, 25, 25, 25]],
    ['stats/tests', 'chiSquareGoodnessOfFit', [18, 22, 30, 30], [25, 25, 25, 25], 1],

    // ---- optimization (objectives are named: analytics-golden.mjs and the Rust test give the same functions)
    ['stats/optimize', 'solveLinearProgram', { objective: [3, 5], constraints: [{ coefficients: [1, 0], sense: '<=', rhs: 4 }, { coefficients: [0, 2], sense: '<=', rhs: 12 }, { coefficients: [3, 2], sense: '<=', rhs: 18 }] }],
    ['stats/optimize', 'solveLinearProgram', { objective: [2, 3, 1], maximize: false, constraints: [{ coefficients: [1, 1, 1], sense: '>=', rhs: 10 }, { coefficients: [2, 1, 0], sense: '>=', rhs: 8 }, { coefficients: [0, 1, 3], sense: '=', rhs: 12 }] }],
    ['stats/optimize', 'solveLinearProgram', { objective: [5, 4], constraints: [{ coefficients: [6, 4], sense: '<=', rhs: 24 }, { coefficients: [1, 2], sense: '<=', rhs: 6 }], integer: [0, 1] }],
    ['stats/optimize', 'solveLinearProgram', { objective: [1, 1], constraints: [{ coefficients: [1, -1], sense: '<=', rhs: -2 }, { coefficients: [1, 1], sense: '<=', rhs: 10 }], lower: [1, 0], upper: [null, 7] }],
    ['stats/optimize', 'solveLinearProgram', { objective: [1, 1], constraints: [{ coefficients: [1, 1], sense: '<=', rhs: 1 }, { coefficients: [1, 1], sense: '>=', rhs: 3 }] }],
    ['stats/optimize', 'solveLinearProgram', { objective: [1, 1], constraints: [{ coefficients: [1, -1], sense: '<=', rhs: 1 }] }],
    ['stats/optimize', 'nelderMead', { $fn: 'rosenbrock' }, [-1.2, 1]],
    ['stats/optimize', 'nelderMead', { $fn: 'sphereShifted' }, [0, 0, 0], { lower: [0, 0, 0], upper: [2, 5, 5], step: 0.5 }],
    ['stats/optimize', 'nelderMead', { $fn: 'sphereShifted' }, [0, 0], { penalties: [{ $fn: 'sumAtMostTwo' }], maxIterations: 300 }],
    ['stats/optimize', 'bfgs', { $fn: 'rosenbrock' }, [-1.2, 1]],
    ['stats/optimize', 'bfgs', { $fn: 'sphereShifted' }, [5, 5, 5], { tolerance: 1e-6 }],
    ['stats/optimize', 'differentialEvolution', { $fn: 'absSum' }, [-2, -2], [3, 3], { seed: 7, maxIterations: 60 }],
    ['stats/optimize', 'differentialEvolution', { $fn: 'sphereShifted' }, [-5, -5, -5], [5, 5, 5], { population: 25, maxIterations: 40 }],

    // ---- tests without a normal distribution, counts, many tests, power, bootstrap
    ['stats/nonparametric', 'ranks', TIES],
    ['stats/nonparametric', 'ranks', A],
    ['stats/nonparametric', 'mannWhitney', A.slice(0, 6), B.slice(0, 7)],
    ['stats/nonparametric', 'mannWhitney', A, B],
    ['stats/nonparametric', 'mannWhitney', TIES, [2, 4, 4, 7, 8]],
    ['stats/nonparametric', 'mannWhitney', A.slice(0, 5), B.slice(0, 5), 'asymptotic'],
    ['stats/nonparametric', 'mannWhitney', TIES, [2, 4], 'exact'],
    ['stats/nonparametric', 'wilcoxonSignedRank', A.map((v, i) => round(v - (B[i] ?? 3), 2))],
    ['stats/nonparametric', 'wilcoxonSignedRank', [1.5, -0.5, 2.5, 0, 3.1, -1.2, 0.8, 1.5]],
    ['stats/nonparametric', 'wilcoxonSignedRank', NORMALS.slice(0, 60).map((v) => round(v - 10, 3)), 'asymptotic'],
    ['stats/nonparametric', 'kruskalWallis', GROUPS.map((g) => g.values)],
    ['stats/nonparametric', 'kruskalWallis', [TIES, [3, 3, 4, 9], [1, 1, 2]]],
    ['stats/nonparametric', 'ksTwoSample', A, B],
    ['stats/nonparametric', 'ksTwoSample', TIES, [2, 4, 4, 7, 8]],
    ['stats/nonparametric', 'ksTwoSample', NORMALS, SKEWED],
    ['stats/nonparametric', 'ksOneSample', NORMALS.map((v) => (v - 10) / 2), { $fn: 'normalCdf' }],
    ['stats/nonparametric', 'shapiroWilk', NORMALS],
    ['stats/nonparametric', 'shapiroWilk', SKEWED],
    ['stats/nonparametric', 'shapiroWilk', [1.2, 3.4, 2.2]],
    ['stats/nonparametric', 'shapiroWilk', A.slice(0, 5)],
    ['stats/nonparametric', 'shapiroWilk', A],
    ['stats/nonparametric', 'shapiroWilk', [1, 1, 1]],
    ['stats/nonparametric', 'fisherExact', TWO_BY_TWO],
    ['stats/nonparametric', 'fisherExact', [[3, 0], [1, 6]]],
    ['stats/nonparametric', 'fisherExact', [[0, 0], [4, 5]]],
    ['stats/nonparametric', 'mcnemar', 15, 6],
    ['stats/nonparametric', 'mcnemar', 15, 6, true],
    ['stats/nonparametric', 'mcnemar', 0, 0],
    ['stats/nonparametric', 'proportionZTest', 42, 100, 0.5],
    ['stats/nonparametric', 'proportionZTest', 42, 100, undefined, 58, 120],
    ['stats/nonparametric', 'wilsonInterval', 42, 100],
    ['stats/nonparametric', 'wilsonInterval', 3, 20, 0.9],
    ...['bonferroni', 'holm', 'benjamini-hochberg', 'benjamini-yekutieli'].map((m) => ['stats/nonparametric', 'adjustPValues', [0.01, 0.04, 0.03, 0.2, 0.005, 0.04], m]),
    ['stats/nonparametric', 'sampleSizeTwoMeans', 2, 5],
    ['stats/nonparametric', 'sampleSizeTwoMeans', 1, 3, 0.01, 0.9],
    ['stats/nonparametric', 'sampleSizeTwoProportions', 0.3, 0.4],
    ['stats/nonparametric', 'minimumDetectableEffect', 100, 5],
    ['stats/nonparametric', 'powerTwoMeans', 2, 5, 100],
    ['stats/nonparametric', 'powerTwoMeans', -1, 3, 40, 0.1],
    ['stats/nonparametric', 'bootstrapCI', A, { $fn: 'mean' }, { resamples: 300, seed: 3 }],
    ['stats/nonparametric', 'bootstrapCI', SKEWED, { $fn: 'stdev' }, { resamples: 200, confidence: 0.9, method: 'basic' }],

    // ---- regression
    ['stats/regression', 'ols', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y],
    ['stats/regression', 'ols', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, { intercept: false, names: ['x', 'wave'], confidence: 0.9 }],
    ['stats/regression', 'ols', XS.map((x) => [x]), YS],
    ['stats/regression', 'ols', COLLINEAR.map(([, x, y]) => [x, y]), [1, 3, 2, 5, 4, 6, 8, 7]],
    ['stats/regression', 'ols', [[1], [2]], [3, 4]],
    ['stats/regression', 'varianceInflation', DESIGN.map(([, x, s], i) => [x, s, round(x * 0.3 + i % 3, 3)])],
    ['stats/regression', 'predictOls', { coefficients: [1, 2, -1], hasIntercept: true }, [[1, 2], [3, 0.5]]],
    ['stats/regression', 'predictOls', { coefficients: [2, -1], hasIntercept: false }, [[1, 2], [3, 0.5]]],
    ['stats/regression', 'polynomialDesign', [1, 2, -1.5], 3],
    ['stats/regression', 'ridge', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, 0.5],
    ['stats/regression', 'ridge', DESIGN.map(([, x, s]) => [x, s, 1]), DESIGN_Y, 0.1],
    ['stats/regression', 'elasticNet', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, 0.1],
    ['stats/regression', 'elasticNet', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, 2, 0.5, 500],
    ['stats/regression', 'elasticNet', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, 50],
    ['stats/regression', 'logistic', XS.map((x) => [x / 10]), XS.map((x, i) => (x + (i % 7) * 3 > 25 ? 1 : 0))],
    ['stats/regression', 'logistic', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y.map((v, i) => (v + (i % 3) > 6 ? 1 : 0)), { names: ['x', 'wave'], maxIterations: 50 }],
    ['stats/regression', 'logistic', [[1], [2], [3], [4]], [0, 0, 1, 1]],
    ['stats/regression', 'predictLogistic', { coefficients: [-1, 0.5] }, [[0], [2], [4]]],
    ['stats/heteroscedasticity', 'residualsOf', XS.map((x) => [x]), YS],
    ['stats/heteroscedasticity', 'breuschPagan', XS.map((x) => [x]), XS.map((x, i) => round(2 + x + (i % 5) * x * 0.3, 3))],
    ['stats/heteroscedasticity', 'whiteTest', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y],
    ['stats/heteroscedasticity', 'breuschPagan', XS.slice(0, 10).map((x) => [x]), XS.slice(0, 10).map((x) => 2 * x + 1)],

    // ---- generalized linear models
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => (x + (i % 7) * 3 > 25 ? 1 : 0)), { family: 'binomial' }],
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => (x + (i % 7) * 3 > 25 ? 1 : 0)), { family: 'binomial', link: 'probit' }],
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => Math.round(Math.exp(0.5 + x / 25) + (i % 4))), { family: 'poisson' }],
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => Math.round(Math.exp(0.5 + x / 25) + (i % 4))), { family: 'quasipoisson', names: ['dose'], offset: XS.map(() => 0.1) }],
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => round(1 + x / 10 + (i % 3) * 0.4, 3)), { family: 'gamma', link: 'log' }],
    ['stats/glm', 'glm', XS.map((x) => [x / 10]), XS.map((x, i) => round(1 + x / 10 + (i % 3) * 0.4, 3)), { family: 'inverse-gaussian' }],
    ['stats/glm', 'glm', DESIGN.map(([, x, s]) => [x, s]), DESIGN_Y, { family: 'gaussian', confidence: 0.9 }],
    ['stats/glm', 'glm', XS.slice(0, 10).map((x) => [x]), XS.slice(0, 10).map((x) => x / 20), { family: 'quasibinomial', weights: XS.slice(0, 10).map((x) => 10 + x) }],
    ['stats/glm', 'glm', XS.map((x) => [x]), YS, { family: 'poisson', link: 'logit' }],
    ['stats/glm', 'glm', XS.map((x) => [x]), YS.map((v) => -v), { family: 'gamma' }],
    ['stats/glm', 'defaultLink', 'gamma'],
    ['stats/glm', 'predictGlm', { coefficients: [0.2, 0.5], link: 'log' }, [[1], [2.5]], [0, 0.3]],
    ['stats/glm', 'predictGlm', { coefficients: [-1, 2], link: 'probit' }, [[0.2], [0.9]]],

    // ---- stepwise and elimination, survival
    ['stats/stepwise', 'stepwiseSelect', DESIGN.map(([, x, s], i) => [x, s, round(Math.cos(i * 1.3), 3), round((i % 4) * 0.5, 2)]), DESIGN_Y, ['x', 'wave', 'cos', 'step']],
    ['stats/stepwise', 'stepwiseSelect', DESIGN.map(([, x, s], i) => [x, s, round(Math.cos(i * 1.3), 3), round((i % 4) * 0.5, 2)]), DESIGN_Y, ['x', 'wave', 'cos', 'step'], { direction: 'backward', criterion: 'bic' }],
    ['stats/stepwise', 'stepwiseSelect', DESIGN.map(([, x, s], i) => [x, s, round(Math.cos(i * 1.3), 3), round((i % 4) * 0.5, 2)]), DESIGN_Y, ['x', 'wave', 'cos', 'step'], { direction: 'forward', criterion: 'p-value', enter: 0.1 }],
    ['stats/stepwise', 'stepwiseSelect', DESIGN.map(([, x, s], i) => [x, s, round(Math.cos(i * 1.3), 3), round((i % 4) * 0.5, 2)]), DESIGN_Y, ['x', 'wave', 'cos', 'step'], { direction: 'backward', criterion: 'p-value', leave: 0.05, keep: [3] }],
    ['stats/stepwise', 'recursiveElimination', 6, { $fn: 'importanceByIndex' }, 2],
    ['stats/survival', 'kaplanMeier', [5, 8, 8, 12, 15, 15, 15, 20, 22, 30], [true, true, false, true, true, true, false, false, true, false]],
    ['stats/survival', 'kaplanMeier', [3, 3, 3], [false, false, false]],
    ['stats/survival', 'medianSurvival', [{ time: 1, survival: 0.9 }, { time: 4, survival: 0.5 }, { time: 7, survival: 0.2 }]],
    ['stats/survival', 'medianSurvival', [{ time: 1, survival: 0.9 }]],
    ['stats/survival', 'lorenz', POSITIVE],
    ['stats/survival', 'lorenz', [0, 0, 0]],

    // ---- fitting a distribution
    ...['normal', 'lognormal', 'exponential', 'gamma', 'weibull'].flatMap((d) => [
        ['stats/fit', 'fitDistribution', d, SKEWED],
        ['stats/fit', 'qqPoints', SKEWED.slice(0, 15), d],
        ['stats/fit', 'distributionRefusal', d, [0, 1, 2]],
    ]),
    ['stats/fit', 'fitDistribution', 'poisson', [0, 1, 1, 2, 3, 2, 4, 1, 0, 2, 5, 3]],
    ['stats/fit', 'qqPoints', [0, 1, 1, 2, 3, 2, 4, 1, 0, 2, 5, 3], 'poisson'],
    ['stats/fit', 'qqPoints', A, 'normal', { mean: 3, sd: 1 }],
    ['stats/fit', 'distributionRefusal', 'poisson', [1, 2.5]],
    ['stats/fit', 'distributionRefusal', 'normal', [1]],
    ['stats/fit', 'fitDistributions', SKEWED],
    ['stats/fit', 'fitDistributions', NORMALS.map((v) => v - 10), ['normal', 'gamma', 'poisson']],
    ['stats/fit', 'qqCorrelation', [{ theoretical: 1, sample: 1.2 }, { theoretical: 2, sample: 1.9 }, { theoretical: 3, sample: 3.3 }]],

    // ---- forecasting
    ...['linear', 'exponential', 'logarithmic', 'power'].map((m) => ['stats/forecast', 'fitTrendline', XS.slice(0, 15), POSITIVE.concat([2.2, 3.1, 4.4]), m]),
    ['stats/forecast', 'fitTrendline', XS.slice(0, 15), YS.slice(0, 15), 'polynomial', 3],
    ['stats/forecast', 'fitTrendline', [-1, 0, 1, 2], [3, 4, 5, 9], 'logarithmic'],
    ['stats/forecast', 'fitTrendline', XS.slice(0, 15).map((x) => x * 20000), YS.slice(0, 15).map((y) => y * 1e-5), 'linear'],
    ['stats/forecast', 'movingAverage', A, 3],
    ['stats/forecast', 'rmse', A, B],
    ['stats/forecast', 'mae', A, B],
    ['stats/forecast', 'mape', [0, 2, 4], [1, 2.5, 3]],
    ['stats/forecast', 'smape', [0, 2, 4], [0, 2.5, 3]],
    ['stats/forecast', 'mase', A.slice(5), B.slice(0, 5), A],
    ['stats/forecast', 'mase', A.slice(5), B.slice(0, 5), A, 2],
    ...[1, 2, 12].map((lag) => ['stats/forecast', 'autocorrelation', SERIES, lag]),
    ['stats/forecast', 'detectSeasonality', SERIES],
    ['stats/forecast', 'detectSeasonality', YS],
    ['stats/forecast', 'detectSeasonality', SERIES, 5],
    ['stats/forecast', 'fitEts', SERIES, { period: 12 }],
    ['stats/forecast', 'fitEts', SERIES.map((v) => v + 20), { period: 12, seasonal: 'multiplicative', trend: 'damped' }],
    ['stats/forecast', 'fitEts', YS, { trend: 'none' }],
    ['stats/forecast', 'fitEts', YS, { alpha: 0.3, beta: 0.2 }],
    ['stats/forecast', 'fitEts', [1, 2, 3]],
    ['stats/forecast', '$etsForecast', SERIES, { period: 12 }, 6, 0.9],
    ['stats/forecast', '$etsForecast', YS, { trend: 'damped' }, 4],
    ['stats/forecast', 'forecastSheet', SERIES, 6],
    ['stats/forecast', 'forecastSheet', YS, 3, { period: 1, confidence: 0.8 }],
    ['stats/forecast', 'decompose', SERIES, 12],
    ['stats/forecast', 'decompose', SERIES.map((v) => v + 20), 3, 'multiplicative'],
    ['stats/forecast', 'backtestHoldout', SERIES, 6, { $fn: 'naive' }],
    ['stats/forecast', 'backtestRolling', SERIES, 3, 30, { $fn: 'drift' }, 4],

    // ---- ARIMA
    ['stats/arima', 'kpss', SERIES],
    ['stats/arima', 'kpss', NORMALS],
    ['stats/arima', 'chooseDifferences', SERIES],
    ['stats/arima', 'chooseDifferences', NORMALS, 1],
    ['stats/arima', 'fitArima', NORMALS.slice(0, 50), { p: 1, d: 0, q: 0 }],
    ['stats/arima', 'fitArima', SERIES, { p: 1, d: 1, q: 1 }],
    ['stats/arima', 'fitArima', SERIES, { p: 0, d: 1, q: 1 }, { seasonalPeriod: 12 }],
    ['stats/arima', 'fitArima', [1, 2, 3], { p: 1, d: 0, q: 0 }],
    ['stats/arima', '$arimaForecast', SERIES, { p: 1, d: 1, q: 1 }, {}, 5],
    ['stats/arima', '$arimaForecast', SERIES, { p: 1, d: 0, q: 1 }, { seasonalPeriod: 12 }, 4, 0.8],
    ['stats/arima', 'autoArima', SERIES.slice(0, 36), { maxP: 1, maxQ: 1 }],

    // ---- what-if
    ['stats/whatif', 'goalSeek', { $fn: 'cubic' }, 0, { guess: 2 }],
    ['stats/whatif', 'goalSeek', { $fn: 'square' }, 2, { guess: 0, lower: 0 }],
    ['stats/whatif', 'goalSeek', { $fn: 'square' }, -1, { guess: 1 }],
    ['stats/whatif', 'goalSeek', { $fn: 'step' }, 0.5, { guess: -3 }],
    ['stats/whatif', 'dataTable', { $fn: 'cubic' }, [0, 1, 2.5]],
    ['stats/whatif', 'dataTable2', { $fn: 'product' }, [1, 2], [3, 4, 5]],
    ['stats/whatif', 'scenarioSummary', { $fn: 'profitBreakdown' }, [{ name: 'Base', inputs: { units: 100, price: 9, cost: 5, fixed: 200 } }, { name: 'Best', inputs: { units: 150, price: 10, cost: 5, fixed: 200 } }]],
    ['stats/whatif', 'monteCarlo', { $fn: 'profit' }, { units: { kind: 'triangular', min: 50, mode: 100, max: 160 }, price: { kind: 'normal', mean: 9, sd: 1 }, cost: { kind: 'uniform', min: 4, max: 6 }, fixed: { kind: 'constant', value: 200 } }, { runs: 400, seed: 11, thresholds: [0, 300], bins: 8 }],
    ['stats/whatif', 'monteCarlo', { $fn: 'profit' }, { units: { kind: 'discrete', values: [80, 100, 120], weights: [1, 2, 1] }, price: { kind: 'lognormal', mu: 2.2, sigma: 0.1 }, cost: { kind: 'discrete', values: [5, 6] }, fixed: { kind: 'constant', value: 150 } }, { runs: 200 }],
    ['stats/whatif', 'tornado', { $fn: 'profit' }, { units: 100, price: 9, cost: 5, fixed: 200 }],
    ['stats/whatif', 'tornado', { $fn: 'profit' }, { units: 100, price: 9, cost: 5, fixed: 200 }, 0.25],
    ['stats/whatif', 'breakEven', { $fn: 'cubic' }, { guess: 1 }],
    // ---- lib/text
    ...TEXTS.flatMap((t) => [
        ['text/tokenize', 'words', t],
        ['text/tokenize', 'sentences', t],
        ['text/tokenize', 'cleanTokens', t],
        ['text/tokenize', 'cleanTokens', t, { stopwords: 'en', stem: true, removeNumbers: true, minLength: 2 }],
        ['text/language', 'detectLanguage', t],
        ['text/sentiment', 'scoreSentiment', t],
        ['text/keywords', 'rake', t],
    ]),
    ['text/tokenize', 'cleanTokens', TEXTS[8], { stopwords: 'de', lowercase: false, extraStopwords: ['HUND'] }],
    ['text/tokenize', 'cleanTokens', TEXTS[17], { stopwords: 'ru' }],
    ['text/tokenize', 'cleanTokens', TEXTS[19], { locale: 'zh' }],
    ['text/tokenize', 'words', TEXTS[20], 'ja'],
    ['text/tokenize', 'ngrams', ['a', 'b', 'c', 'd'], 2],
    ['text/tokenize', 'ngrams', ['a', 'b', 'c'], 3],
    ['text/tokenize', 'ngrams', ['a'], 2],
    ...['caresses', 'ponies', 'ties', 'caress', 'cats', 'feed', 'agreed', 'plastered', 'motoring', 'sing', 'conflated', 'troubled', 'sized', 'hopping', 'tanned', 'falling', 'hissing', 'fizzed', 'failing', 'filing', 'happy', 'sky', 'relational', 'conditional', 'rational', 'valenci', 'hesitanci', 'digitizer', 'conformabli', 'radicalli', 'differentli', 'vileli', 'analogousli', 'vietnamization', 'predication', 'operator', 'feudalism', 'decisiveness', 'hopefulness', 'callousness', 'formaliti', 'sensitiviti', 'sensibiliti', 'triplicate', 'formative', 'formalize', 'electriciti', 'electrical', 'hopeful', 'goodness', 'revival', 'allowance', 'inference', 'airliner', 'gyroscopic', 'adjustable', 'defensible', 'irritant', 'replacement', 'adjustment', 'dependent', 'adoption', 'homologou', 'communism', 'activate', 'angulariti', 'homologous', 'effective', 'bowdlerize', 'probate', 'rate', 'cease', 'controll', 'roll', 'generously', 'Running', 'by', 'a', 'naïve', 'x-ray', 'archaeology', 'analogies'].map((w) => ['text/porter', 'porterStem', w]),
    ['text/keywords', 'rake', CORPUS.join('.\n')],
    ['text/keywords', 'rake', TEXTS[0] + ' ' + TEXTS[2], { maxWords: 2, minLength: 3 }],
    ['text/keywords', 'rake', TEXTS[8], { language: 'de' }],
    ['text/keywords', 'topNgrams', CORPUS, 2],
    ['text/keywords', 'topNgrams', CORPUS, 1, { language: 'en', limit: 5 }],
    ['text/keywords', 'topNgrams', CORPUS, 3, { minCount: 2 }],
    ['text/keywords', 'topNgrams', SPACED, 2, { limit: 10 }],
    ['text/keywords', 'chiSquareTerms', CORPUS, CORPUS_LABELS],
    ['text/keywords', 'chiSquareTerms', CORPUS, CORPUS_LABELS, { language: 'en', minDocuments: 1, limit: 8 }],
    ['text/similarity', 'tfidfVectors', CORPUS],
    ['text/similarity', 'tfidfVectors', SPACED.slice(0, 12), { language: 'en' }],
    ['text/similarity', 'similarity', CORPUS, 0.3],
    ['text/similarity', 'similarity', [...CORPUS, CORPUS[0], '', CORPUS[2] + ' again'], 0.8, { language: 'en' }],
    ['text/similarity', 'similarity', SPACED, 0.5],
    ['text/topics', 'fitLda', CORPUS_WORDS, { topics: 3, iterations: 50, seed: 7 }],
    ['text/topics', 'fitLda', CORPUS_WORDS, { topics: 2, minCount: 2 }],
    ['text/topics', 'fitLda', [...CORPUS_WORDS, []], { topics: 4, alpha: 0.5, beta: 0.1, iterations: 30, seed: 0 }],
    ['text/topics', '$ldaTopWords', CORPUS_WORDS, { topics: 3, iterations: 40, seed: 3 }, 5],
    ['text/topics', '$ldaInfer', CORPUS_WORDS, { topics: 3, iterations: 40, seed: 3 }, ['refund', 'damaged', 'box', 'unknownword'], { iterations: 20, seed: 9 }],
    ['text/topics', '$ldaInfer', CORPUS_WORDS, { topics: 3, iterations: 40, seed: 3 }, ['nothing'], {}],
    // lib/vision: each ported operation of applyStep on grey, colour, tiny and flat pictures (the pixels as a list).
    ...PICTURE_STEPS.flatMap(([pictures, steps]) => pictures.flatMap((picture) => steps.map((step) => ['vision/pipeline', '$applyStep', picture, step]))),
];

export const DATA = { A, B, TIES, POSITIVE, SKEWED, NORMALS, XS, YS, SERIES };
