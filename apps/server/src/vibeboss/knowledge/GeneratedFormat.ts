// oxlint-disable effecttsgo/node-builtin-import -- persistent document identifiers and fingerprints.
import * as NodeCrypto from "node:crypto";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { parseDocument, stringify } from "yaml";

import { inGeneratedDirectory } from "../KnowledgeNaming.ts";

const uuid = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
const idPattern = new RegExp(`^[KT]-${uuid}$`);
const nonblank = Schema.String.check(Schema.isPattern(/\S/u));
const revision = Schema.Int.check(Schema.isGreaterThan(0));
const Source = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("document"),
    path: nonblank,
    revision: nonblank,
    page: Schema.optionalKey(revision),
    section: Schema.optionalKey(nonblank),
    quote: nonblank,
  }),
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    threadId: nonblank,
    messageId: nonblank,
    role: Schema.optionalKey(Schema.Literals(["user", "assistant"])),
    confirmedBy: Schema.optionalKey(nonblank),
    confirmedAt: Schema.optionalKey(nonblank),
    quote: nonblank,
  }),
  Schema.Struct({
    kind: Schema.Literal("point"),
    id: Schema.String.check(Schema.isPattern(new RegExp(`^K-${uuid}$`))),
    revision,
  }),
]);
const Header = Schema.Struct({
  vibeboss: Schema.Literal("knowledge/v1"),
  id: Schema.String.check(Schema.isPattern(idPattern)),
  kind: Schema.Literals(["point", "topic"]),
  revision,
  title: nonblank,
  aliases: Schema.Array(nonblank),
  type: Schema.Literals(["术语", "口径", "规则", "流程", "问答", "原理", "主题"]),
  scope: nonblank,
  topic: Schema.optionalKey(nonblank),
  sources: Schema.NonEmptyArray(Source),
});
export type Header = typeof Header.Type;
const decode = Schema.decodeUnknownOption(Header, { onExcessProperty: "error" });
const prefix = (kind: Header["kind"]) => (kind === "point" ? "K-" : "T-");
const relationLine = /^(组成|属性|计算|约束|来源|影响|相关|取代)\s*→\s*\[\[([^\]]+)\]\]$/u;

// Only expose resolved links. A raw link may name a point outside the current selection.
export const plainBody = (body: string) =>
  body
    .split("\n")
    .filter((line) => !relationLine.test(line.trim()))
    .join("\n")
    .trim();

// A standalone typed link outside a code block points from this file to its target.
function relations(body: string, id: string) {
  const links = new Map<string, { relation: string; targetId: string }>();
  let fence = "";
  for (const raw of body.split("\n")) {
    if (/^(?: {4}|\t)/.test(raw)) continue;
    const line = raw.trim();
    if (fence) {
      if (line.startsWith(fence) && line.split(fence[0]!).join("") === "") fence = "";
      continue;
    }
    const start = /^(`{3,}|~{3,})/.exec(line);
    if (start) {
      fence = start[1]!;
      continue;
    }
    const match = relationLine.exec(line);
    if (!match) continue;
    const relation = match[1]!;
    const targetId = match[2]!;
    if (idPattern.test(targetId) && id !== targetId)
      links.set(relation + targetId, { relation, targetId });
  }
  return [...links.values()];
}

export function digest(text: string | Uint8Array) {
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

export function parseGenerated(text: string) {
  const parts = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(text);
  if (!parts) return null;
  const body = text.slice(parts[0].length);
  if (!body.trimEnd()) return null;
  try {
    const doc = parseDocument(parts[1]!, { stringKeys: true });
    if (doc.errors.length || doc.warnings.length) return null;
    const h = Option.getOrNull(decode(doc.toJS({ maxAliasCount: 0 })));
    if (!h || !h.id.startsWith(prefix(h.kind)) || (h.kind === "topic") !== (h.type === "主题"))
      return null;
    for (const source of h.sources) {
      if (source.kind === "conversation") {
        if (source.role === "assistant") {
          if (
            !source.confirmedAt ||
            !Number.isFinite(Date.parse(source.confirmedAt)) ||
            !h.sources.some(
              (c) =>
                c.kind === "conversation" &&
                c.role === "user" &&
                c.threadId === source.threadId &&
                c.messageId === source.confirmedBy &&
                c.messageId !== source.messageId,
            )
          )
            return null;
        } else if (source.confirmedAt || source.confirmedBy) return null;
      }
      if (
        source.kind === "document" &&
        (inGeneratedDirectory(source.path) ||
          /^[a-z]:/i.test(source.path) ||
          source.path.includes("\\") ||
          source.path.includes("\0") ||
          source.path.split("/").some((part) => !part || part === "." || part === ".."))
      )
        return null;
    }
    return { header: h, body, links: relations(body, h.id) };
  } catch {
    // Invalid YAML belongs to its editor. Never repair it by rewriting the file.
    return null;
  }
}

/** Omit the id only for a new file. Renaming or revising it retains the existing id. */
export function renderGenerated(
  input: Omit<Header, "vibeboss" | "id"> & { id?: string },
  body: string,
) {
  const { id = prefix(input.kind) + NodeCrypto.randomUUID(), ...fields } = input;
  const header = { vibeboss: "knowledge/v1", id, ...fields };
  const text = `---\n${stringify(header, { lineWidth: 0, aliasDuplicateObjects: false })}---\n${body.trimEnd()}\n`;
  if (!parseGenerated(text)) throw new Error("Invalid generated knowledge file");
  return { id, text };
}
