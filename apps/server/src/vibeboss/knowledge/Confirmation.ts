import { tokenize } from "../KnowledgeIndex.ts";
import type { Header } from "./GeneratedFormat.ts";

// Progress and courtesy replies are discarded at capture. This filter never
// grants confirmation or determines which evidence an undo should exclude.
const normalizeReply = (text: string) => text.replace(/[\s，、。,.！!]+/gu, "").toLowerCase();
export const notConfirmation = (text: string) =>
  /^(?:继续|继续吧|继续说|好吧|好的?继续|收到|懂了|明白了|知道了|谢谢|好的?)$/u.test(
    normalizeReply(text),
  );

// Compare against the actual claim, not a vocabulary of possible reactions.
// Use the same Chinese bigrams and whole words as search. A lone character
// or two-letter interjection is not an anchor for a business assertion.
function terms(text: string) {
  return tokenize(text.normalize("NFKC"))
    .split(" ")
    .filter((word) => word.length >= 3 || /\p{Script=Han}{2}|\p{N}/u.test(word));
}

export const hasTerms = (text: string) => terms(text).length > 0;

export function grounded(quote: string, claim: string, original?: string) {
  const claimed = new Set(terms(claim));
  const retained = original === undefined ? null : new Set(terms(original));
  return terms(quote).some((term) => claimed.has(term) && (!retained || retained.has(term)));
}

type Source = Header["sources"][number];

// The evidence for a confirmed claim is the AI quote. Its paired owner
// reply is a reference to that claim, never a library-wide exclusion key.
export function confirms(source: Source, evidence: Source) {
  return (
    source.kind === "conversation" &&
    source.role === "user" &&
    evidence.kind === "conversation" &&
    evidence.role === "assistant" &&
    source.threadId === evidence.threadId &&
    source.messageId === evidence.confirmedBy
  );
}
