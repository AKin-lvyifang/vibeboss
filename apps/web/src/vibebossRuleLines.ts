import { diffLines } from "diff";

const linesOf = (text: string) => text.split("\n").filter((line) => line.trim() !== "");

export const countLines = (text: string) => linesOf(text).length;

/** A rule line as prose, without its list marker. */
export const ruleSentence = (line: string) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");

export interface RuleLineChanges {
  /** Lines only `after` has. */
  readonly added: ReadonlyArray<string>;
  /** Lines only `before` has. */
  readonly removed: ReadonlyArray<string>;
  /** Neighbouring lines that replaced each other. */
  readonly changed: ReadonlyArray<{
    readonly before: ReadonlyArray<string>;
    readonly after: ReadonlyArray<string>;
  }>;
}

/** Line changes from `before` to `after`; blank lines never count. */
export function ruleLineChanges(before: string, after: string): RuleLineChanges {
  const text = (value: string) => linesOf(value).join("\n") + "\n";
  const added: string[] = [];
  const removed: string[] = [];
  const changed: Array<RuleLineChanges["changed"][number]> = [];
  let gone: string[] = [];
  let fresh: string[] = [];
  const close = () => {
    if (gone.length > 0 && fresh.length > 0) changed.push({ before: gone, after: fresh });
    else {
      added.push(...fresh);
      removed.push(...gone);
    }
    gone = [];
    fresh = [];
  };
  for (const part of diffLines(text(before), text(after))) {
    if (part.added) fresh.push(...linesOf(part.value));
    else if (part.removed) gone.push(...linesOf(part.value));
    else close();
  }
  close();
  return { added, removed, changed };
}
