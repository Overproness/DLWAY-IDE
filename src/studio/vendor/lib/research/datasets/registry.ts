// The benchmarks a paper names (M9, §4.4): a small, reviewed list of the standard datasets, with the names papers write them by, the official split and where to get them. A paper's "CIFAR-10" is
// matched to an entry here so the run can use the official split, and the comparison can tell "the same dataset" from "a dataset with the same name".
//
// What is recorded is only what is known. The source's revision and licence were read from the source itself (Hugging Face's dataset API and card, 29 November 2026) and its split sizes matched;
// `verified` says an entry was checked so. The normalisation constants are "commonly used": what most code for this dataset uses, not what a paper said.

export interface RegistryEntry {
  id: string;
  name: string;
  /** Spellings papers use, lower-cased with punctuation removed ("cifar10", "cifar-10" and "CIFAR 10" are all `cifar10`). */
  aliases: string[];
  task: "image_classification" | "tabular_classification" | "tabular_regression";
  classes: number;
  /** Height, width, channels. */
  inputShape: [number, number, number] | null;
  split: { train: number; test: number; extra?: number; note: string };
  source: { kind: "huggingface"; id: string; revision: string | null } | null;
  licence: string | null;
  attribution: string;
  /** What most code for this dataset normalises by, per channel. */
  normalization: { mean: number[]; std: number[]; note: string } | null;
  /** The source, revision and licence have been checked against the source itself. */
  verified: boolean;
  /** The source's Parquet files at that revision with the SHA-256 it lists (read 29 November 2026), the columns holding picture and label, and the class names in label order. */
  files: { split: "train" | "test"; path: string; sha256: string; size: number }[];
  columns: { image: string; label: string };
  classNames: string[];
}

const COMMON = "Commonly used (the statistics of the training images), not taken from any paper.";

export const REGISTRY: RegistryEntry[] = [
  {
    id: "mnist",
    name: "MNIST",
    aliases: ["mnist", "mnistdigits", "mnisthandwrittendigits"],
    task: "image_classification",
    classes: 10,
    inputShape: [28, 28, 1],
    split: { train: 60000, test: 10000, note: "The official split: 60,000 training and 10,000 test images." },
    source: { kind: "huggingface", id: "ylecun/mnist", revision: "77f3279092a1c1579b2250db8eafed0ad422088c" },
    licence: "MIT (as the source states)",
    attribution: "LeCun, Cortes and Burges, The MNIST database of handwritten digits.",
    normalization: { mean: [0.1307], std: [0.3081], note: COMMON },
    verified: true,
    files: [
      { split: "train", path: "mnist/train-00000-of-00001.parquet", sha256: "f2c01285a9f89399335b00ee4e8d499dc4e46db5e39c74903ce5618d895eb3bf", size: 15561616 },
      { split: "test", path: "mnist/test-00000-of-00001.parquet", sha256: "d49fcf556ce25b002b302e318ce4a11098bbfe5d4499c3f35d7c72297c52374b", size: 2595890 },
    ],
    columns: { image: "image", label: "label" },
    classNames: ["0","1","2","3","4","5","6","7","8","9"],
  },
  {
    id: "fashion-mnist",
    name: "Fashion-MNIST",
    aliases: ["fashionmnist", "fmnist", "fashionmnistdataset"],
    task: "image_classification",
    classes: 10,
    inputShape: [28, 28, 1],
    split: { train: 60000, test: 10000, note: "The official split: 60,000 training and 10,000 test images." },
    source: { kind: "huggingface", id: "zalando-datasets/fashion_mnist", revision: "531be5e2ccc9dba0c201ad3ae567a4f3d16ecdd2" },
    licence: "MIT (as the source states)",
    attribution: "Xiao, Rasul and Vollgraf, Fashion-MNIST: a novel image dataset for benchmarking machine learning algorithms (2017).",
    normalization: { mean: [0.286], std: [0.353], note: COMMON },
    verified: true,
    files: [
      { split: "train", path: "fashion_mnist/train-00000-of-00001.parquet", sha256: "a5769a70af055b15ada8bd3dad9057557554fdd30e17cba45e7ef0f8bf79c5bb", size: 30931277 },
      { split: "test", path: "fashion_mnist/test-00000-of-00001.parquet", sha256: "fb36d8b5b74a491bce99357dcee62a32d347a356ea2a35d1c9057e7a7435ca5a", size: 5175617 },
    ],
    columns: { image: "image", label: "label" },
    classNames: ["T-shirt/top","Trouser","Pullover","Dress","Coat","Sandal","Shirt","Sneaker","Bag","Ankle boot"],
  },
  {
    id: "cifar-10",
    name: "CIFAR-10",
    aliases: ["cifar10", "cifar10dataset"],
    task: "image_classification",
    classes: 10,
    inputShape: [32, 32, 3],
    split: { train: 50000, test: 10000, note: "The official split: 50,000 training and 10,000 test images. A validation set is carved out of the training images (a paper that does so says how many)." },
    source: { kind: "huggingface", id: "uoft-cs/cifar10", revision: "0b2714987fa478483af9968de7c934580d0bb9a2" },
    licence: "Not stated by the source",
    attribution: "Krizhevsky, Learning multiple layers of features from tiny images (2009).",
    normalization: { mean: [0.4914, 0.4822, 0.4465], std: [0.247, 0.2435, 0.2616], note: COMMON },
    verified: true,
    files: [
      { split: "train", path: "plain_text/train-00000-of-00001.parquet", sha256: "8428b53a88a11ac374111006708df51469e315a22ac6d66470afd9c78d2ae883", size: 119705255 },
      { split: "test", path: "plain_text/test-00000-of-00001.parquet", sha256: "841389e6f2d64f28bf17310e430aebac20ec3ba611a3c5e231dc93c645ce84de", size: 23940850 },
    ],
    columns: { image: "img", label: "label" },
    classNames: ["airplane","automobile","bird","cat","deer","dog","frog","horse","ship","truck"],
  },
  {
    id: "cifar-100",
    name: "CIFAR-100",
    aliases: ["cifar100", "cifar100dataset"],
    task: "image_classification",
    classes: 100,
    inputShape: [32, 32, 3],
    split: { train: 50000, test: 10000, note: "The official split: 50,000 training and 10,000 test images." },
    source: { kind: "huggingface", id: "uoft-cs/cifar100", revision: "aadb3af77e9048adbea6b47c21a81e47dd092ae5" },
    licence: "Not stated by the source",
    attribution: "Krizhevsky, Learning multiple layers of features from tiny images (2009).",
    normalization: { mean: [0.5071, 0.4865, 0.4409], std: [0.2673, 0.2564, 0.2762], note: COMMON },
    verified: true,
    files: [
      { split: "train", path: "cifar100/train-00000-of-00001.parquet", sha256: "694865d6b990e234804f01268586c41e88bcbbb75e20858432c05ad4081aca23", size: 118518617 },
      { split: "test", path: "cifar100/test-00000-of-00001.parquet", sha256: "98776c529bb146a9c791229df74a5cf076be9b43d82dbbd334b6a7788d73dc68", size: 23772751 },
    ],
    columns: { image: "img", label: "fine_label" },
    classNames: "apple|aquarium_fish|baby|bear|beaver|bed|bee|beetle|bicycle|bottle|bowl|boy|bridge|bus|butterfly|camel|can|castle|caterpillar|cattle|chair|chimpanzee|clock|cloud|cockroach|couch|cra|crocodile|cup|dinosaur|dolphin|elephant|flatfish|forest|fox|girl|hamster|house|kangaroo|keyboard|lamp|lawn_mower|leopard|lion|lizard|lobster|man|maple_tree|motorcycle|mountain|mouse|mushroom|oak_tree|orange|orchid|otter|palm_tree|pear|pickup_truck|pine_tree|plain|plate|poppy|porcupine|possum|rabbit|raccoon|ray|road|rocket|rose|sea|seal|shark|shrew|skunk|skyscraper|snail|snake|spider|squirrel|streetcar|sunflower|sweet_pepper|table|tank|telephone|television|tiger|tractor|train|trout|tulip|turtle|wardrobe|whale|willow_tree|wolf|woman|worm".split("|"),
  },
  {
    id: "svhn",
    name: "SVHN (cropped digits)",
    aliases: ["svhn", "svhncropped", "svhncroppeddigits", "streetviewhousenumbers"],
    task: "image_classification",
    classes: 10,
    inputShape: [32, 32, 3],
    split: { train: 73257, test: 26032, extra: 531131, note: "The official split of the cropped digits: 73,257 training and 26,032 test images, and 531,131 more, easier, 'extra' training images that papers sometimes add." },
    source: { kind: "huggingface", id: "ufldl-stanford/svhn", revision: "f9e1717d73324ebbc1ece84267ccd80d0aca0690" },
    licence: "For non-commercial use only (as the source states)",
    attribution: "Netzer et al., Reading digits in natural images with unsupervised feature learning (2011).",
    normalization: { mean: [0.4377, 0.4438, 0.4728], std: [0.198, 0.201, 0.197], note: COMMON },
    verified: true,
    files: [
      { split: "train", path: "cropped_digits/train-00000-of-00001.parquet", sha256: "3f65cd79069d9d25048d58171cd729db01dd4aa7e7f597ce7fdd65efffe81013", size: 135589380 },
      { split: "test", path: "cropped_digits/test-00000-of-00001.parquet", sha256: "d192ecc88ace148c87b907b11c7372647d09f3552ecf937021d8336be2efdbde", size: 47003111 },
    ],
    columns: { image: "image", label: "label" },
    classNames: ["0","1","2","3","4","5","6","7","8","9"],
  },
];

/** A name as it is compared: lower-case letters and digits only. */
export const aliasKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The entry a paper's dataset name is exactly (by any of its aliases). */
export function matchDataset(name: string): RegistryEntry | null {
  const key = aliasKey(name);
  if (!key) return null;
  return REGISTRY.find((entry) => aliasKey(entry.name) === key || entry.aliases.includes(key)) ?? null;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const held = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = held;
    }
  }
  return row[b.length];
}

/** Entries a name is close to but not exactly (a typo, a variant): offered for the person to confirm, never taken as a match. */
export function suggestDatasets(name: string): RegistryEntry[] {
  const key = aliasKey(name);
  if (!key || matchDataset(name)) return [];
  return REGISTRY.filter((entry) => [aliasKey(entry.name), ...entry.aliases].some((alias) => distance(key, alias) <= Math.max(1, Math.floor(alias.length / 5)) || (key.length >= 4 && (alias.includes(key) || key.includes(alias))))).slice(0, 3);
}

/** What is still to be checked about an entry before it is relied on: its source's revision and licence. */
export function unverifiedFields(entry: RegistryEntry): string[] {
  return [entry.source && !entry.source.revision ? "the source's revision" : null, !entry.licence ? "the licence" : null].filter((x): x is string => x !== null);
}
