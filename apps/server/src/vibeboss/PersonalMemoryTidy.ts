import {
  key,
  PERSON_SCOPE,
  selection,
  selectionFormat,
  type DocumentResult,
  type MergeInput,
} from "./PersonalMemoryFacts.ts";

export function tidyPrompt(input: MergeInput) {
  return [
    "Select only new personal facts to append to the current profile.",
    PERSON_SCOPE,
    "Compare each observation with the current profile and exclusions. Skip anything already recorded, even in different words, or written elsewhere. Skip anything that contradicts or updates an existing fact, even an explicit change of name or preference. Only the user or their lead can revise existing facts.",
    selectionFormat,
    "Current profile:",
    input.current,
    "Already written elsewhere:",
    input.exclusions,
    "New observations:",
    JSON.stringify(input.candidates),
  ].join("\n");
}

export function applyTidyAnswer(
  answer: string,
  input: MergeInput,
  hardLimit: number,
): DocumentResult {
  const result = selection(answer);
  if ("error" in result) return result;
  const { current, candidates } = input;
  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const lines = current.split("\n");
  const known = new Set(lines.map(key));
  const additions: string[] = [];
  for (const { id, line } of candidates) {
    if (!result.ids.has(id) || known.has(key(line))) continue;
    additions.push(/^(?:[-*+]|\d+[.)])\s/.test(line) ? line : "- " + line);
    known.add(key(line));
  }
  if (!additions.length) return null;
  const heading = "## " + result.headings[5];
  const last = lines.findLast((line) => /^#{1,6}\s/.test(line))?.trim();
  const separator = current && !current.endsWith("\n") ? newline : "";
  const section = last === heading ? "" : (current ? newline : "") + heading + newline;
  const text = current + separator + section + additions.join(newline) + newline;
  return text.length > hardLimit
    ? { error: "整理结果超过长度限制，已保留原文。" }
    : { text, count: additions.length };
}
