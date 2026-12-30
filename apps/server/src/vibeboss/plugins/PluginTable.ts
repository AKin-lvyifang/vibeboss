// oxlint-disable effecttsgo/node-builtin-import -- The isolated parser needs O_NOFOLLOW and descriptor identity checks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Yauzl from "yauzl";

function readProjectFile(root: string, file: string) {
  const base = NodeFS.realpathSync(root);
  if (
    !file ||
    NodePath.isAbsolute(file) ||
    file.split(/[\\/]/u).some((s) => !s || s === "." || s === "..")
  )
    throw new Error("denied");
  const source = NodePath.join(base, file);
  const real = NodeFS.realpathSync(source);
  if (real !== source || !real.startsWith(base + NodePath.sep)) throw new Error("denied");
  const fd = NodeFS.openSync(
    real,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = NodeFS.fstatSync(fd);
    const after = NodeFS.statSync(source);
    if (
      !info.isFile() ||
      info.dev !== after.dev ||
      info.ino !== after.ino ||
      NodeFS.realpathSync(source) !== real
    )
      throw new Error("denied");
    if (info.size > 16 * 1024 * 1024) throw new Error("resource_limit");
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const n = NodeFS.readSync(fd, bytes, offset, info.size - offset, null);
      if (!n) throw new Error("invalid_input");
      offset += n;
    }
    return bytes;
  } finally {
    NodeFS.closeSync(fd);
  }
}

function checkRange(rows: number, cols: number) {
  if (
    !Number.isSafeInteger(rows) ||
    !Number.isSafeInteger(cols) ||
    rows > 100001 ||
    cols > 512 ||
    (rows - 1) * cols > 200000
  )
    throw new Error("resource_limit");
}
export async function loadTable(root: string, file: string, extensions: ReadonlyArray<string>) {
  const ext = NodePath.extname(file).slice(1).toLowerCase();
  if (!extensions.includes(ext)) throw new Error("denied");
  const bytes = readProjectFile(root, file);
  if (ext === "csv") {
    const { parse } = await import("csv-parse/sync");
    const rows: string[][] = parse(bytes, {
      bom: true,
      skip_empty_lines: true,
      to: 100002,
      max_record_size: 1024 * 1024,
    });
    checkRange(rows.length, rows[0]?.length ?? 0);
    return function* () {
      for (let i = 0; i < rows.length; i += 512) yield rows.slice(i, i + 512);
    };
  }
  const zip = await Yauzl.fromBufferPromise(bytes, { lazyEntries: true, autoClose: false });
  try {
    let total = 0;
    for await (const entry of zip.eachEntry()) {
      total += entry.uncompressedSize;
      if (total > 64 * 1024 * 1024) throw new Error("resource_limit");
    }
  } finally {
    zip.close();
  }
  const { initWasm, openWorkbook } = await import("@betteroffice/xlsx");
  await initWasm();
  const book = openWorkbook(bytes);
  const sheetId = book.sheetInfo().sheetIds[0];
  const summary = book.exportStructured({
    scope: [{ sheet: 0, range: "A1:XFD1048576" }],
    maxCells: 1,
    includeDefinedNames: false,
  });
  const range = summary.ok && summary.content.sheets[0]?.usedRange;
  const end = range && /([A-Z]+)(\d+)$/u.exec(range);
  if (!end || !sheetId) throw new Error("invalid_input");
  const rows = Number(end[2]),
    cols = Array.from(end[1]!).reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0);
  checkRange(rows, cols);
  return function* () {
    try {
      for (let i = 0; i < rows; i += 512) {
        const result = book.readCells({
          ranges: [
            {
              sheetId,
              range: {
                kind: "rowCol",
                start: { row: i, col: 0 },
                end: { row: Math.min(i + 511, rows - 1), col: cols - 1 },
              },
            },
          ],
        });
        if (!result.ok || !result.ranges[0]) throw new Error("invalid_input");
        yield result.ranges[0].cells.map((row) =>
          row.map((c) =>
            c.value.kind === "number" && !/[/:年月日-].*\d/u.test(c.displayText)
              ? c.value.value
              : c.displayText,
          ),
        );
      }
    } finally {
      book.dispose();
    }
  };
}
