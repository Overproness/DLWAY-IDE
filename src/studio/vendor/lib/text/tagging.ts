// Tagging text, with rules and lists rather than a trained model (which would be megabytes to download): named entities (people, organisations, places, dates, times, money, percentages, e-mail addresses,
// web addresses, phone numbers), parts of speech (the universal tags, for English), and a dictionary tagger that labels the phrases of a list the person gives. It is a rule-based tagger: it is right on
// ordinary written English most of the time (the tests hold it to a hand-tagged sample) and it is not a substitute for a trained model on text with unusual names or grammar.
import { COUNTRIES, PLACES, fold } from "../geo/gazetteer";

export type EntityType = "PERSON" | "ORG" | "PLACE" | "DATE" | "TIME" | "MONEY" | "PERCENT" | "EMAIL" | "URL" | "PHONE" | "MISC";
export const ENTITY_TYPES: EntityType[] = ["PERSON", "ORG", "PLACE", "DATE", "TIME", "MONEY", "PERCENT", "EMAIL", "URL", "PHONE", "MISC"];

export interface Entity {
  type: EntityType | string;
  text: string;
  start: number;
  end: number;
}

const MONTHS = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const WEEKDAYS = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
const PATTERNS: { type: EntityType; pattern: RegExp }[] = [
  { type: "EMAIL", pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { type: "URL", pattern: /\b(?:https?:\/\/[^\s)<>"]+|www\.[^\s)<>"]+)/g },
  { type: "MONEY", pattern: /[$€£¥]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|thousand|trillion|k|m|bn)\b)?|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|euros?|pounds?|USD|EUR|GBP|cents?)\b/gi },
  { type: "PERCENT", pattern: /\b\d+(?:\.\d+)?\s?(?:%|percent\b|per cent\b)/gi },
  { type: "DATE", pattern: new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}\\b|\\b${MONTHS}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTHS}\\.?(?:,?\\s+\\d{4})?\\b|\\b${MONTHS}\\.?\\s+\\d{4}\\b|\\b${WEEKDAYS}\\b|\\b(?:in|since|by|during|until|before|after|of)\\s+((?:19|20)\\d{2})\\b`, "g") },
  { type: "TIME", pattern: /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?|\b\d{1,2}\s?[ap]\.?m\.?(?=\W|$)/gi },
  { type: "PHONE", pattern: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,4}[\s.-]\d{2,4}[\s.-]\d{2,5}\b/g },
];

const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "professor", "sir", "madam", "mx", "president", "senator", "minister", "judge", "captain", "general", "king", "queen", "prince", "princess", "lord", "lady"]);
const ORG_WORDS = new Set(["inc", "corp", "corporation", "ltd", "llc", "gmbh", "co", "company", "group", "bank", "university", "institute", "association", "agency", "ministry", "council", "foundation", "holdings", "airlines", "technologies", "systems", "labs", "partners", "committee", "department", "society", "club", "college", "school", "hospital", "union", "party", "authority", "commission", "organization", "organisation", "enterprises", "industries", "motors", "records", "studios", "press", "times", "post", "news"]);
const FIRST_NAMES = new Set(
  "james john robert michael william david richard joseph thomas charles christopher daniel matthew anthony mark donald steven paul andrew joshua kenneth kevin brian george timothy ronald edward jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin samuel gregory alexander frank patrick raymond jack dennis jerry tyler aaron jose adam nathan henry douglas zachary peter kyle noah ethan jeremy walter christian keith roger terry austin sean gerald carl harold dylan arthur lawrence jordan jesse bryan billy bruce gabriel joe logan albert willie alan juan wayne elijah randy roy vincent ralph eugene russell bobby mason philip louis mary patricia jennifer linda elizabeth barbara susan jessica sarah karen nancy lisa betty margaret sandra ashley kimberly emily donna michelle carol amanda dorothy melissa deborah stephanie rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen samantha katherine christine debra rachel carolyn janet catherine maria heather diane ruth julie olivia joyce virginia victoria kelly lauren christina joan evelyn judith megan andrea cheryl hannah jacqueline martha gloria teresa ann sara madison frances kathryn janice jean abigail alice julia judy sophia grace denise amber doris marilyn danielle beverly isabella theresa diana natalie brittany charlotte marie kayla alexis lori maya anita raj priya wei li chen ahmed mohammed ali fatima omar sven lars ingrid hans klaus peter pierre jean marie luc sofia carlos pedro luis miguel juan ana".split(/\s+/),
);

const placeNames = new Set<string>();
for (const p of PLACES) for (const n of [p.name, ...p.aliases]) placeNames.add(fold(n));
for (const c of COUNTRIES) for (const n of [c.name, ...c.aliases]) if (n.length > 2) placeNames.add(fold(n));

const ABBREVIATIONS = new Set(["dr", "mr", "mrs", "ms", "miss", "prof", "sr", "jr", "st", "vs", "etc", "inc", "ltd", "corp", "co", "llc", "no", "mt", "gen", "col", "capt", "sen", "rep", "gov", "lt", "fig", "approx", "dept"]);
/** Acronyms of titles and everyday terms that are not the name of an organisation. */
const NOT_ORGS = new Set(["ceo", "cfo", "cto", "coo", "cmo", "vp", "pr", "hr", "it", "ai", "tv", "ok", "pdf", "csv", "usd", "eur", "gbp", "faq", "ceos", "mba", "phd", "id", "ui", "ux", "api", "sql", "pm", "am"]);
const isCapitalized = (w: string): boolean => /^\p{Lu}[\p{L}'’-]*$/u.test(w);
const isAcronym = (w: string): boolean => /^\p{Lu}{2,6}$/u.test(w);
const CONNECTORS = new Set(["of", "de", "van", "von", "der", "la", "le", "del", "and", "&", "the", "for"]);

interface Token {
  text: string;
  start: number;
  end: number;
}

/** The words and the marks between them, in order. A full stop stays with its word only for an abbreviation ("Dr.", "Corp."), an initial ("J.") or a word with a dot inside ("acme.com"). `whole` are stretches (an address) that are one token. */
function wordTokens(s: string, whole: readonly { start: number; end: number }[] = []): Token[] {
  const out: Token[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’.&-]*|[^\s\p{L}\p{N}]/gu;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const start = m.index;
    const inside = whole.find((w) => start >= w.start && start < w.end);
    if (inside) {
      if (start === inside.start) out.push({ text: s.slice(inside.start, inside.end), start: inside.start, end: inside.end });
      re.lastIndex = Math.max(re.lastIndex, inside.end);
      continue;
    }
    const text = m[0];
    const bare = text.replace(/\.+$/, "");
    if (text.endsWith(".") && bare.length > 0 && !bare.includes(".") && !ABBREVIATIONS.has(bare.toLowerCase()) && !/^\p{Lu}$/u.test(bare)) {
      out.push({ text: bare, start, end: start + bare.length });
      out.push({ text: ".", start: start + bare.length, end: start + text.length });
      continue;
    }
    out.push({ text, start, end: start + text.length });
  }
  return out;
}

/** Whether a word at index i begins a sentence (the first word, or the one after . ! ? or a line break). */
function startsSentence(tokens: readonly Token[], i: number, source: string): boolean {
  if (i === 0) return true;
  const prev = tokens[i - 1];
  if (/^[.!?]$/.test(prev.text)) return true;
  // A word that ends in a full stop ends the sentence, unless it is an abbreviation ("Dr.", "Corp.") or an initial ("J.").
  if (/[.!?]$/.test(prev.text) && !ABBREVIATIONS.has(prev.text.replace(/\.$/, "").toLowerCase()) && !/^\p{Lu}\.$/u.test(prev.text)) return true;
  return /\n/.test(source.slice(prev.end, tokens[i].start));
}

/** The entities of a text, in order. Dates, amounts, addresses and the like are found by their shape; people, organisations and places by capital letters, titles, name lists and the built-in places. */
export function findEntities(source: string, only?: readonly string[]): Entity[] {
  const taken: Entity[] = [];
  const overlaps = (a: number, b: number): boolean => taken.some((e) => a < e.end && b > e.start);
  for (const { type, pattern } of PATTERNS) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
      let start = m.index;
      let end = m.index + m[0].length;
      // A year after "in" or "since" is the entity, not the word before it.
      if (type === "DATE" && m[1] !== undefined) {
        start = end - m[1].length;
      }
      if (type === "PHONE" && m[0].replace(/\D/g, "").length < 8) continue;
      // A full stop, comma or bracket after the match belongs to the sentence, not to the entity.
      while (end > start && /[.,;:!?)\]]/.test(source[end - 1])) end--;
      if (!overlaps(start, end)) taken.push({ type, text: source.slice(start, end), start, end });
    }
  }
  // Capitalised runs.
  const tokens = wordTokens(source);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const bare = t.text.replace(/\.$/, "");
    const titled = TITLES.has(bare.toLowerCase()) && isCapitalized(bare) && i + 1 < tokens.length;
    if (!isCapitalized(bare) && !isAcronym(bare)) continue;
    // Extend over capitalised words, and over a connector between two of them ("Bank of England").
    let j = i + 1;
    let last = i;
    while (j < tokens.length) {
      const w = tokens[j].text.replace(/\.$/, "");
      if (tokens[j].start - tokens[last].end > 1 && /\n/.test(source.slice(tokens[last].end, tokens[j].start))) break;
      if (isCapitalized(w) || isAcronym(w)) {
        last = j;
        j++;
      } else if (
        CONNECTORS.has(w.toLowerCase()) &&
        j + 1 < tokens.length &&
        (isCapitalized(tokens[j + 1].text) || isAcronym(tokens[j + 1].text)) &&
        w.toLowerCase() !== "the" &&
        w.toLowerCase() !== "and" &&
        // "Bank of England", "University of Oxford": a connector joins only after a word that names a kind of organisation, or inside a surname ("Ludwig van Beethoven").
        (ORG_WORDS.has(tokens[last].text.replace(/\.$/, "").toLowerCase()) || /^(de|van|von|der|la|le|del)$/.test(w.toLowerCase()))
      ) {
        j++;
      } else break;
    }
    const words = tokens.slice(i, last + 1);
    const span = source.slice(t.start, tokens[last].end).replace(/\.$/, "");
    const start = t.start;
    const end = start + span.length;
    const lower = words.map((w) => w.text.replace(/\.$/, "").toLowerCase());
    const atStart = startsSentence(tokens, i, source);
    let type: string | null = null;
    let from = i;
    if (titled) {
      // "Dr. John Smith": the title is not part of the name.
      if (words.length > 1) {
        type = "PERSON";
        from = i + 1;
      }
    }
    if (type === null) {
      const placeMatch = (): { type: string; a: number; b: number } | null => {
        for (let a = 0; a < words.length; a++) for (let b = words.length; b > a; b--) {
          const phrase = fold(words.slice(a, b).map((w) => w.text.replace(/\.$/, "")).join(" "));
          if (placeNames.has(phrase) && !(atStart && a === 0 && b === 1 && ["may", "march", "august", "mark", "bank"].includes(phrase))) return { type: "PLACE", a, b };
        }
        return null;
      };
      if (lower.some((w) => ORG_WORDS.has(w)) && words.length > 1) type = "ORG";
      else if (isAcronym(bare) && words.length === 1 && bare.length >= 2 && !placeNames.has(fold(bare)) && !NOT_ORGS.has(bare.toLowerCase())) type = "ORG";
      else if (FIRST_NAMES.has(lower[0]) && words.length >= 2 && words.length <= 3) type = "PERSON";
      else {
        const place = placeMatch();
        if (place) {
          // The place alone: "in Paris, France" gives two entities; a longer name that merely contains a place stays one.
          if (place.a === 0 && place.b === words.length) type = "PLACE";
          else {
            const a = tokens[i + place.a];
            const b = tokens[i + place.b - 1];
            if (!overlaps(a.start, b.end)) taken.push({ type: "PLACE", text: source.slice(a.start, b.end), start: a.start, end: b.end });
            continue;
          }
        } else if (!atStart || words.length > 1) type = words.length === 1 && atStart ? null : "MISC";
      }
    }
    if (type !== null) {
      const startAt = type === "PERSON" && from > i ? tokens[from].start : start;
      if (!overlaps(startAt, end)) taken.push({ type, text: source.slice(startAt, end), start: startAt, end });
    }
    i = last;
  }
  taken.sort((a, b) => a.start - b.start);
  return only && only.length > 0 ? taken.filter((e) => only.includes(e.type)) : taken;
}

// ---- parts of speech --------------------------------------------------------------------------------------------------------------------

export type PosTag = "NOUN" | "PROPN" | "VERB" | "AUX" | "ADJ" | "ADV" | "DET" | "PRON" | "ADP" | "CCONJ" | "SCONJ" | "NUM" | "PART" | "PUNCT" | "SYM" | "X";

const wordsOf = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const LEXICON = new Map<string, PosTag>();
const add = (tag: PosTag, list: string): void => wordsOf(list).forEach((w) => LEXICON.set(w, tag));
add("DET", "the a an this that these those each every some any no all both either neither another such what which whose my your his her its our their many much few several more most less enough");
add("PRON", "i you he she it we they me him us them myself yourself himself herself itself ourselves themselves who whom whoever whatever someone anyone everyone nobody everybody somebody something anything everything nothing one mine yours hers ours theirs");
add("ADP", "of in on at by for with about against between into through during before after above below from up down over under across along among around behind beyond near off onto out outside per since toward towards until upon within without via");
add("CCONJ", "and or but nor yet so plus");
add("SCONJ", "if because although though while when whenever where wherever whether than unless until once whereas since as");
add("AUX", "is are was were be been being am have has had having do does did will would shall should can could may might must ought 's 're 've 'd 'll 'm");
add("PART", "not n't to's");
add("ADV", "very too also just only still already often never always quite rather almost even ever here there now then soon again however therefore thus perhaps maybe really well far away together instead also yesterday today tomorrow later early indeed else somewhat otherwise anyway");
add("NUM", "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion first second third fourth fifth");
add("ADJ", "good new old big small large great little long high low young important able different various several same other own next last early late best better worse worst public private real full free sure clear major hard easy likely possible national local social political economic financial recent common main whole certain special");
add("VERB", "say says said go goes went gone see sees saw seen take takes took taken make makes made get gets got give gives gave given come comes came know knows knew known think thinks thought find finds found tell tells told become becomes became leave leaves left feel feels felt bring brings brought begin begins began begun keep keeps kept hold holds held write writes wrote written stand stands stood hear hears heard let lets mean means meant set sets meet meets met run runs ran pay pays paid sit sits sat speak speaks spoke spoken lead leads led read reads grow grows grew grown lose loses lost fall falls fell send sends sent build builds built understand understood draw drew break broke spend spent rise rose drive drove buy buys bought wear wore choose chose use uses used work works worked call calls called try tries tried ask asks asked need needs needed want wants wanted look looks looked show shows showed shown play plays played move moves moved live lives lived believe believes believed happen happens happened include includes included continue continues continued change changes changed follow follows followed stop stops stopped create creates created open opens opened walk walks walked offer offers offered remember remembers remembered love loves loved consider considers considered appear appears appeared wait waits waited serve serves served die dies died expect expects expected stay stays stayed reach reaches reached remain remains remained suggest suggests suggested raise raises raised pass passes passed sell sells sold require requires required report reports reported decide decides decided pull pulls pulled sign signs signed review reviews reviewed announce announces announced launch launches launched visit visits visited join joins joined");

const IRREGULAR_PLURAL_NOUNS = new Set(["people", "men", "women", "children", "feet", "teeth", "mice", "data", "media"]);

/** Parts of speech for the words of a text, with the context rules a tagger uses on top of its word list (after a determiner a word is a noun or an adjective; after "to" it is a verb; …). */
export function tagWords(source: string): { word: string; tag: PosTag; start: number; end: number }[] {
  const entities = findEntities(source);
  const tokens = wordTokens(source, entities.filter((e) => e.type === "EMAIL" || e.type === "URL")).filter((t) => t.text !== "");
  const inEntity = (t: Token): Entity | undefined => entities.find((e) => t.start >= e.start && t.end <= e.end && ["PERSON", "ORG", "PLACE", "MISC"].includes(e.type));
  const tags: PosTag[] = tokens.map((t, i) => {
    const w = t.text;
    const lower = w.toLowerCase().replace(/\.$/, "");
    if (/^[^\p{L}\p{N}]$/u.test(w)) return /^[$€£¥%+=<>&#@*^~|\\/]$/.test(w) ? "SYM" : "PUNCT";
    if (/^\d[\d,.]*$/.test(w) || /^\d+(?:st|nd|rd|th)$/i.test(w)) return "NUM";
    if (entities.some((e) => (e.type === "EMAIL" || e.type === "URL") && t.start >= e.start && t.end <= e.end)) return "X";
    if (inEntity(t)) return "PROPN";
    // A title before a name ("Dr.", "Mr.", "President") is part of the name.
    if (TITLES.has(lower) && isCapitalized(w.replace(/\.$/, "")) && i + 1 < tokens.length && isCapitalized(tokens[i + 1].text)) return "PROPN";
    if (LEXICON.has(lower)) return LEXICON.get(lower) as PosTag;
    if (/'s$|’s$/.test(w)) return "PART";
    if (isCapitalized(w) && !startsSentence(tokens, i, source)) return "PROPN";
    if (IRREGULAR_PLURAL_NOUNS.has(lower)) return "NOUN";
    if (/ly$/.test(lower) && lower.length > 4) return "ADV";
    if (/(ous|ful|ive|able|ible|less|ish|ical|ic|al|ary|ent|ant)$/.test(lower) && lower.length > 4) return "ADJ";
    if (/(tion|sion|ment|ness|ity|ship|ism|ist|ance|ence|hood|dom|age|ure)s?$/.test(lower) && lower.length > 4) return "NOUN";
    if (/(ing)$/.test(lower) && lower.length > 4) return "VERB";
    if (/(ed)$/.test(lower) && lower.length > 3) return "VERB";
    if (/(ize|ise|ify|ate)s?$/.test(lower) && lower.length > 4) return "VERB";
    return "NOUN";
  });
  // Context rules, applied in order.
  for (let i = 0; i < tags.length; i++) {
    const prev = i > 0 ? tags[i - 1] : null;
    const prevWord = i > 0 ? tokens[i - 1].text.toLowerCase() : "";
    const lower = tokens[i].text.toLowerCase();
    const next = i + 1 < tags.length ? tags[i + 1] : null;
    // "to" before a verb is the infinitive marker; otherwise it is a preposition.
    if (lower === "to") {
      tags[i] = next === "VERB" || next === "AUX" || (next === "NOUN" && /^(be|have|do|go|see|make|get|take|give)$/.test(tokens[i + 1]?.text.toLowerCase() ?? "")) ? "PART" : "ADP";
      continue;
    }
    if (lower === "that" && prev !== "DET" && (next === "PRON" || next === "DET" || next === "NOUN" || next === "PROPN")) {
      tags[i] = "SCONJ";
      continue;
    }
    if (tags[i] === "VERB" || tags[i] === "NOUN" || tags[i] === "ADJ") {
      // After a determiner or an adjective a word that looks like a verb is a noun ("the building", "a meeting") or an adjective ("the closed door").
      if ((prev === "DET" || prev === "ADJ" || prev === "NUM") && (tags[i] === "VERB" || /(ing|ed)$/.test(lower))) {
        tags[i] = next === "NOUN" || next === "PROPN" ? (/(ed)$/.test(lower) ? "ADJ" : "ADJ") : "NOUN";
        if (tags[i] === "ADJ" && !(next === "NOUN" || next === "PROPN")) tags[i] = "NOUN";
      }
      // After "to", or after a subject pronoun / modal, a base-form word is a verb.
      else if (prev === "PART" || (prev === "PRON" && !["his", "her", "its", "our", "their", "my", "your"].includes(prevWord) && tags[i] === "NOUN" && !/^(people|data)$/.test(lower)) || (prev === "AUX" && /^(be|have|do|go)$/.test(prevWord) === false && tags[i] === "NOUN" && !LEXICON.has(lower))) {
        tags[i] = "VERB";
      } else if (prev === "AUX" && tags[i] === "NOUN" && /^(will|would|can|could|may|might|must|shall|should|did|does|do)$/.test(prevWord)) tags[i] = "VERB";
    }
    // A word the lexicon calls a verb right after a determiner is a noun ("the work", "the report").
    if (tags[i] === "VERB" && prev === "DET" && LEXICON.get(lower) === "VERB" && !/(ed)$/.test(lower)) tags[i] = "NOUN";
    // "-s" words: a noun after a determiner or adjective, a verb after a noun or pronoun subject.
    if (tags[i] === "NOUN" && /s$/.test(lower) && !/(ss|us|is)$/.test(lower) && (prev === "NOUN" || prev === "PROPN" || prev === "PRON") && next !== "NOUN" && LEXICON.get(lower.replace(/s$/, "")) === "VERB") tags[i] = "VERB";
  }
  return tokens.map((t, i) => ({ word: t.text, tag: tags[i], start: t.start, end: t.end }));
}

// ---- a dictionary tagger ----------------------------------------------------------------------------------------------------------------

export interface DictionaryEntry {
  phrase: string;
  label: string;
}

/** The entries written one per line as "phrase = LABEL" (or "phrase, LABEL"; a line with no label gets the label "TERM"). */
export function parseDictionary(text: string): DictionaryEntry[] {
  const entries: DictionaryEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(.*?)\s*(?:=|\t|;|,(?=\s*[A-Za-z_][\w -]*$))\s*([^=;,\t]+)$/.exec(line);
    entries.push(m && m[1].trim() ? { phrase: m[1].trim(), label: m[2].trim() } : { phrase: line, label: "TERM" });
  }
  return entries;
}

/** The phrases of the dictionary found in a text, longest first at each place, not overlapping, matching whole words without regard to case. */
export function dictionaryTags(source: string, entries: readonly DictionaryEntry[], options: { matchCase?: boolean } = {}): Entity[] {
  const found: Entity[] = [];
  const sorted = [...entries].sort((a, b) => b.phrase.length - a.phrase.length);
  const flags = options.matchCase ? "gu" : "giu";
  for (const entry of sorted) {
    const escaped = entry.phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, flags);
    for (let m = re.exec(source); m; m = re.exec(source)) {
      const start = m.index;
      const end = start + m[0].length;
      if (!found.some((e) => start < e.end && end > e.start)) found.push({ type: entry.label, text: m[0], start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
