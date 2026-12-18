// oxlint-disable effecttsgo/node-builtin-import -- shared by the standalone document worker and its build config.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export function pdfAssets(
  root = NodePath.dirname(NodeURL.fileURLToPath(import.meta.resolve("pdfjs-dist/package.json"))),
) {
  const assets: Record<string, string> = {};
  for (const name of ["cmaps", "standard_fonts"]) {
    const dir = NodePath.join(root, name);
    for (const file of NodeFS.readdirSync(dir)) {
      if (/\.(bcmap|pfb|ttf)$/.test(file))
        assets[file] = NodeFS.readFileSync(NodePath.join(dir, file)).toString("base64");
    }
  }
  return assets;
}

export function pdfNotices(root: string) {
  return [
    "LICENSE",
    "cmaps/LICENSE",
    "standard_fonts/LICENSE_FOXIT",
    "standard_fonts/LICENSE_LIBERATION",
  ]
    .map((file) => `pdfjs-dist/${file}\n${NodeFS.readFileSync(NodePath.join(root, file), "utf8")}`)
    .join("\n");
}
