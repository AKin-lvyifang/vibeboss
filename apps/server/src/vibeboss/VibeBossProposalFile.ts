// oxlint-disable effecttsgo/node-builtin-import -- retain the identity and mode of the registered file during replacement.
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { ProjectId, VibeBossError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";

export const RegisteredMemoryFile = Schema.Struct({
  path: Schema.String,
  label: Schema.String,
  projectId: Schema.optionalKey(ProjectId),
});
type Registration = typeof RegisteredMemoryFile.Type;

export function registeredFile(
  entries: readonly Registration[],
  requested: string,
  projectId: ProjectId,
) {
  const matches = entries.filter(
    (entry) => entry.path === requested && (!entry.projectId || entry.projectId === projectId),
  );
  if (
    matches.length !== 1 ||
    !NodePath.isAbsolute(requested) ||
    NodePath.normalize(requested) !== requested ||
    NodePath.extname(requested) !== ".md"
  )
    throw new Error("请使用本项目或全局已登记的 Markdown 文件。");
  return matches[0]!;
}

export function appendMarkdown(before: string, text: string, section?: string) {
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const content = text.trim().replace(/\r?\n/g, eol);
  if (!content || section?.match(/[\r\n]/)) throw new Error("追加内容或小节名称无效。");
  const headings: { start: number; end: number; level: number; name: string }[] = [];
  let fence = "";
  for (const match of before.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0].trimEnd();
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    const heading = !fence && /^ {0,3}(#{1,2})\s+(.+)$/.exec(line);
    if (heading)
      headings.push({
        start: match.index,
        end: match.index + match[0].length,
        level: heading[1]!.length,
        name: heading[2]!.replace(/\s+#+$/, "").trim(),
      });
  }
  const matches = headings.filter((h) => h.level === 2 && h.name === section);
  if (matches.length > 1) throw new Error("同名小节不唯一，请指定明确落点。");
  const heading = matches[0];
  const end = heading
    ? (headings.find((h) => h.start >= heading.end)?.start ?? before.length)
    : before.length;
  const prefix = before.slice(0, end);
  const numbers = heading
    ? [...before.slice(heading.end, end).matchAll(/^\s*(\d+)([.、)])\s+/gm)]
    : [];
  const last = numbers.at(-1);
  const addition =
    section && !heading
      ? "## " + section + eol + eol + content
      : last
        ? Number(last[1]) + 1 + last[2]! + " " + content
        : content;
  return (
    prefix + (prefix && !prefix.endsWith("\n") ? eol : "") + addition + eol + before.slice(end)
  );
}

const io = <A>(body: () => Promise<A>) =>
  Effect.tryPromise({
    try: body,
    catch: (cause) =>
      new VibeBossError({
        detail:
          cause instanceof Error && !("code" in cause)
            ? cause.message
            : "无法访问登记文件，请检查文件是否存在及读写权限。",
      }),
  });
async function readTarget(file: string) {
  if ((await NodeFSP.realpath(file)) !== file) throw new Error("登记路径已改变，请检查真实文件。");
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("目的地必须是普通文件。");
    const buffer = await handle.readFile();
    const text = buffer.toString("utf8");
    if (!Buffer.from(text).equals(buffer)) throw new Error("文件需要使用 UTF-8 编码。");
    return { text, stat };
  } finally {
    await handle.close();
  }
}
export const readRegistered = (file: string) => io(async () => (await readTarget(file)).text);
export const replaceRegistered = (file: string, before: string, after: string) =>
  io(async () => {
    const current = await readTarget(file);
    if (current.text !== before) throw new Error("文件在这次写入后有改动。");
    const tmp = NodePath.join(
      NodePath.dirname(file),
      ".vibeboss-" + NodeCrypto.randomUUID() + ".tmp",
    );
    const handle = await NodeFSP.open(tmp, "wx", current.stat.mode & 0o777);
    try {
      await handle.writeFile(after);
      await handle.chmod(current.stat.mode & 0o777);
      await handle.sync();
      const check = await readTarget(file);
      if (
        check.text !== before ||
        check.stat.ino !== current.stat.ino ||
        check.stat.dev !== current.stat.dev
      )
        throw new Error("文件在保存时改变了。");
      await NodeFSP.rename(tmp, file);
    } finally {
      await handle.close();
      await NodeFSP.rm(tmp, { force: true });
    }
  });
