import type { MemoryProposal, MemoryProposalItem } from "@t3tools/contracts/vibebossMemoryProposal";

/** A run of text that either stayed the same or changed between two versions. */
export interface DiffSegment {
  readonly text: string;
  readonly changed: boolean;
}

export interface DiffLine {
  readonly sign: "-" | "+";
  readonly segments: ReadonlyArray<DiffSegment>;
}

const segments = (head: string, middle: string, tail: string): DiffSegment[] =>
  [
    { text: head, changed: false },
    { text: middle, changed: true },
    { text: tail, changed: false },
  ].filter((segment) => segment.text !== "");

/** Marks what changed inside one line: everything between the shared start and the shared end. */
export function diffInline(
  before: string,
  after: string,
): { readonly before: DiffSegment[]; readonly after: DiffSegment[] } {
  const a = [...before];
  const b = [...after];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const head = a.slice(0, start).join("");
  return {
    before: segments(
      head,
      a.slice(start, a.length - end).join(""),
      a.slice(a.length - end).join(""),
    ),
    after: segments(
      head,
      b.slice(start, b.length - end).join(""),
      b.slice(b.length - end).join(""),
    ),
  };
}

/**
 * The removed and added lines of a change, each with the changed words marked. Lines both sides
 * share at the start and end are left out; a removed line pairs with the added line in its place.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const removed = a.slice(start, a.length - end);
  const added = b.slice(start, b.length - end);
  const pairs = Math.min(removed.length, added.length);
  const lines: DiffLine[] = [];
  removed.forEach((line, index) => {
    const pair = index < pairs ? diffInline(line, added[index] ?? "").before : null;
    lines.push({ sign: "-", segments: pair ?? [{ text: line, changed: false }] });
  });
  added.forEach((line, index) => {
    const pair = index < pairs ? diffInline(removed[index] ?? "", line).after : null;
    lines.push({ sign: "+", segments: pair ?? [{ text: line, changed: false }] });
  });
  return lines;
}

export const isRuleItem = (item: Pick<MemoryProposalItem, "destination">) =>
  item.destination.kind === "lead_rules";

/** A change to existing words; the card shows it as before and after instead of the bare text. */
export const showsChange = (item: Pick<MemoryProposalItem, "changeKind">) =>
  item.changeKind === "replace" || item.changeKind === "edit";

export const pendingItems = (proposal: Pick<MemoryProposal, "items">) =>
  proposal.items.filter((item) => item.state === "pending");

export type ProposalHeading =
  | { readonly kind: "done" }
  | { readonly kind: "rules" }
  | { readonly kind: "pending"; readonly count: number; readonly many: boolean };

export function proposalHeading(proposal: Pick<MemoryProposal, "items">): ProposalHeading {
  const pending = pendingItems(proposal).length;
  if (pending === 0) return { kind: "done" };
  if (proposal.items.length > 0 && proposal.items.every(isRuleItem)) return { kind: "rules" };
  return { kind: "pending", count: pending, many: proposal.items.length > 1 };
}

let requestCounter = 0;
/** Unique per click so a retried request is recognized by the server and answered once. */
export const newClientRequestId = () =>
  `${Date.now().toString(36)}-${(requestCounter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The icon a destination shows: a registered file under a skills folder reads as a skill. */
export function destinationIcon(
  destination: Pick<MemoryProposalItem["destination"], "kind" | "label">,
): MemoryProposalItem["destination"]["kind"] | "skill" {
  if (destination.kind === "file" && /^(技能|skill\b)/iu.test(destination.label.trim())) {
    return "skill";
  }
  return destination.kind;
}

/** Older cards carry no flag; their text was cut at 600 characters and ends with an ellipsis. */
export const isTextTruncated = (item: Pick<MemoryProposalItem, "text" | "textTruncated">) =>
  item.textTruncated ?? (item.text.length >= 600 && item.text.endsWith("…"));

export interface MemoryTextLine {
  readonly kind: "heading" | "bullet" | "text";
  readonly text: string;
  /** This line was taken out by the change. */
  readonly removed: boolean;
}

/**
 * A written memory as lines to read, without its Markdown and diff marks. A change's text starts
 * each line with its sign; a line without one goes on from the line above.
 */
export function memoryTextLines(text: string, signed: boolean): MemoryTextLine[] {
  let removed = false;
  const lines: MemoryTextLine[] = [];
  for (const raw of text.split("\n")) {
    const sign = signed ? /^([+\-−])(?: |$)/u.exec(raw) : null;
    if (sign !== null) removed = sign[1] !== "+";
    const line = (sign === null ? raw : raw.slice(sign[0].length)).trim();
    if (line === "") continue;
    const mark = /^(?:(#{1,6})|[-*+])\s+/u.exec(line);
    lines.push({
      kind: mark === null ? "text" : mark[1] === undefined ? "bullet" : "heading",
      text: mark === null ? line : line.slice(mark[0].length),
      removed,
    });
  }
  return lines;
}

/** Whether an item's text is a list of changes, each line starting with its sign. */
export const isSignedText = (item: Pick<MemoryProposalItem, "changeKind" | "destination">) =>
  item.destination.kind !== "pitfall" &&
  (item.changeKind === "replace" || item.changeKind === "edit" || item.changeKind === "restore");

/** One line for an answered item: what it now says, or what it took out when nothing was added. */
export function memoryTextSummary(
  item: Pick<MemoryProposalItem, "text" | "changeKind" | "destination">,
): string {
  const lines = memoryTextLines(item.text, isSignedText(item));
  const kept = lines.filter((line) => !line.removed);
  return (kept.length > 0 ? kept : lines).map((line) => line.text).join(" ");
}
