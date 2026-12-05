/** One line of a change: added or removed, with the span that changed when it was only edited. */
export interface HistoryLine {
  readonly kind: "add" | "del";
  readonly text: string;
  /** [start, end) of the changed characters, when this line pairs with an edited counterpart. */
  readonly mark: readonly [number, number] | null;
}

function commonPrefix(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function commonSuffix(a: string, b: string, prefix: number) {
  let i = 0;
  while (
    i < a.length - prefix &&
    i < b.length - prefix &&
    a[a.length - 1 - i] === b[b.length - 1 - i]
  ) {
    i++;
  }
  return i;
}

/**
 * Lines that were only partly edited sit together, the old right above the new, with the changed
 * characters marked; the rest follow as plain additions, then plain removals.
 */
export function pairLines(
  added: ReadonlyArray<string>,
  removed: ReadonlyArray<string>,
): ReadonlyArray<HistoryLine> {
  const left = removed.map((text) => ({ text, used: false }));
  const out: HistoryLine[] = [];
  for (const text of added) {
    let best: { index: number; prefix: number; suffix: number } | null = null;
    left.forEach((candidate, index) => {
      if (candidate.used) return;
      const prefix = commonPrefix(text, candidate.text);
      const suffix = commonSuffix(text, candidate.text, prefix);
      const shared = prefix + suffix;
      const needed = Math.max(4, Math.ceil(0.4 * Math.min(text.length, candidate.text.length)));
      if (shared >= needed && (best === null || shared > best.prefix + best.suffix)) {
        best = { index, prefix, suffix };
      }
    });
    if (best === null) {
      out.push({ kind: "add", text, mark: null });
      continue;
    }
    const { index, prefix, suffix } = best;
    const old = left[index]!;
    old.used = true;
    out.push(
      { kind: "del", text: old.text, mark: [prefix, old.text.length - suffix] },
      { kind: "add", text, mark: [prefix, text.length - suffix] },
    );
  }
  for (const candidate of left) {
    if (!candidate.used) out.push({ kind: "del", text: candidate.text, mark: null });
  }
  return out;
}

/**
 * The first few lines of a long change, with at least one added and one removed line when it has
 * both, and an edited line never cut from its counterpart.
 */
export function collapseLines(
  lines: ReadonlyArray<HistoryLine>,
  limit = 3,
): ReadonlyArray<HistoryLine> {
  if (lines.length <= limit) return lines;
  let shown = lines.slice(0, limit);
  const last = shown.at(-1)!;
  const next = lines[limit];
  if (last.kind === "del" && last.mark !== null && next?.kind === "add") shown.push(next);
  for (const kind of ["add", "del"] as const) {
    if (shown.some((line) => line.kind === kind)) continue;
    const missing = lines.find((line) => line.kind === kind);
    if (missing) shown = [...shown.slice(0, limit - 1), missing];
  }
  return shown;
}
