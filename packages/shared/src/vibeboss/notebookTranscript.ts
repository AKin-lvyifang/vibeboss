// Notebook extraction replays saved stream edits in their original display columns.
import { eastAsianWidth } from "get-east-asian-width";

/** Canonical SGR parameters; empty means default style. */
interface Run {
  readonly pen: string;
  readonly text: string;
}
type Line = ReadonlyArray<Run>;

const TAB_WIDTH = 8;
const CSI = /(?:\u001b\0*\[|\u009b)([0-?\0]*)([ -/][ -/\0]*)?([@-~])/uy;
const ESC = "\u001b";
const ZERO_WIDTH = /[\p{Mark}\p{Default_Ignorable_Code_Point}]/u;
const ASCII = /^[\x00-\x7f]*$/u;
const LEADING_MARKS = /^[\p{Mark}\p{Default_Ignorable_Code_Point}]*/u;

// Redraws re-measure the same glyphs on every overwrite, and the Unicode lookups dominate replay.
const nonAsciiWidths = new Map<number, number>();

function characterWidth(character: string): number {
  const code = character.codePointAt(0)!;
  if (code < 128) return 1;
  let width = nonAsciiWidths.get(code);
  if (width === undefined) {
    width = ZERO_WIDTH.test(character) ? 0 : eastAsianWidth(code);
    if (nonAsciiWidths.size >= 4_096) nonAsciiWidths.clear();
    nonAsciiWidths.set(code, width);
  }
  return width;
}

function textWidth(text: string): number {
  if (ASCII.test(text)) return text.length;
  let width = 0;
  for (const character of text) width += characterWidth(character);
  return width;
}

function sliceLine(
  line: Line,
  start: number,
  end: number,
  includeLeadingMarks = start === 0 && end > 0,
): Array<Run> {
  const out: Array<Run> = [];
  if (start >= end && !includeLeadingMarks) return out;
  let col = 0;
  let base = 0;
  let baseEnd = 0;
  for (const run of line) {
    if (col > end) break;
    if (ASCII.test(run.text)) {
      const runEnd = col + run.text.length;
      if (runEnd > start && col < end) {
        pushRun(out, {
          pen: run.pen,
          text: run.text.slice(Math.max(0, start - col), Math.min(run.text.length, end - col)),
        });
      }
      base = runEnd - 1;
      baseEnd = runEnd;
      col = runEnd;
      continue;
    }
    let text = "";
    for (const character of run.text) {
      if (col > end) break;
      const width = characterWidth(character);
      if (width > 0) {
        base = col;
        baseEnd = col + width;
      }
      if (width === 0) {
        const keep =
          baseEnd === 0 ? includeLeadingMarks : base >= start && base < end && baseEnd <= end;
        if (keep) text += character;
      } else if (col < end && col + width > start) {
        // Overwriting either half of a wide glyph clears that glyph's other cell.
        text +=
          col >= start && col + width <= end
            ? character
            : " ".repeat(Math.min(end, col + width) - Math.max(start, col));
      }
      col += width;
    }
    pushRun(out, { pen: run.pen, text });
  }
  return out;
}

function pushRun(runs: Array<Run>, run: Run): void {
  if (run.text.length === 0) return;
  const last = runs.at(-1);
  if (last !== undefined && last.pen === run.pen) {
    runs[runs.length - 1] = { pen: last.pen, text: last.text + run.text };
  } else {
    runs.push(run);
  }
}

const STRING_SEQUENCE_INTRODUCERS = new Set(["]", "P", "X", "_", "^"]);

/** Length of a complete escape sequence whose introducer follows `index`, or -1 if unfinished. */
function escapeLength(input: string, index: number, next = input[index + 1]): number {
  if (next === undefined) return -1;
  // A second ESC restarts the sequence.
  if (next === ESC) return 1;
  if (next === "[") {
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      const code = input.charCodeAt(cursor);
      // Like xterm.js, a new ESC cancels an unfinished CSI so the next sequence parses intact.
      if (code === 0x1b) return cursor - index;
      // CAN and SUB cancel the CSI and are consumed.
      if (code === 0x18 || code === 0x1a) return cursor - index + 1;
      if (code >= 0x40 && code <= 0x7e) return cursor - index + 1;
      // Like xterm.js, a non-ASCII code point aborts the CSI and is consumed, both halves of a surrogate pair.
      if (code >= 0x80) {
        if (code >= 0xd800 && code <= 0xdbff) {
          if (cursor + 1 >= input.length) return -1;
          const low = input.charCodeAt(cursor + 1);
          if (low >= 0xdc00 && low <= 0xdfff) return cursor - index + 2;
        }
        return cursor - index + 1;
      }
    }
    return -1;
  }
  if (STRING_SEQUENCE_INTRODUCERS.has(next)) {
    // ST (and BEL for OSC) ends string sequences; also stop at newlines so stray binary introducers cannot hide later output.
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      if (next === "]" && input[cursor] === "\u0007") return cursor - index + 1;
      if ("\u0018\u001a\u009c".includes(input[cursor]!)) return cursor - index + 1;
      if (input[cursor] === "\n") return cursor - index;
      // Like xterm.js, an ESC that does not start ST ends the string and begins the next sequence.
      if (input[cursor] === ESC) {
        if (cursor + 1 >= input.length) return -1;
        return input[cursor + 1] === "\\" ? cursor - index + 2 : cursor - index;
      }
    }
    return -1;
  }
  // ECMA-35: any intermediate bytes (0x20-0x2F, e.g. charset designations, DECALN) precede one final byte.
  // NUL padding between them is skipped, as xterm.js does.
  let cursor = index + 1;
  while (cursor < input.length) {
    const code = input.charCodeAt(cursor);
    if (code !== 0x00 && (code < 0x20 || code > 0x2f)) break;
    cursor += 1;
  }
  if (cursor >= input.length) return -1;
  // After intermediates, a control or ESC is not a final byte; end before it so it is still processed.
  const final = input.charCodeAt(cursor);
  if (cursor > index + 1 && (final < 0x30 || final > 0x7e)) return cursor - index;
  if (final >= 0xd800 && final <= 0xdbff) {
    if (cursor + 1 >= input.length) return -1;
    const low = input.charCodeAt(cursor + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return cursor - index + 2;
  }
  return cursor - index + 1;
}

// Both renderers address columns the same way. Each bounds the result to its own screen.
function cursorColumn(command: string, col: number, distance: number, second?: number) {
  switch (command) {
    case "C":
    case "a":
      return col + distance;
    case "D":
      return col - distance;
    case "G":
    case "`":
      return distance - 1;
    case "H":
    case "f":
      return (second || 1) - 1;
    case "I":
      return (Math.floor(col / TAB_WIDTH) + distance) * TAB_WIDTH;
    case "Z":
      return Math.max(0, (Math.ceil(col / TAB_WIDTH) - distance) * TAB_WIDTH);
  }
}

// Consecutive deletes leave the cursor in place. Shift the suffix only once.
function deleteRun(text: string, end: number, count: number) {
  while (end < text.length) {
    CSI.lastIndex = end;
    const next = CSI.exec(text);
    if (!next || next[2] || next[3] !== "P") break;
    const params = next[1]!.replaceAll("\0", "");
    if (!/^[\d;]*$/u.test(params)) break;
    count += Number(params.split(";", 1)[0]) || 1;
    end = CSI.lastIndex;
  }
  return { end, count };
}

// Colours and the cursor, erase and mode controls a saved transcript cannot replay, plus
// charset designations (`tput sgr0` emits ESC ( B) and cursor save/restore and keypad modes.
const PLAIN_TEXT_ESCAPES = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|[ -/]+[0-~]|[78=>])`, "gu");

function terminalOutputPlainText(text: string): string {
  return text.replace(PLAIN_TEXT_ESCAPES, "");
}

// tqdm redraws a progress bar after a carriage return; JupyterLab shows only what the last
// redraws leave on the line. Walking the frames from the last keeps this linear.
function lastFrame(line: string): string {
  if (!line.includes("\r")) return line;
  const frames = line.split("\r");
  let row = frames.pop()!;
  // A tab can skip over cells left by an earlier frame.
  if (line.includes("\t")) return replaySavedLine(line, "redraw") ?? row;
  let width = textWidth(row);
  // Marks before a line's first glyph survive every later repaint, as in appendTerminalOutput.
  let leadingMarks = "";
  for (const frame of frames.reverse()) {
    leadingMarks = LEADING_MARKS.exec(frame)![0] + leadingMarks;
    const frameWidth = textWidth(frame);
    if (frameWidth <= width) continue;
    row += sliceLine([{ pen: "", text: frame }], width, frameWidth, false)[0]?.text ?? "";
    width = frameWidth;
  }
  return leadingMarks + row;
}

function terminalOutputCollapseRedraws(text: string): string {
  if (!/\r(?!\n)/.test(text)) return text;
  const normalized = text.replaceAll("\r\n", "\n");
  let result = "";
  let start = 0;
  for (let at = normalized.indexOf("\r"); at !== -1; at = normalized.indexOf("\r", start)) {
    const line = normalized.lastIndexOf("\n", at) + 1;
    const newline = normalized.indexOf("\n", at);
    const end = newline === -1 ? normalized.length : newline;
    result += normalized.slice(start, line) + lastFrame(normalized.slice(line, end));
    start = end;
  }
  return result + normalized.slice(start);
}

const SAVED_STRING_END = /\u001b(?:\0*\\)?|\u009c|[\u0018\u001a]/gu;
const SAVED_OSC_END = /\u001b(?:\0*\\)?|\u009c|[\u0007\u0018\u001a]/gu;
// One CSI I can ask for any number of stops. Bounding what each may open keeps replay linear.
const SAVED_TAB_REACH = 32 * TAB_WIDTH;

function savedStringTerminator(text: string, start: number, osc: boolean) {
  const end = osc ? SAVED_OSC_END : SAVED_STRING_END;
  end.lastIndex = start;
  return end.exec(text);
}

// Removing a title must not let the next character finish a command its ESC canceled.
// With `pastComplete`, that also holds for a command canceled by the complete escapes that
// end the text, which a later strip removes.
function beforeCanceledEscapes(text: string, pastComplete = false): string {
  let end = text.length;
  let kept = "";
  for (let at = end - 1; at >= 0 && text[at] !== "\n"; at -= 1) {
    if (text[at] !== ESC && text[at] !== "\u009b") continue;
    const raw = text.slice(at, end);
    const command =
      text[at] === "\u009b" ? ESC + "[" + raw.slice(1) : raw.replace(/^\u001b\0+/u, ESC);
    const size = escapeLength(command, 0);
    if (size !== -1) {
      if (!pastComplete || size !== command.length) break;
      kept = raw + kept;
    }
    end = at;
  }
  return text.slice(0, end) + kept;
}

function stripSavedOsc(text: string): string {
  const start = /\u001b\0*[\]PX^_]|[\u0090\u0098\u009d-\u009f]/gu;
  let result = "";
  let cursor = 0;
  let interrupted: { from: number; at: number } | undefined;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const osc = match[0].endsWith("]") || match[0] === "\u009d";
    const terminator = savedStringTerminator(text, start.lastIndex, osc);
    if (!terminator) break;
    const from: number = interrupted?.at === match.index ? interrupted.from : match.index;
    // If an OSC interrupts a string, removing it must not leave the first string open.
    if (terminator[0] === ESC) {
      interrupted = { from, at: terminator.index };
      start.lastIndex = terminator.index;
      continue;
    }
    interrupted = undefined;
    start.lastIndex = terminator.index + terminator[0].length;
    if (!osc) continue;
    result += beforeCanceledEscapes(text.slice(cursor, from));
    cursor = start.lastIndex;
  }
  return result + text.slice(cursor);
}

/** Replays saved horizontal edits in original columns, without a terminal scrollback limit.
 * Undefined when erases would revisit too many columns, so hostile input stays linear. */
function terminalOutputReplayLineEdits(line: string): string | undefined {
  // Erasing the columns a forward tab skipped can exhaust the budget. The erases still apply
  // without the tabs, and giving up on them would bring erased text back.
  return replaySavedLine(line, "edits") ?? replaySavedLine(line, "edits", false);
}

function replaySavedLine(
  line: string,
  mode: "edits" | "redraw",
  forwardTabs = true,
): string | undefined {
  const replayEdits = mode === "edits";
  let columnLimit = line.length + (line.split("\t").length - 1) * (TAB_WIDTH - 1);
  // Zero is blank, one continues a wide glyph, and other values encode code points.
  let columns = new Uint32Array(0);
  const prefixes = new Map<number, string>();
  const suffixes = new Map<number, string>();
  let base: number | undefined;
  let wrotePrefix = false;
  let length = 0;
  let col = 0;
  let savedCol: number | undefined;
  // Columns in the cleared prefix are blank except for the span written since the erase.
  let clearedPrefix = 0;
  let dirtyStart = Infinity;
  let dirtyEnd = 0;
  let plainParts: string[] | undefined = replayEdits ? [] : undefined;
  let plainStart = 0;
  let eraseBudget = 4 * columnLimit;
  let deleteBudget = 4 * columnLimit;
  // A short REP sequence can draw a full-width rule. Bound expansion including combining marks.
  let repeatBudget = Math.max(256, 4 * line.length);

  const skipControl = (start: number, end: number) => {
    if (start > plainStart) plainParts?.push(line.slice(plainStart, start));
    plainStart = end;
  };

  const moveTo = (next: number) => {
    base = undefined;
    wrotePrefix = false;
    col = next;
  };

  const restoreColumn = () => {
    if (savedCol === undefined) return;
    if (savedCol !== col) plainParts = undefined;
    moveTo(savedCol);
  };

  const clearBoundary = (at: number) => {
    if (columns[at] !== 1) return;
    suffixes.delete(at - 1);
    columns[at - 1] = 0;
    columns[at] = 0;
  };

  const clearRange = (start: number, end: number, keepLeadingMarks = false): boolean => {
    if (start >= end) return true;
    eraseBudget -= end - start;
    if (eraseBudget < 0) return false;
    columns.fill(0, start, end);
    if (prefixes.size > 0 || suffixes.size > 0) {
      for (let at = start; at < end; at += 1) {
        if (at !== 0 || !keepLeadingMarks) prefixes.delete(at);
        suffixes.delete(at);
      }
    }
    return true;
  };

  const erase = (mode: number): boolean => {
    plainParts = undefined;
    if (mode !== 0) base = undefined;
    wrotePrefix = false;
    if (mode === 2) {
      eraseBudget -= length;
      if (eraseBudget < 0) return false;
      columns.fill(0, 0, length);
      length = 0;
      clearedPrefix = 0;
      dirtyStart = Infinity;
      dirtyEnd = 0;
      prefixes.clear();
      suffixes.clear();
      return true;
    }
    const boundary = Math.min(length, mode === 0 ? col : col + 1);
    if (mode === 0) {
      prefixes.delete(length);
      clearBoundary(boundary);
      if (!clearRange(boundary, length)) return false;
      length = boundary;
      clearedPrefix = Math.min(clearedPrefix, boundary);
      dirtyEnd = Math.min(dirtyEnd, boundary);
    } else {
      clearBoundary(boundary);
      if (!clearRange(dirtyStart, Math.min(dirtyEnd, boundary))) return false;
      if (!clearRange(clearedPrefix, boundary)) return false;
      clearedPrefix = Math.max(clearedPrefix, boundary);
      dirtyStart = Math.max(dirtyStart, boundary);
    }
    if (dirtyStart >= dirtyEnd) {
      dirtyStart = Infinity;
      dirtyEnd = 0;
    }
    return true;
  };

  for (let index = 0; index < line.length;) {
    const point = line.codePointAt(index)!;
    if (point === 0x1b || (point >= 0x80 && point <= 0x9f)) {
      const start = index;
      CSI.lastIndex = index;
      const csi = CSI.exec(line);
      if (csi) {
        index = CSI.lastIndex;
        skipControl(start, index);
        if (!replayEdits) continue;
        const [, rawParams, intermediates, command] = csi;
        const params = rawParams!.replaceAll("\0", "");
        if (intermediates || !/^[\d;]*$/u.test(params)) continue;
        const [first, second] = params.split(";", 2).map(Number);
        const distance = first || 1;
        if (command === "K" && (first === 0 || first === 1 || first === 2)) {
          if (!erase(first)) return undefined;
        } else if (command === "J" && first === 0 && second === undefined && col < length) {
          const marks = prefixes.get(col);
          if (marks && col > 0 && columns[col] !== 1) {
            const previous = col - (columns[col - 1] === 1 ? 2 : 1);
            suffixes.set(previous, (suffixes.get(previous) ?? "") + marks);
          }
          if (!erase(0)) return undefined;
        } else if (command === "b") {
          const width = columns[col - 1] === 1 ? 2 : 1;
          const at = col - width;
          // As in live output, an erased cell or a cursor splitting a wide glyph repeats a space.
          const split = columns[col] === 1;
          if (at < 0 || at >= length) continue;
          const cell = columns[at] ?? 0;
          const repeated = split || cell === 0 ? 0x20 : cell - 2;
          plainParts = undefined;
          const marks = split ? undefined : suffixes.get(at);
          const cost = width + (marks?.length ?? 0);
          const copies = Math.min(distance, Math.floor(repeatBudget / cost));
          repeatBudget -= copies * cost;
          eraseBudget += copies * width;
          for (let i = 0; i < copies; i++) write(repeated, marks);
        } else if (command === "X" && col < length) {
          plainParts = undefined;
          const end = Math.min(length, col + distance);
          clearBoundary(col);
          clearBoundary(end);
          if (!clearRange(col, end, true)) return undefined;
        } else if (command === "@" && col < length) {
          plainParts = undefined;
          eraseBudget -= length - col + distance + prefixes.size + suffixes.size;
          if (eraseBudget < 0) return undefined;
          clearBoundary(col);
          const end = length + distance;
          if (end > columns.length) {
            const grown = new Uint32Array(Math.max(end, columns.length * 2));
            grown.set(columns);
            columns = grown;
          }
          columns.copyWithin(col + distance, col, length);
          columns.fill(0, col, col + distance);
          // Marks written at the cursor stay with the glyph before it.
          const shift = (marks: Map<number, string>, from: number) => {
            const moved = [...marks].filter(([at]) => at >= from);
            for (const [at] of moved) marks.delete(at);
            for (const [at, text] of moved) marks.set(at + distance, text);
          };
          shift(prefixes, col + 1);
          shift(suffixes, col);
          length = end;
          base = undefined;
          wrotePrefix = false;
          if (col < clearedPrefix) {
            clearedPrefix = col;
            dirtyEnd = Math.min(dirtyEnd, col);
            if (dirtyStart >= dirtyEnd) {
              dirtyStart = Infinity;
              dirtyEnd = 0;
            }
          }
        } else if (command === "P" && col < length) {
          plainParts = undefined;
          const run = deleteRun(line, index, distance);
          index = run.end;
          const removed = Math.min(length - col, run.count);
          // Deletes have their own budget and are skipped past it, as before CSI P was replayed,
          // so a long run of them cannot exhaust the budget later erases need.
          const cost = length - col + prefixes.size + suffixes.size;
          if (cost > deleteBudget) continue;
          deleteBudget -= cost;
          const delEnd = col + removed;
          const splitStart = columns[col] === 1;
          clearBoundary(col);
          clearBoundary(delEnd);
          const limit = Math.min(length, columns.length);
          if (col < limit) {
            columns.copyWithin(col, Math.min(delEnd, limit), limit);
            columns.fill(0, Math.max(col, limit - removed), limit);
          }
          // Marks written at the cursor stay with the surviving glyph before it.
          const shiftDeleted = (marks: Map<number, string>, from: number, keepFrom: number) => {
            const affected = [...marks].filter(([at]) => at >= from);
            for (const [at] of affected) marks.delete(at);
            for (const [at, text] of affected) {
              if (at >= keepFrom) marks.set(at - removed, text);
            }
          };
          shiftDeleted(prefixes, col === 0 || splitStart ? col : col + 1, delEnd + 1);
          shiftDeleted(suffixes, col, delEnd);
          length -= removed;
          base = undefined;
          wrotePrefix = false;
          if (col < clearedPrefix) {
            clearedPrefix = col;
            dirtyEnd = Math.min(dirtyEnd, col);
            if (dirtyStart >= dirtyEnd) {
              dirtyStart = Infinity;
              dirtyEnd = 0;
            }
          }
        } else if (command === "s") savedCol = col;
        else if (command === "u") restoreColumn();
        else if (command === "E" || command === "F") moveTo(0);
        else {
          const target = cursorColumn(command!, col, distance, second);
          if (target === undefined) continue;
          if (command === "I") {
            if (!forwardTabs) continue;
            const next = Math.min(target, Math.max(length, columnLimit, col + SAVED_TAB_REACH));
            // Count skipped columns like literal tabs for later moves and erases.
            const skipped = Math.min(next - col, SAVED_TAB_REACH);
            columnLimit += skipped;
            eraseBudget += 4 * skipped;
            plainParts = undefined;
            moveTo(next);
          } else {
            if (command === "Z" && target === col) continue;
            if (command !== "H" && command !== "f") plainParts = undefined;
            moveTo(Math.max(0, Math.min(Math.max(length, col, columnLimit), target)));
          }
        }
        continue;
      }
      const esc = point === 0x1b;
      let introducerIndex = index + 1;
      while (esc && line[introducerIndex] === "\0") introducerIndex += 1;
      const introducer = line[introducerIndex] ?? "";
      const osc = point === 0x9d || (esc && introducer === "]");
      if (
        osc ||
        point === 0x90 ||
        point === 0x98 ||
        point === 0x9e ||
        point === 0x9f ||
        (esc && STRING_SEQUENCE_INTRODUCERS.has(introducer))
      ) {
        const terminator = savedStringTerminator(line, esc ? introducerIndex + 1 : index + 1, osc);
        // A bare ESC interrupts the string and begins the next command.
        index = terminator
          ? terminator.index + (terminator[0] === ESC ? 0 : terminator[0].length)
          : line.length;
      } else if (esc) {
        if (replayEdits && introducer === "7") savedCol = col;
        else if (replayEdits && introducer === "8") restoreColumn();
        const escapeStart = introducerIndex - 1;
        const size = escapeLength(line, escapeStart);
        index = size === -1 ? line.length : escapeStart + size;
      } else index += 1;
      skipControl(start, index);
      continue;
    }
    index += point > 0xffff ? 2 : 1;
    if (point === 0x09) {
      moveTo(col + TAB_WIDTH - (col % TAB_WIDTH));
      continue;
    }
    if (point < 0x20) {
      base = undefined;
      wrotePrefix = false;
      if (point === 0x0d) col = 0;
      else if (point === 0x08) {
        plainParts = undefined;
        col = Math.max(0, col - 1);
      }
      continue;
    }
    if (point !== 0x7f) write(point);
  }

  function write(point: number, marks?: string) {
    const character = String.fromCodePoint(point);
    const width = characterWidth(character);
    if (col < clearedPrefix) {
      dirtyStart = Math.min(dirtyStart, col);
      dirtyEnd = Math.max(dirtyEnd, Math.min(clearedPrefix, col + Math.max(1, width)));
    }
    if (width === 0) {
      if (base === undefined) {
        prefixes.set(col, (prefixes.get(col) ?? "") + character);
        wrotePrefix = true;
        length = Math.max(length, col);
      } else suffixes.set(base, (suffixes.get(base) ?? "") + character);
      return;
    }
    const end = col + width;
    if (end > columns.length) {
      const grown = new Uint32Array(Math.max(end, columns.length * 2, 32));
      grown.set(columns);
      columns = grown;
    }
    clearBoundary(col);
    if (columns[end] === 1) columns[end] = 0;
    // Marks before the first cell survive a redraw, just as they do in writeLine.
    if (col !== 0 && !wrotePrefix) prefixes.delete(col);
    if (marks) suffixes.set(col, marks);
    else suffixes.delete(col);
    columns[col] = point + 2;
    if (width === 2) {
      columns[col + 1] = 1;
      prefixes.delete(col + 1);
      suffixes.delete(col + 1);
    }
    base = col;
    wrotePrefix = false;
    col = end;
    length = Math.max(length, end);
  }

  // An apparent edit inside a control string does not activate horizontal replay.
  if (plainParts) {
    plainParts.push(line.slice(plainStart));
    return plainParts.join("");
  }

  const parts: string[] = [];
  let text = "";
  for (let at = 0; at < length; at += 1) {
    const cell = columns[at] ?? 0;
    text +=
      (prefixes.get(at) ?? "") +
      (cell === 0 ? " " : cell === 1 ? "" : String.fromCodePoint(cell - 2)) +
      (suffixes.get(at) ?? "");
    if (text.length >= 4096) {
      parts.push(text);
      text = "";
    }
  }
  parts.push(text, prefixes.get(length) ?? "");
  return parts.join("");
}

const ESC_STRING_END = /\u001b(?:\0*\\)?|\u009c|[\u0018\u001a]/gu;
const OSC_END = /\u001b(?:\0*\\)?|\u009c|[\u0007\u0018\u001a]/gu;
// No final byte, CAN, SUB or non-ASCII character, any of which would end the CSI first.
const UNFINISHED_CSI = /^\u001b\0*\[[\0-\u0017\u0019\u001c-?]*$/u;

// Rewrites each DCS, SOS, PM or APC string that ESC opens, across lines. One that nothing
// ends, as in output cut off inside an image, runs to the end of the text.
// 8-bit openers are letters in latin-1 text ("ž" is 0x9E), so they never reach past their line.
function replaceEscStrings(
  text: string,
  replace: (before: string, controlString: string) => string,
): string {
  const start = /\u001b\0*[PX^_]/gu;
  let result = "";
  let cursor = 0;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    ESC_STRING_END.lastIndex = start.lastIndex;
    const terminator = ESC_STRING_END.exec(text);
    // A bare ESC ends the string and begins the next command.
    const stop = !terminator
      ? text.length
      : terminator.index + (terminator[0] === "\u001b" ? 0 : terminator[0].length);
    result += replace(text.slice(cursor, match.index), text.slice(match.index, stop));
    cursor = start.lastIndex = stop;
  }
  return result + text.slice(cursor);
}

// Drops unfinished escapes canceled by a later ESC, matching live terminal output, while
// keeping 7-bit string payloads intact for replay or downstream OSC stripping.
function dropCanceledEscapes(text: string): string {
  if (!text.includes("\u001b")) return text;
  let result = "";
  let cursor = 0;
  for (let search = 0; ;) {
    const esc = text.indexOf("\u001b", search);
    if (esc === -1) return result + text.slice(cursor);
    if (esc > cursor) {
      const span = text.slice(cursor, esc);
      // A 7-bit CSI with no final byte stays open across lines until this ESC cancels it.
      const kept = UNFINISHED_CSI.test(span) ? "" : beforeCanceledEscapes(span);
      const dropped = span.slice(kept.length);
      // Live output runs controls inside a CSI, so a carriage return still starts a redraw.
      result += /^(?:\u001b\0*\[|\u009b)/u.test(dropped)
        ? kept + dropped.replace(/[^\u0007\b\t\n\v\f\r]/gu, "")
        : kept;
    }
    let after = esc + 1;
    while (text[after] === "\0") after += 1;
    const intro = text[after];
    if (intro && "]PX^_".includes(intro)) {
      const end = intro === "]" ? OSC_END : ESC_STRING_END;
      end.lastIndex = after + 1;
      const terminator = end.exec(text);
      if (!terminator) return result + text.slice(esc);
      const bareEsc = terminator[0] === "\u001b";
      const stop = terminator.index + (bareEsc ? 0 : terminator[0].length);
      // Let a bare-ESC OSC pass through beforeCanceledEscapes so same-line ones drop
      // without eating later lines; keep non-OSC strings so stream replay hides them.
      if (!bareEsc || intro !== "]") result += text.slice(esc, stop);
      cursor = bareEsc && intro === "]" ? esc : stop;
      search = stop;
      continue;
    }
    cursor = esc;
    search = after;
  }
}

// Anything but colors and styles (SGR). Every cleanup below leaves text without these unchanged.
const COMPLEX_CONTROL = /[\b\u0080-\u009f]|\u001b(?!\[[\d;]*m)/u;

const stripEscStrings = (text: string) =>
  dropCanceledEscapes(replaceEscStrings(text, (before) => beforeCanceledEscapes(before, true)));

// Drops control strings and unfinished escapes canceled by a later ESC.
export const notebookStripEscStrings = (text: string) =>
  COMPLEX_CONTROL.test(text) ? stripEscStrings(text) : text;

const LINE_EDIT =
  /(?:\u001b\0*\[|\u009b)(?:[\d;\0]*[@CDGIKPXZ`ab]|[0\0]*J|\0*[su])|\u001b\0*[78c]|\u0008/u;

const CONTROL_STRING = /\u001b\0*[PX^_]|[\u0090\u0098\u009e\u009f]/u;
// NEL and ESC E start a new line, as in live command output. A NEL inside a DCS, SOS, PM
// or APC payload stays hidden there, while any ESC ends the payload.
const NEXT_LINE = new RegExp(
  `((?:${CONTROL_STRING.source})[^\\u001b\\u009c\\u0018\\u001a\\n]*)|\\u001b\\0*E|\\u0085`,
  "gu",
);

export function notebookStreamText(
  text: string,
  stripControls: (text: string) => string = terminalOutputPlainText,
): string {
  if (!COMPLEX_CONTROL.test(text)) return terminalOutputCollapseRedraws(stripControls(text));
  // A payload that spans lines joins its first row, where replay hides it like any other.
  text = replaceEscStrings(
    stripSavedOsc(text),
    (before, controlString) =>
      beforeCanceledEscapes(before, true) + controlString.replace(/\r?\n/gu, ""),
  );
  // Drop escapes canceled by any later ESC before turning ESC E into a newline.
  text = dropCanceledEscapes(text).replace(NEXT_LINE, (match, payload) => (payload ? match : "\n"));
  if (!LINE_EDIT.test(text) && !CONTROL_STRING.test(text))
    return terminalOutputCollapseRedraws(stripControls(text));

  // Replay horizontal edits, including cursor restores within a line. Keep each line
  // independent so a saved stream cannot overwrite previous rows.
  const lines = text.split(/(\r?\n)/u);
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index]!;
    // Replay also hides control strings that a new line split from the row's edits.
    lines[index] =
      LINE_EDIT.test(line) || CONTROL_STRING.test(line)
        ? (terminalOutputReplayLineEdits(line) ?? stripControls(line))
        : stripControls(line);
  }
  return terminalOutputCollapseRedraws(lines.join(""));
}
