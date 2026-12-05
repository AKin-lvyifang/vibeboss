import { diffLines } from "diff";
import type { VibeBossMember } from "@t3tools/contracts";

function changedLines(before: string, after: string) {
  return diffLines(before, after, { ignoreNewlineAtEof: true })
    .filter((part) => part.added || part.removed)
    .flatMap((part) =>
      part.value
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => ({ added: part.added, line })),
    );
}
export function textChanges(before: string, after: string) {
  return changedLines(before, after)
    .map(({ added, line }) => (added ? "+ " : "- ") + line)
    .join("\n");
}

export function historyChanges(before: string, after: string) {
  const added: string[] = [],
    removed: string[] = [];
  let addedCount = 0,
    removedCount = 0;
  let addedChars = 0,
    removedChars = 0;
  for (const part of changedLines(before, after)) {
    const lines = part.added ? added : removed;
    if (part.added) addedCount++;
    else removedCount++;
    const room = 4000 - (part.added ? addedChars : removedChars);
    if (lines.length < 50 && room > 0) {
      const shown = part.line.length > room ? part.line.slice(0, room - 1) + "…" : part.line;
      lines.push(shown);
      if (part.added) addedChars += shown.length;
      else removedChars += shown.length;
    }
  }
  return { added, removed, addedCount, removedCount };
}

export function roster(team: ReadonlyArray<VibeBossMember>) {
  return team
    .map(
      (m) =>
        `@${m.name} [${m.id}] · ${m.providerInstanceId} · model=${m.model} · effort=${m.effort} · speed=${m.speed ?? "standard"} · ${m.note}`,
    )
    .join("\n");
}
