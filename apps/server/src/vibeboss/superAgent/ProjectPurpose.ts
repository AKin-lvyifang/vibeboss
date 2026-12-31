import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const head = Effect.fn("SuperAgent.projectFileHead")(
  function* (file: string) {
    const handle = yield* (yield* FileSystem.FileSystem).open(file);
    const bytes = yield* handle.readAlloc(8192);
    return Option.isSome(bytes) ? new TextDecoder().decode(bytes.value, { stream: true }) : "";
  },
  Effect.scoped,
  Effect.orElseSucceed(() => ""),
);

function firstParagraph(text: string) {
  const lines: string[] = [];
  let fence = "";
  const rows = text.split(/\r?\n/u);
  for (const [i, row] of rows.entries()) {
    const s = row.trim();
    if (fence) {
      if (s.startsWith(fence)) fence = "";
      continue;
    }
    const marker = /^(`{3,}|~{3,})/u.exec(s)?.[1];
    if (marker) fence = marker;
    if (
      !s ||
      marker ||
      /^(?:#|>|<|\||\[?!\[|\[[^\]]+\]:|[-*+]\s|\d+[.)]\s|[-=_*]{3,}$)/u.test(s) ||
      /^\s*(?:[=-]+|:?-+[:|][\s:|-]*)\s*$/u.test(rows[i + 1] ?? "") ||
      s.includes("|")
    ) {
      if (lines.length) break;
      continue;
    }
    lines.push(s);
  }
  return lines.join(" ");
}

const description = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ description: Schema.String })),
);
export const read = Effect.fn("SuperAgent.projectPurpose")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
  const readme = names.find((name) => name.toLowerCase() === "readme.md");
  let text = readme ? firstParagraph(yield* head(path.join(root, readme))) : "";
  if (!text) {
    const pkg = description(yield* head(path.join(root, "package.json")));
    if (Option.isSome(pkg)) text = pkg.value.description;
  }
  return Array.from(text.trim().replaceAll(/\s+/gu, " ")).slice(0, 80).join("");
});
