// Only chat attachments cache extracted text beside the original file.
import { VibeBossError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  isOfficeDocument,
  makeDocumentParser,
  MAX_DOCUMENT_BYTES,
  withParserSlot,
} from "./DocumentParser.ts";
import { MAX_DOC_CHARS } from "./KnowledgeIndex.ts";
import { EXCERPT_CHARS, htmlToText } from "./KnowledgeNaming.ts";

const PLAIN = new Set(["md", "markdown", "txt", "csv", "json", "yaml", "yml"]);
const HTML = new Set(["html", "htm"]);
const MAX_PLAIN_BYTES = 4 * 1024 * 1024;

export const isPlainText = (extension: string) => PLAIN.has(extension) || HTML.has(extension);

export function supportsBody(extension: string, size: number) {
  return isPlainText(extension)
    ? size <= MAX_PLAIN_BYTES
    : (extension === "pdf" || isOfficeDocument(extension)) && size <= MAX_DOCUMENT_BYTES;
}

export const extractBody = Effect.fn("VibeBossKnowledge.extractBody")(function* (
  file: string,
  extension: string,
  size: number,
  limit = MAX_DOC_CHARS + 1,
) {
  if (!supportsBody(extension, size)) return "";
  const fs = yield* FileSystem.FileSystem;
  if (isPlainText(extension)) {
    const text = yield* fs.readFileString(file);
    return (HTML.has(extension) ? htmlToText(text) : text).slice(0, limit);
  }
  const parse = yield* makeDocumentParser;
  const text = yield* parse(file, extension).pipe(
    withParserSlot,
    Effect.mapError(({ cause }) => new VibeBossError({ detail: "读取文档正文失败", cause })),
  );
  // Keep the index's slide and worksheet locations with BetterOffice's Markdown headings.
  if (extension === "xlsx") return text.replace(/^## (.+)$/gm, "## Sheet: $1").slice(0, limit);
  if (extension === "pptx") return text.replace(/^#{3,6} /gm, "").slice(0, limit);
  return text.slice(0, limit);
});

/** The organizer can still name a file from its filename when the body cannot be extracted. */
const extractText = Effect.fn("VibeBossKnowledge.extractText")(
  function* (file: string, extension: string) {
    const fs = yield* FileSystem.FileSystem;
    return (yield* extractBody(file, extension, Number((yield* fs.stat(file)).size))).slice(
      0,
      MAX_DOC_CHARS,
    );
  },
  Effect.orElseSucceed(() => ""),
);

/** The file naming step receives only a PDF name. Point extraction uses the body separately. */
export const extractExcerpt = (file: string, extension: string) =>
  extension === "pdf"
    ? Effect.succeed("")
    : extractText(file, extension).pipe(Effect.map((text) => text.slice(0, EXCERPT_CHARS)));
