import { VibeBossError } from "@t3tools/contracts/vibeboss";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Memory from "./ProjectMemory.ts";
import { taskList } from "./ProjectMemoryText.ts";

const optional = Schema.optionalKey(Schema.String);
export const ReadInput = Schema.Struct({ path: optional, query: optional, cursor: optional });
export const ReadPage = Schema.Struct({
  text: Schema.String,
  version: optional,
  nextCursor: optional,
  hint: optional,
});
const fail = (detail: string) => new VibeBossError({ detail });

const search = Effect.fn("ProjectMemory.search")(function* (folder: string, query: string) {
  const found: string[] = [];
  const terms = query.toLowerCase().split(/\s+/u);
  const files = yield* Memory.listFiles(folder);
  // The archive outgrows everything else, so what still applies fills the first page.
  for (const file of [
    ...files.filter((f) => f.kind !== "archive"),
    ...files.filter((f) => f.kind === "archive"),
  ]) {
    if (file.kind === "current") continue;
    const content = yield* Memory.readOptional(folder, file.path);
    if (!content) continue;
    const lines = content.split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
      const text = line.toLowerCase();
      if (terms.every((term) => text.includes(term)))
        found.push(
          `${file.path}:${index + 1}\n${lines.slice(Math.max(index - 1, 0), index + 2).join("\n")}`,
        );
    }
  }
  return found.join("\n\n") || "没有找到匹配内容，换更短的词再搜。";
});

// Measure the encoded JSON, including quotes, escaped newlines and continuation metadata.
function page(
  text: string,
  input: typeof ReadInput.Type,
  limit: number,
  version?: string,
): typeof ReadPage.Type | string {
  const id = version ?? Memory.hashOf(JSON.stringify([input.query, text]));
  const offset = input.cursor === undefined ? 0 : Number(input.cursor.split(":")[1]);
  if (
    input.cursor !== undefined &&
    (!Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset >= text.length ||
      input.cursor !== `${id}:${offset}` ||
      /[\uDC00-\uDFFF]/u.test(text[offset]!))
  )
    return "内容已变化或 cursor 无效，请去掉 cursor 从头读取。";
  const result = (end: number) => ({
    text: text.slice(offset, end),
    ...(version ? { version } : {}),
    ...(end < text.length
      ? {
          nextCursor: `${id}:${end}`,
          hint: "还没读完。保留原参数，将 nextCursor 作为 cursor 继续读取。",
        }
      : {}),
  });
  const fits = (end: number) => Buffer.byteLength(JSON.stringify(result(end))) <= limit;
  let low = offset,
    high = Math.min(text.length, offset + limit);
  if (high === text.length && fits(high)) return result(high);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  if (/[\uDC00-\uDFFF]/u.test(text[low] ?? "")) low--;
  return result(low);
}

export const read = Effect.fn("ProjectMemory.read")(function* (
  root: string,
  input: typeof ReadInput.Type,
  proxy = false,
) {
  const folder = yield* Memory.folderOf(root);
  let text: string, version: string | undefined;
  if (input.path !== undefined) {
    if (input.query !== undefined) return yield* fail("请只填 path 或 query 其中一项。");
    const file = yield* Memory.readFile(root, input.path);
    text = file.content;
    version = file.version;
  } else if (input.query !== undefined) {
    if (!input.query.trim()) return yield* fail("请填写非空搜索关键词 query。");
    text = yield* search(folder, input.query.trim());
  } else {
    const { files, descriptions, current } = yield* Memory.overviewData(folder);
    text =
      Memory.sections(
        current,
        taskList(files, false),
        descriptions.map((d) => d.path + "：" + d.description),
      ).join("\n") || "尚无项目记忆。";
  }
  // Match McpToolExposure's proxy schema budget and McpHttpServer's normal snapshot budget.
  const result = page(text, input, proxy ? 8000 : 20000, version);
  if (typeof result === "string") return yield* fail(result);
  return result;
}, Memory.failsAs("读取项目记忆失败，请检查目录和文件权限。"));
