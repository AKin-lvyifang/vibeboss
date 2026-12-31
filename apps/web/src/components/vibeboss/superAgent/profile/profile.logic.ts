import type {
  SuperAgentLevel,
  SuperAgentPassage,
  SuperAgentProfile,
} from "@t3tools/contracts/vibebossSuperAgent";

export interface TextPiece {
  readonly text: string;
  readonly marked: boolean;
  /** Too short to be split over two lines. */
  readonly unbroken?: boolean;
}

const MARK = /==(\S(?:.*?\S)?)==/g;

/** `==word==` is what the Super Agent marked. Everything else is plain text. */
export function splitMarks(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let end = 0;
  for (const match of text.matchAll(MARK)) {
    if (match.index > end) pieces.push({ text: text.slice(end, match.index), marked: false });
    pieces.push({ text: match[1]!, marked: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) pieces.push({ text: text.slice(end), marked: false });
  return pieces;
}

export function stripMarks(text: string): string {
  return text.replace(MARK, "$1");
}

/** The editor shows no marks, so an edit puts them back on every marked phrase it kept. */
export function restoreMarks(plain: string, source: string): string {
  const phrases = splitMarks(source).filter((piece) => piece.marked);
  let result = "";
  let rest = plain;
  while (rest !== "") {
    let next: { at: number; index: number } | null = null;
    for (const [index, phrase] of phrases.entries()) {
      const at = rest.indexOf(phrase.text);
      if (at !== -1 && (next === null || at < next.at)) next = { at, index };
    }
    if (next === null) break;
    const [phrase] = phrases.splice(next.index, 1);
    result += `${rest.slice(0, next.at)}==${phrase!.text}==`;
    rest = rest.slice(next.at + phrase!.text.length);
  }
  return result + rest;
}

export type PassageLayout =
  | { readonly kind: "terms"; readonly lead: string; readonly terms: readonly string[] }
  | {
      readonly kind: "prose";
      readonly first: readonly TextPiece[];
      /** Starts on its own line where the page is wide. */
      readonly rest: readonly TextPiece[];
    };

// A line at the page's widest holds 33 full-width characters.
const LINE_WIDTH = 32;
const SENTENCE_END = /[。！？]/;

function fullWidthLength(text: string): number {
  let width = 0;
  for (const char of text) width += char.codePointAt(0)! >= 0x2e80 ? 1 : 0.5;
  return width;
}

/** The passage that lists the user's own words: a lead ending in a colon, then the words. */
function layoutTerms(text: string, words: readonly string[]) {
  const starts: number[] = [];
  let end = 0;
  const found = words
    .map((word) => ({ word, at: text.indexOf(word) }))
    .filter(({ word, at }) => word !== "" && at !== -1)
    .sort((a, b) => a.at - b.at || b.word.length - a.word.length);
  for (const { word, at } of found) {
    if (at < end) continue;
    starts.push(at);
    end = at + word.length;
  }
  const lead = text.slice(0, starts[0] ?? 0);
  if (starts.length < 2 || !/[：:]\s*$/.test(lead)) return null;
  return {
    kind: "terms" as const,
    lead,
    terms: starts.map((start, index) => text.slice(start, starts[index + 1])),
  };
}

// "你是方哥，产品经理，没写过代码。业余…": the last of three clauses, where more text follows.
// Anything longer than this could outgrow a phone's line.
const SHORT_CLAUSE = /(?<=，[^，]+，)[^，、；：。！？\s]{1,7}[。！？](?=.)/;

function keepShortClause(pieces: readonly TextPiece[]): TextPiece[] {
  const at = pieces.findIndex((piece) => SENTENCE_END.test(piece.text));
  const piece = pieces[at];
  const clause = piece?.text.match(SHORT_CLAUSE);
  if (!piece || !clause || piece.marked) return [...pieces];
  const start = clause.index!;
  const end = start + clause[0].length;
  return [
    ...pieces.slice(0, at),
    { ...piece, text: piece.text.slice(0, start) },
    { ...piece, text: clause[0], unbroken: true },
    { ...piece, text: piece.text.slice(end) },
    ...pieces.slice(at + 1),
  ].filter(({ text }) => text !== "");
}

/** A passage too long for one line breaks after its first sentence rather than mid-sentence. */
export function layoutPassage(text: string, words: readonly string[]): PassageLayout {
  const plain = stripMarks(text);
  const terms = layoutTerms(plain, words);
  if (terms !== null) return terms;
  const pieces = splitMarks(text);
  const sentenceEnd = plain.search(SENTENCE_END) + 1;
  if (
    sentenceEnd === 0 ||
    sentenceEnd === plain.length ||
    plain.includes("\n") ||
    fullWidthLength(plain) <= LINE_WIDTH
  ) {
    return { kind: "prose", first: keepShortClause(pieces), rest: [] };
  }
  const first: TextPiece[] = [];
  const rest: TextPiece[] = [];
  let offset = 0;
  for (const piece of pieces) {
    const cut = Math.min(Math.max(sentenceEnd - offset, 0), piece.text.length);
    if (cut > 0) first.push({ ...piece, text: piece.text.slice(0, cut) });
    if (cut < piece.text.length) rest.push({ ...piece, text: piece.text.slice(cut) });
    offset += piece.text.length;
  }
  return { kind: "prose", first, rest };
}

export type ProfileChapters = SuperAgentProfile["chapters"];

export interface PassageEdit {
  readonly id: string;
  readonly index: number;
}

/** Another change can renumber the passages. The edit then stays at its place on the page. */
export function editedIndex(
  passages: readonly SuperAgentPassage[],
  edit: PassageEdit | null,
): number {
  if (edit === null) return -1;
  const index = passages.findIndex((passage) => passage.id === edit.id);
  return index === -1 ? Math.min(edit.index, passages.length - 1) : index;
}

/** How far the experience bar is filled, from 0 to 1. */
export function meterFill(level: Pick<SuperAgentLevel, "points" | "target">): number {
  if (level.target <= 0) return 0;
  return Math.min(Math.max(level.points / level.target, 0), 1);
}

/** hold, fill the bar, show it full, then stars and the new level. */
export type LevelUpStep = "hold" | "fill" | "full" | "burst";

export interface LevelUpFrame {
  /** Milliseconds from the start. */
  readonly at: number;
  /** Null once it is over. */
  readonly step: LevelUpStep | null;
  readonly level: SuperAgentLevel;
  readonly fill: number;
}

export function levelUpTimeline(
  from: SuperAgentLevel,
  to: SuperAgentLevel,
): readonly LevelUpFrame[] {
  const full = { ...from, points: from.target };
  return [
    { at: 0, step: "hold", level: from, fill: meterFill(from) },
    { at: 140, step: "fill", level: from, fill: 1 },
    { at: 680, step: "full", level: full, fill: 1 },
    { at: 840, step: "burst", level: to, fill: meterFill(to) },
    { at: 2390, step: null, level: to, fill: meterFill(to) },
  ];
}

export const LEVEL_UP_SPARKS = Array.from({ length: 16 }, (_, i) => ({
  dx: (i % 2 ? 1 : -1) * (55 + ((i * 19) % 72)),
  dy: -(38 + ((i * 43) % 157)),
  delay: (i % 5) * 61,
}));

const two = (value: number) => String(value).padStart(2, "0");

/** 1-01 01:26, in local time. */
export function changeTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${date.getMonth() + 1}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** Story dates arrive as written in the file. A full date loses its year. */
export function storyDate(date: string): string {
  const match = /^\d{4}-(\d{1,2})-(\d{1,2})/.exec(date);
  return match ? `${Number(match[1])}-${two(Number(match[2]))}` : date;
}
